// Use a disposable clinic and a separate, local PostgreSQL database.
const assert = require('node:assert/strict');
const { randomBytes } = require('node:crypto');

async function verify() {
    const frontend = new URL(process.env.CLINIC_TEST_FRONTEND_URL);
    const postgres = new URL(process.env.CLINIC_TEST_DATABASE_URL);
    assert.equal(process.env.CLINIC_TEST_DISPOSABLE, 'yes');
    assert.equal(frontend.hostname, '127.0.0.1');
    assert.ok(frontend.port && !['5173', '8080'].includes(frontend.port));
    assert.equal(postgres.hostname, '127.0.0.1');
    assert.ok(postgres.port && postgres.port !== '5432');
    const { request } = require(process.env.CLINIC_TEST_PLAYWRIGHT);
    const { Client } = require(process.env.CLINIC_TEST_PG);
    const db = new Client({ connectionString: postgres.href });
    const tag = process.env.CLINIC_TEST_IMPORT_TAG || randomBytes(4).toString('hex');
    assert.match(tag, /^[a-f0-9]{8}$/);
    const source = 'import-qa-' + tag;
    const owner = await request.newContext({ baseURL: frontend.origin });
    const patientSession = await request.newContext({ baseURL: frontend.origin });
    const staff = await request.newContext({ baseURL: frontend.origin });
    const auth = (username, password, portal = 'clinic') => ({ username, password, portal });
    const filename = 'fixture.csv';
    const headers = {
        patients: 'name,birth_date,sex,mobile,email,address,condition_name,consent,consent_date,source_id',
        appointments: 'patient_id,service_id,visit_date,visit_time,status,visit_type,meeting_link,reason,source_id',
        notes: 'patient_id,appointment_id,session_date,diagnosis,subjective,objective,assessment,plan,source_id',
        bills: 'patient_id,appointment_id,bill_date,amount,discount,due_date,source_id',
        payments: 'bill_id,amount,payment_date,method,reference_no,source_id,patient_id',
        expenses: 'category_id,description,payee,amount,transaction_date,receipt_name,source_id',
    };
    const csv = (type, ...lines) => '\uFEFF' + [headers[type], ...lines].join('\r\n') + '\r\n';
    const lookup = async (sql, args) => (await db.query(sql, args)).rows;
    const batchIds = {};

    async function call(session, path, method = 'GET', body, expected = 200) {
        const options = { method };
        if (method !== 'GET') {
            options.headers = { 'X-CSRF-TOKEN': (await (await session.get('/api/csrf')).json()).token };
            if (body?.file) options.multipart = body;
            else options.data = body;
        }
        const response = await session.fetch('/api' + path, options);
        const text = await response.text();
        assert.equal(response.status(), expected, path + ': ' + text.slice(0, 450));
        return text ? JSON.parse(text) : null;
    }

    function batchBody(text, mappings, revision) {
        return { source, mappings: JSON.stringify(mappings), file: { name: filename, mimeType: 'text/csv', buffer: Buffer.from(text) },
            ...(revision ? { revision } : {}) };
    }
    const validate = (type, text, mappings = [], expected = 200) =>
        call(owner, '/imports/' + type + '/validate', 'POST', batchBody(text, mappings), expected);
    const commit = (type, text, mappings, revision, expected = 200) =>
        call(owner, '/imports/' + type + '/commit', 'POST', batchBody(text, mappings, revision), expected);
    const bind = (type, external, id) => ({ type, external, id: String(id) });

    async function importFile(type, text, mappings = []) {
        const plan = await validate(type, text, mappings);
        assert.equal(plan.ready, true, JSON.stringify(plan.rows));
        const result = await commit(type, text, mappings, plan.revision);
        assert.equal(result.status, 'committed');
        assert.equal(result.saved, plan.total);
        for (const row of result.rows) batchIds[row.source_id] = row.id;
        return result;
    }

    try {
        await db.connect();
        await db.query('SET search_path TO spine_motion');
        await call(owner, '/login', 'POST', auth('owner', process.env.CLINIC_TEST_OWNER_PASSWORD));
        if (process.argv.includes('--verify-restart')) {
            const saved = await call(owner, '/imports/mappings?source=' + source);
            const mapped = (type, external) => saved.find(row => row.record_type === type && row.source_id === external).record_id;
            const patientId = mapped('patients', '001');
            assert.equal((await lookup('SELECT name FROM patients WHERE id=$1', [patientId]))[0].name, 'Iñigo, Érica ' + tag);
            const visitId = mapped('appointments', 'visit');
            const noteId = mapped('notes', 'note');
            const billId = mapped('bills', 'bill');
            const paymentId = mapped('payments', 'part');
            const expenseId = mapped('expenses', 'expense');
            const [integrity] = await lookup(`
                SELECT a.patient_id, a.visit_date::text, a.visit_time::text, n.status AS note_status, n.subjective,
                       b.amount::text AS bill_net, p.reference_no, p.payment_date::text,
                       i.amount::text AS linked_income, e.amount::text AS expense, e.transaction_date::text
                FROM appointments a JOIN notes n ON n.appointment_id=a.id
                JOIN bills b ON b.appointment_id=a.id AND b.patient_id=a.patient_id
                JOIN payments p ON p.bill_id=b.id JOIN income i ON i.payment_id=p.id
                JOIN expenses e ON e.id=$5
                WHERE a.id=$1 AND n.id=$2 AND b.id=$3 AND p.id=$4
            `, [visitId, noteId, billId, paymentId, expenseId]);
            assert.deepEqual(integrity, { patient_id: patientId, visit_date: '2023-03-04', visit_time: '08:33:00',
                note_status: 'Draft', subjective: 'First line\nSecond line', bill_net: '900.00', reference_no: '000012',
                payment_date: '2023-03-05', linked_income: '300.00', expense: '150.00', transaction_date: '2023-03-07' });
            assert.ok((await call(owner, '/audit')).some(row => row.action === 'IMPORT_BATCH' && row.new_value.includes(source)));
            console.log('PASS: mappings, all six record types, dates, linked income, and audit survived restart.');
            return;
        }
        const schema = await call(owner, '/imports/schema');
        assert.equal(schema.bills.find(field => field.key === 'amount').required, true);
        assert.equal(schema.notes.find(field => field.key === 'appointment_id').required, true);
        await validate('patients', 'name,name\nDuplicate,Header', [], 400);
        await validate('patients', 'name,birth_date,unexpected\nUnknown,2000-01-01,extra', [], 400);
        await validate('patients', headers.patients, [], 400);
        await validate('patients', headers.patients + '\n"Unclosed', [], 400);

        const patientCsv = csv('patients',
            `"Iñigo, Érica ${tag}",2000-02-29,Female,09173330011,,"Unit 1\nQuezon City",Test only,YES,2023-03-01,001`,
            `Iñigo Other ${tag},1999-01-02,Other,09173330012,,,"Fictional",TRUE,2023-01-01,002`);
        const plan = await validate('patients', patientCsv);
        assert.equal(plan.ready, true, JSON.stringify(plan));
        assert.deepEqual(plan.rows.map(row => row.line), [2, 4]);
        assert.equal((await lookup('SELECT COUNT(*)::int AS total FROM patients WHERE name LIKE $1', ['%' + tag]))[0].total, 0);
        assert.equal((await lookup('SELECT COUNT(*)::int AS total FROM users WHERE name LIKE $1', ['%' + tag]))[0].total, 0);
        assert.equal((await call(owner, '/imports/mappings?source=' + source)).length, 0);
        await commit('patients', patientCsv, [], 'stale-revision', 409);
        const patients = await importFile('patients', patientCsv);
        assert.equal(patients.credentials.length, 2);
        assert.notEqual(patients.credentials[0].temporaryPassword, patients.credentials[1].temporaryPassword);
        const imported = (await call(owner, '/records/patients')).find(row => String(row.id) === batchIds['001']);
        assert.equal(imported.name, 'Iñigo, Érica ' + tag);
        assert.equal(imported.mobile, '09173330011');
        assert.equal(imported.address, 'Unit 1\nQuezon City');
        assert.equal(imported.birth_date.slice(0, 10), '2000-02-29');
        assert.equal(imported.consent_date.slice(0, 10), '2023-03-01');
        const again = await validate('patients', patientCsv);
        assert.equal(again.duplicates, 2);
        await commit('patients', patientCsv, [], again.revision, 409);
        const repeated = await validate('patients', csv('patients',
            `"Iñigo, Érica ${tag}",2000-02-29,Female,09173330011,,,Different issue,TRUE,2023-03-01,new-key`));
        assert.equal(repeated.duplicates, 1);

        const credentials = patients.credentials[0];
        const nextPassword = 'Fictional activation for ' + tag;
        const pending = await call(patientSession, '/login', 'POST', auth(credentials.username, credentials.temporaryPassword, 'patient'));
        assert.ok(pending.activationRequired);
        await call(patientSession, '/me', 'GET', undefined, 401);
        await call(patientSession, '/activation', 'POST', { password: nextPassword, confirmPassword: nextPassword });
        assert.equal(String((await call(patientSession, '/me')).patient_id), batchIds['001']);
        await call(patientSession, '/imports/patients/validate', 'POST', batchBody(patientCsv, []), 403);
        await call(patientSession, '/imports/mappings?source=' + source, 'GET', undefined, 403);
        const staffAccount = await call(owner, '/records/users', 'POST', { name: 'QA Import Staff ' + tag, username: 'qa-import-staff-' + tag, role: 'STAFF' });
        await call(staff, '/login', 'POST', auth('qa-import-staff-' + tag, staffAccount.temporaryPassword));
        await call(staff, '/activation', 'POST', { password: nextPassword, confirmPassword: nextPassword });
        await call(staff, '/imports/expenses/validate', 'POST', batchBody(csv('expenses', 'x,a,b,20,2023-03-05,,n'), []), 403);
        const noCsrf = await owner.post('/api/imports/patients/validate', { multipart: batchBody(patientCsv, []) });
        assert.equal(noCsrf.status(), 403);

        const service = (await call(owner, '/records/services', 'POST', { name: 'QA Therapy ' + tag, rate: '1250' })).id;
        const category = (await call(owner, '/records/categories', 'POST', { name: 'QA Expenses ' + tag })).id;
        assert.ok((await call(owner, '/imports/reference-options/services?q=' + service)).some(row => row.id === String(service)));
        const visits = csv('appointments',
            '001,source-service,2023-03-04,08:33,Completed,In clinic,,,visit',
            '001,source-service,2023-03-06,16:49,Declined,Online,,,declined');
        assert.equal((await validate('appointments', visits)).unresolved, 2);
        assert.equal((await validate('appointments', visits, [bind('services', 'source-service', 99999999)])).unresolved, 2);
        assert.equal((await validate('appointments', visits, [bind('patients', '001', batchIds['002'])])).ready, false);
        await importFile('appointments', visits, [bind('services', 'source-service', service)]);
        const patientVisits = await call(patientSession, '/records/appointments');
        assert.ok(patientVisits.some(row => String(row.id) === batchIds.visit && row.visit_time.startsWith('08:33')));
        assert.equal((await lookup('SELECT COUNT(*)::int AS count FROM appointment_reminder_deliveries WHERE appointment_id=$1', [batchIds.visit]))[0].count, 0);
        assert.equal((await validate('appointments', csv('appointments', '001,source-service,2023-03-04,08:33,Pending,In clinic,,,other'))).duplicates, 1);

        const notes = csv('notes', '001,visit,2023-03-04,"Dolor en la muñeca","First line\nSecond line",Observed,Assessment,Follow up,note');
        assert.equal((await validate('notes', notes.replace('001,visit', '002,visit'))).invalid, 1);
        await importFile('notes', notes);
        const savedNote = (await call(owner, '/records/notes')).find(row => String(row.id) === batchIds.note);
        assert.equal(savedNote.status, 'Draft');
        assert.equal(savedNote.subjective, 'First line\nSecond line');
        assert.deepEqual(await call(patientSession, '/patient/treatment-summaries'), []);

        const bills = csv('bills', '001,visit,2023-03-04,1000.00,100.00,2023-03-31,bill');
        assert.equal((await validate('bills', bills.replace('100.00', '1200.00'))).invalid, 1);
        await importFile('bills', bills);
        const bill = () => call(patientSession, '/records/bills').then(rows => rows.find(row => String(row.id) === batchIds.bill));
        assert.equal(Number((await bill()).amount), 900);
        assert.equal(Number((await bill()).balance), 900);
        assert.deepEqual(await call(patientSession, '/records/payments'), []);
        const payment = csv('payments', 'bill,300.00,2023-03-05,GCash,000012,part,001', 'bill,600.00,2023-03-06,Cash,,full,001');
        assert.equal((await validate('payments', payment.replace('600.00', '700.00'))).invalid, 1);
        assert.equal((await validate('payments', payment.replace('000012', ''))).invalid, 1);
        await importFile('payments', payment);
        assert.equal(Number((await bill()).balance), 0);
        assert.equal((await call(patientSession, '/records/payments')).find(row => String(row.id) === batchIds.part).reference_no, '000012');
        assert.equal((await call(patientSession, '/records/payments/' + batchIds.full + '/receipt')).payment.payment_date, '2023-03-06');
        const income = await lookup('SELECT amount,transaction_date::text FROM income WHERE payment_id=ANY($1::bigint[])', [[batchIds.part, batchIds.full]]);
        assert.equal(income.length, 2);
        assert.equal(income.reduce((sum, row) => sum + Number(row.amount), 0), 900);

        const expenses = csv('expenses', `category,Historically recorded ${tag},Clinic vendor,150.00,2023-03-07,original.pdf,expense`);
        await importFile('expenses', expenses, [bind('categories', 'category', category)]);
        const expense = await call(owner, '/records/expenses/' + batchIds.expense);
        assert.equal(expense.source_receipt_name, 'original.pdf');
        assert.equal(expense.has_receipt, false);
        assert.equal(expense.transaction_date, '2023-03-07');
        assert.equal(900 - Number(expense.amount), 750);
        assert.equal((await validate('expenses', expenses)).duplicates, 1);

        const failure = csv('expenses', `category,Rollback good ${tag},Vendor,1,2023-03-08,,good`,
            `category,Rollback blocked ${tag},Vendor,2,2023-03-08,,blocked`);
        const ready = await validate('expenses', failure);
        assert.equal(ready.ready, true);
        // A test-only constraint exercises a failure after the first row has already been inserted.
        const constraint = 'qa_import_' + tag;
        await db.query(`ALTER TABLE expenses ADD CONSTRAINT ${constraint} CHECK (description IS DISTINCT FROM 'Rollback blocked ${tag}')`);
        try {
            const rolledBack = await commit('expenses', failure, [], ready.revision, 409);
            assert.equal(rolledBack.saved, 0);
            assert.match(rolledBack.message, /Row 3/);
            assert.equal((await lookup('SELECT COUNT(*)::int AS count FROM expenses WHERE description LIKE $1', ['Rollback % ' + tag]))[0].count, 0);
            assert.equal((await lookup("SELECT COUNT(*)::int AS count FROM import_record_mappings WHERE source=$1 AND source_id='good'", [source]))[0].count, 0);
        } finally {
            await db.query(`ALTER TABLE expenses DROP CONSTRAINT ${constraint}`);
        }
        assert.ok((await call(owner, '/audit')).some(row => row.action === 'IMPORT_BATCH' && row.new_value.includes('rolled_back') && row.new_value.includes(source)));
        console.log(`PASS: six atomic CSV types, Unicode, mappings, readiness, rollback, first sign-in, clinical privacy and cash reconciliation. Fixture ${tag}.`);
    } finally {
        await owner.dispose();
        await patientSession.dispose();
        await staff.dispose();
        await db.end();
    }
}

verify().catch(error => { console.error(error); process.exitCode = 1; });
