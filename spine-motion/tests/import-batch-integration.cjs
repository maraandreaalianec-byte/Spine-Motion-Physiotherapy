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
    const { request, chromium } = require(process.env.CLINIC_TEST_PLAYWRIGHT);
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
        notes: 'patient_id,appointment_id,session_date,diagnosis,subjective,objective,assessment,plan,program_id,source_id',
        bills: 'patient_id,appointment_id,bill_date,amount,discount,due_date,source_id,discount_type',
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

    async function verifyDashboards(registeredPatients, clinicDate, programName) {
        const browser = await chromium.launch({ executablePath: process.env.CLINIC_TEST_CHROME, headless: true });
        try {
            for (const [session, patient] of [[owner, false], [staff, false], [patientSession, true]]) {
                const context = await browser.newContext({ storageState: await session.storageState() });
                try {
                    const page = await context.newPage();
                    const errors = [];
                    page.on('pageerror', error => errors.push(error.message));
                    await page.goto(frontend.origin);
                    await page.getByRole('heading', { name: patient ? /^Welcome,/ : 'Clinic Dashboard' }).waitFor();
                    const stat = (label, value) => page.locator('.stat').filter({ has: page.getByText(label, { exact: true }) })
                        .getByText(value, { exact: true }).waitFor();
                    await stat('Outstanding balance', '₱300.00');
                    if (patient) {
                        await stat('Assigned exercises', '1');
                        await page.locator('section').filter({ has: page.getByRole('heading', { name: 'Appointment requests and history' }) })
                            .getByText(/Mar 04, 2023/).waitFor();
                        assert.equal(await page.getByRole('heading', { name: 'Financial overview' }).count(), 0);
                    } else {
                        await stat('Registered patients', String(registeredPatients));
                        await stat('Total income', '₱100.00');
                        await stat('Total expenses', '₱40.00');
                        await stat('Net income', '₱60.00');
                        await page.goto(frontend.origin + '/reports');
                        await page.getByLabel('From date').fill('2023-03-01');
                        await page.getByLabel('To date').fill('2023-03-31');
                        const summary = page.getByRole('region', { name: 'Financial summary' });
                        for (const value of ['₱900.00', '₱150.00', '₱750.00']) {
                            await summary.getByText(value, { exact: true }).waitFor();
                        }
                        await page.getByLabel('From date').fill(clinicDate);
                        await page.getByLabel('To date').fill(clinicDate);
                        for (const value of ['₱100.00', '₱40.00', '₱60.00']) {
                            await summary.getByText(value, { exact: true }).waitFor();
                        }
                        if (session === owner) {
                            await page.goto(frontend.origin + '/notes');
                            await page.getByRole('row').filter({ hasText: 'Dolor en la muñeca' })
                                .getByRole('button', { name: 'View', exact: true }).click();
                            await page.getByRole('dialog', { name: 'Treatment Note' })
                                .getByText(programName, { exact: true }).waitFor();
                        }
                    }
                    assert.deepEqual(errors, []);
                } finally {
                    await context.close();
                }
            }
        } finally {
            await browser.close();
        }
    }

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
            const visitId = mapped('appointments', '20001');
            const noteId = mapped('notes', 'note');
            const billId = mapped('bills', '30001');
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
            for (const [type, external] of [['services', '201'], ['categories', '401'], ['programs', '301']]) {
                assert.ok(mapped(type, external));
            }
            assert.equal((await validate('payments', csv('payments', '30002,5.00,2023-03-09,Cash,,second-visit-payment,001'))).ready, true);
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
            '001,201,2023-03-04,08:33,Completed,In clinic,,,20001',
            '001,201,2023-03-06,16:49,Declined,Online,,,declined',
            '001,201,2023-03-08,10:30,Completed,In clinic,,,20002');
        assert.equal((await validate('appointments', visits)).unresolved, 3);
        assert.equal((await validate('appointments', visits, [bind('services', '201', 99999999)])).unresolved, 3);
        assert.equal((await validate('appointments', visits, [bind('patients', '001', batchIds['002'])])).ready, false);
        await validate('appointments', visits, [bind('services', '201', service), bind('services', '201', service)], 400);
        await importFile('appointments', visits, [bind('services', '201', service)]);
        const anotherSource = await call(owner, '/imports/appointments/validate', 'POST',
            { ...batchBody(visits, []), source: source + '-other' });
        assert.equal(anotherSource.unresolved, 3);
        const patientVisits = await call(patientSession, '/records/appointments');
        assert.ok(patientVisits.some(row => String(row.id) === batchIds['20001'] && row.visit_time.startsWith('08:33')));
        assert.equal((await lookup('SELECT COUNT(*)::int AS count FROM appointment_reminder_deliveries WHERE appointment_id=$1', [batchIds['20001']]))[0].count, 0);
        assert.equal((await validate('appointments', csv('appointments', '001,201,2023-03-04,08:33,Pending,In clinic,,,other'))).duplicates, 1);

        const [programName] = await call(owner, '/records/programs/names');
        const exercise = await call(owner, '/records/exercises', 'POST', {
            name: 'QA Import Exercise ' + tag, category: 'Fixture', instructions: 'Fictional data',
        });
        const programValues = { name: programName, exercise_id: exercise.id, sets: 2, repetitions: 5,
            assigned_date: '2023-03-02', status: 'Active' };
        const ownProgram = await call(owner, '/records/programs', 'POST', { ...programValues, patient_id: batchIds['001'] });
        const otherProgram = await call(owner, '/records/programs', 'POST', { ...programValues, patient_id: batchIds['002'] });
        const previousPrograms = await call(owner, '/records/programs');
        const notes = csv('notes', '001,20001,2023-03-04,"Dolor en la muñeca","First line\nSecond line",Observed,Assessment,Follow up,301,note');
        assert.equal((await validate('notes', notes.replace('001,20001', '002,20001'))).invalid, 1);
        const wrongProgram = await validate('notes', notes, [bind('programs', '301', otherProgram.id)]);
        assert.match(wrongProgram.rows[0].issues[0].message, /different patient/);
        await importFile('notes', notes, [bind('programs', '301', ownProgram.id)]);
        const savedNote = (await call(owner, '/records/notes')).find(row => String(row.id) === batchIds.note);
        assert.equal(savedNote.status, 'Draft');
        assert.equal(savedNote.subjective, 'First line\nSecond line');
        assert.equal(savedNote.program_id, ownProgram.id);
        assert.equal(savedNote.program_name, programName);
        assert.deepEqual(await call(owner, '/records/programs'), previousPrograms);
        assert.deepEqual((await call(patientSession, '/records/programs')).map(row => row.id), [ownProgram.id]);
        assert.deepEqual(await call(patientSession, '/patient/treatment-summaries'), []);

        const bills = csv('bills', '001,20001,2023-03-04,1000.00,100.00,2023-03-31,30001,',
            '001,20002,2023-03-08,450.00,50.00,2023-03-31,30002,PhilHealth');
        assert.equal((await validate('bills', bills.replace('100.00', '1200.00'))).invalid, 1);
        await importFile('bills', bills);
        const bill = () => call(patientSession, '/records/bills').then(rows => rows.find(row => String(row.id) === batchIds['30001']));
        assert.equal(Number((await bill()).amount), 900);
        assert.equal(Number((await bill()).balance), 900);
        // The unclassified legacy discount stores net and discount without inventing a discount type.
        assert.equal(Number((await bill()).service_subtotal), 1000);
        assert.deepEqual(await lookup('SELECT (amount + discount)::text AS gross, discount_type FROM bills WHERE id=$1',
            [batchIds['30001']]), [{ gross: '1000.00', discount_type: null }]);
        assert.deepEqual(await lookup('SELECT service_rate::text AS gross, discount::text FROM bills WHERE id=$1',
            [batchIds['30002']]), [{ gross: '450.00', discount: '50.00' }]);
        assert.deepEqual(await call(patientSession, '/records/payments'), []);
        const part = '30001,300.00,2023-03-05,GCash,000012,part,001';
        const full = '30001,600.00,2023-03-06,Cash,,full,001';
        const payment = csv('payments', part, full);
        assert.equal((await validate('payments', payment.replace('600.00', '700.00'))).invalid, 1);
        assert.equal((await validate('payments', payment.replace('000012', ''))).invalid, 1);
        await importFile('payments', csv('payments', part));
        assert.equal(Number((await bill()).balance), 600);
        await importFile('payments', csv('payments', full));
        assert.equal(Number((await bill()).balance), 0);
        assert.equal((await call(patientSession, '/records/payments')).find(row => String(row.id) === batchIds.part).reference_no, '000012');
        assert.equal((await call(patientSession, '/records/payments/' + batchIds.full + '/receipt')).payment.payment_date, '2023-03-06');
        const income = await lookup('SELECT amount,transaction_date::text FROM income WHERE payment_id=ANY($1::bigint[])', [[batchIds.part, batchIds.full]]);
        assert.equal(income.length, 2);
        assert.equal(income.reduce((sum, row) => sum + Number(row.amount), 0), 900);
        assert.equal((await validate('payments', payment)).duplicates, 2);
        assert.equal((await lookup('SELECT count(*)::int AS total FROM payments WHERE bill_id=$1', [batchIds['30002']]))[0].total, 0);

        await call(owner, '/records/recurring', 'POST', {
            description: 'Existing schedule ' + tag, category_id: category, amount: 42, next_due: '2099-03-01', frequency: 'Monthly',
        });
        const previousSchedules = await call(owner, '/records/recurring');
        const expenses = csv('expenses', `401,Historically recorded ${tag},Clinic vendor,150.00,2023-03-07,original.pdf,expense`);
        await importFile('expenses', expenses, [bind('categories', '401', category)]);
        const expense = await call(owner, '/records/expenses/' + batchIds.expense);
        assert.equal(expense.source_receipt_name, 'original.pdf');
        assert.equal(expense.has_receipt, false);
        assert.equal(expense.transaction_date, '2023-03-07');
        assert.equal(expense.category_id, category);
        assert.equal(expense.recurring_id, null);
        assert.deepEqual(await call(owner, '/records/recurring'), previousSchedules);
        assert.equal(900 - Number(expense.amount), 750);
        assert.equal((await validate('expenses', expenses)).duplicates, 1);

        const failure = csv('expenses', `401,Rollback good ${tag},Vendor,1,2023-03-08,,good`,
            `401,Rollback blocked ${tag},Vendor,2,2023-03-08,,blocked`);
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
        const clinicDate = new Intl.DateTimeFormat('en-CA', { timeZone: 'Asia/Manila', year: 'numeric', month: '2-digit', day: '2-digit' }).format(new Date());
        await importFile('payments', csv('payments', `30002,100.00,${clinicDate},Cash,,current-payment,001`));
        await importFile('expenses', csv('expenses', `401,Current expense ${tag},Clinic vendor,40.00,${clinicDate},,current-expense`));
        const permissions = await call(owner, '/permissions/staff');
        const dashboardPermissions = Object.fromEntries(['patients', 'appointments', 'services', 'bills', 'income', 'expenses', 'categories']
            .map(type => [type, permissions[type] === 'edit' ? 'edit' : 'view']));
        try {
            await call(owner, '/permissions/staff', 'PUT', { ...permissions, ...dashboardPermissions });
            await verifyDashboards((await call(owner, '/records/patients')).length, clinicDate, programName);
        } finally {
            await call(owner, '/permissions/staff', 'PUT', permissions);
        }
        console.log(`PASS: six atomic CSV types, Unicode, mappings, readiness, rollback, first sign-in, clinical privacy and cash reconciliation. Fixture ${tag}.`);
    } finally {
        await owner.dispose();
        await patientSession.dispose();
        await staff.dispose();
        await db.end();
    }
}

verify().catch(error => { console.error(error); process.exitCode = 1; });
