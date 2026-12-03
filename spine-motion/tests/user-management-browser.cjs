// Run against a fresh disposable clinic and its PostgreSQL database on loopback.
const assert = require('node:assert/strict');
const { randomBytes } = require('node:crypto');
const { finishManagedPassword } = require('./account-fixture.cjs');

async function verify() {
    const frontend = new URL(process.env.CLINIC_TEST_FRONTEND_URL);
    const database = new URL(process.env.CLINIC_TEST_DATABASE_URL);
    assert.equal(frontend.hostname, '127.0.0.1');
    assert.ok(frontend.port && !['8080', '5173'].includes(frontend.port));
    assert.equal(database.hostname, '127.0.0.1');
    assert.ok(database.port && database.port !== '5432');
    const { chromium } = require(process.env.CLINIC_TEST_PLAYWRIGHT);
    const { Client } = require(process.env.CLINIC_TEST_PG);
    const db = new Client({ connectionString: database.href });
    const browser = await chromium.launch({ executablePath: process.env.CLINIC_TEST_CHROME, headless: true });
    const tag = randomBytes(4).toString('hex');
    const staffName = 'qa-account-staff-' + tag;
    const patientName = 'qa-account-patient-' + tag;
    const ownerName = 'qa-account-owner-' + tag;
    const safePatientName = 'qa-account-new-' + tag;
    const accounts = '/records/users';
    const currentPassword = 'Clinic QA unique ' + tag;

    const dialog = (page, name) => page.getByRole('dialog', { name, exact: true });
    const button = (page, name) => page.getByRole('button', { name, exact: true });
    const row = (page, username) => page.getByRole('row').filter({ has: page.getByRole('cell', { name: username, exact: true }) });
    const stored = async (sql, values) => (await db.query(sql, values)).rows;

    async function api(context, path, method = 'GET', payload, expected = 200) {
        const headers = {};
        if (method !== 'GET') headers['X-CSRF-TOKEN'] = (await (await context.request.get('/api/csrf')).json()).token;
        const response = await context.request.fetch('/api' + path, { method, headers, data: payload });
        const body = await response.json();
        assert.equal(response.status(), expected, path + ': ' + (body.message || response.status()));
        return body;
    }

    async function signIn(page, username, password) {
        await page.goto('/');
        await page.getByRole('banner').getByRole('button', { name: 'Book an Appointment' }).click();
        await page.getByRole('dialog').getByRole('button', { name: /I.m clinic personnel/ }).click();
        await page.getByLabel('Username', { exact: true }).fill(username);
        await page.getByLabel('Password', { exact: true }).fill(password);
        await button(page, 'Sign in').click();
    }

    async function beginDelete(page, username) {
        await button(row(page, username), 'Delete').click();
        const first = dialog(page, 'Delete User Account');
        await first.getByText(username, { exact: true }).first().waitFor();
        return first;
    }

    async function confirmDelete(page) {
        await button(dialog(page, 'Delete User Account'), 'Continue').click();
        const final = dialog(page, 'Confirm Permanent Deletion');
        await final.getByText(/This action cannot be undone/).waitFor();
        await button(final, 'Permanently Delete').click();
    }

    try {
        await db.connect();
        await db.query('SET search_path TO spine_motion');
        const owner = await browser.newContext({ baseURL: frontend.origin, viewport: { width: 390, height: 844 } });
        const page = await owner.newPage();
        await signIn(page, 'owner', process.env.CLINIC_TEST_OWNER_PASSWORD);
        await page.getByRole('heading', { name: 'Clinic Dashboard' }).waitFor();
        await page.goto('/users');
        await row(page, 'owner').waitFor();
        const ownerId = (await api(owner, '/me')).id;
        assert.equal(await button(row(page, 'owner'), 'Delete').isDisabled(), true);
        await api(owner, accounts + '/' + ownerId, 'DELETE', undefined, 400);

        await page.getByRole('button', { name: /Create Account/ }).click();
        const create = dialog(page, 'Create Account');
        assert.equal(await create.getByLabel(/Condition|Diagnosis/).count(), 0);
        assert.equal(await create.getByRole('button', { name: 'Generate', exact: true }).count(), 1);
        await create.getByLabel('Full Name', { exact: true }).fill('QA Staff ' + tag);
        await create.getByLabel('Username', { exact: true }).fill(staffName);
        await create.getByLabel('Date of Birth').fill('1994-07-08');
        await create.getByLabel('Mobile Number').fill('09171234567');
        await create.getByLabel('Email', { exact: true }).fill(staffName + '@example.test');
        await create.getByLabel('Authorize Clinical Documentation').check();
        await button(create, 'Create Account').click();
        const credentials = dialog(page, 'Temporary Password');
        const staffTemporary = await credentials.locator('code').textContent();
        assert.ok(staffTemporary.length >= 12);
        await button(credentials, 'Done').click();
        const staffAccount = (await api(owner, accounts)).find(account => account.username === staffName);
        assert.equal((await stored('SELECT COUNT(*)::int AS count FROM users WHERE id=$1', [staffAccount.id]))[0].count, 1);
        await api(owner, accounts, 'POST', { name: 'Duplicate', username: staffName.toUpperCase(), role: 'STAFF' }, 409);
        await api(owner, accounts, 'POST', { username: 'missing-' + tag, role: 'STAFF' }, 400);
        await api(owner, accounts + '/' + staffAccount.id, 'PUT', { birth_date: '2999-01-01' }, 400);
        await api(owner, accounts + '/' + staffAccount.id, 'PUT', { mobile: 'abc', email: 'bad' }, 400);

        assert.deepEqual(await row(page, staffName).getByRole('button').allTextContents(), ['View', 'Edit', 'Delete']);
        const actionBoxes = await Promise.all(['View', 'Edit', 'Delete'].map(label => button(row(page, staffName), label).boundingBox()));
        assert.ok(actionBoxes[0].x + actionBoxes[0].width <= actionBoxes[1].x);
        assert.ok(actionBoxes[1].x + actionBoxes[1].width <= actionBoxes[2].x);
        await button(row(page, staffName), 'View').click();
        const view = dialog(page, 'View Account');
        await view.getByText(staffName + '@example.test').waitFor();
        assert.equal(await view.locator('.user-avatar').count(), 1);
        assert.equal(await view.getByText(/Condition|Diagnosis|password_hash/).count(), 0);
        await view.getByRole('button', { name: 'Close', exact: true }).last().click();

        const staff = await browser.newContext({ baseURL: frontend.origin });
        const staffPage = await staff.newPage();
        await signIn(staffPage, staffName, staffTemporary);
        await staffPage.getByRole('heading', { name: 'Create Your Password' }).waitFor();
        assert.equal(await staffPage.getByLabel('Activation code').count(), 0);
        await api(staff, '/me', 'GET', undefined, 401);
        await finishManagedPassword(staffPage, staffTemporary);
        await staffPage.getByRole('heading', { name: 'Clinic Dashboard' }).waitFor();
        await api(staff, accounts + '/' + staffAccount.id, 'DELETE', undefined, 403);

        await button(row(page, staffName), 'Edit').click();
        const edit = dialog(page, 'Edit Account');
        assert.equal(await edit.getByLabel(/Condition|Diagnosis/).count(), 0);
        const addPassword = edit.getByLabel('Add Password', { exact: true });
        assert.equal(await addPassword.isVisible(), true);
        assert.equal(await addPassword.getAttribute('type'), 'password');
        assert.equal(await addPassword.getAttribute('placeholder'), 'Enter new password');
        assert.equal(await addPassword.inputValue(), '');
        await edit.getByText('Leave blank to keep the existing password.', { exact: true }).waitFor();
        assert.equal(await edit.getByRole('button', { name: 'Generate', exact: true }).count(), 0);
        assert.equal(await edit.getByRole('checkbox', { name: 'Reset Password', exact: true }).count(), 0);
        assert.equal(await edit.getByLabel('Email', { exact: true }).inputValue(), staffName + '@example.test');
        await edit.getByLabel('Authorize Clinical Documentation').uncheck();
        await edit.getByLabel('Address').fill('Fictional clinic contact');
        await button(edit, 'Save Changes').click();
        await page.getByText('Account updated.', { exact: true }).waitFor();
        assert.equal((await api(staff, '/me')).clinical_notes_access, false);
        assert.equal((await api(staff, '/me')).address, 'Fictional clinic contact');

        const unchangedPasswordSession = await browser.newContext({ baseURL: frontend.origin });
        const unchangedLogin = await api(unchangedPasswordSession, '/login', 'POST',
            { username: staffName, portal: 'clinic', password: staffTemporary + ' changed' });
        assert.equal(unchangedLogin.codeRequired, false);
        assert.equal((await api(unchangedPasswordSession, '/me')).id, staffAccount.id);

        await button(row(page, staffName), 'Edit').click();
        const editPassword = edit.getByLabel('Add Password', { exact: true });
        await editPassword.fill(currentPassword.slice(0, 5));
        await editPassword.evaluate(input => input.setSelectionRange(2, 2));
        const hiddenBounds = await editPassword.boundingBox();
        await button(edit, 'Show Password').click();
        assert.equal(await editPassword.getAttribute('type'), 'text');
        assert.equal(await editPassword.inputValue(), currentPassword.slice(0, 5));
        assert.equal(await editPassword.evaluate(input => input.selectionStart), 2);
        const visibleBounds = await editPassword.boundingBox();
        assert.equal(visibleBounds.width, hiddenBounds.width);
        assert.equal(visibleBounds.height, hiddenBounds.height);
        assert.equal(await edit.isVisible(), true);
        await button(edit, 'Hide Password').click();
        assert.equal(await editPassword.getAttribute('type'), 'password');
        assert.equal(await editPassword.inputValue(), currentPassword.slice(0, 5));
        assert.equal(await editPassword.evaluate(input => input.selectionStart), 2);
        await button(edit, 'Save Changes').click();
        await edit.locator('.account-feedback').getByRole('alert').getByText(/at least 12 characters/).waitFor();
        assert.equal(await edit.isVisible(), true);
        await editPassword.fill(currentPassword);
        await button(edit, 'Save Changes').click();
        await page.getByText('Account updated.', { exact: true }).waitFor();
        assert.equal(await dialog(page, 'Temporary Password').count(), 0);
        const pendingStaff = await browser.newContext({ baseURL: frontend.origin });
        await api(pendingStaff, '/login', 'POST', { username: staffName, portal: 'clinic', password: staffTemporary + ' changed' }, 401);
        assert.equal((await api(pendingStaff, '/login', 'POST', { username: staffName, portal: 'clinic', password: currentPassword })).codeRequired, false);
        const replacement = currentPassword + ' changed';
        const nextStaff = await browser.newContext({ baseURL: frontend.origin });
        await api(nextStaff, '/login', 'POST', { username: staffName, portal: 'clinic', password: currentPassword });
        await api(nextStaff, '/activation', 'POST', { password: replacement, confirmPassword: replacement });
        await api(pendingStaff, '/login', 'POST', { username: staffName, portal: 'clinic', password: currentPassword }, 401);
        await api(pendingStaff, '/activation', 'POST', { password: currentPassword + ' expired', confirmPassword: currentPassword + ' expired' }, 401);
        await api(staff, '/me', 'GET', undefined, 401);
        await api(owner, accounts + '/' + staffAccount.id, 'PUT', { active: false });
        await api(nextStaff, '/me', 'GET', undefined, 401);
        await api(owner, accounts + '/' + staffAccount.id, 'PUT', { active: true });
        await api(nextStaff, '/login', 'POST', { username: staffName, portal: 'clinic', password: replacement });

        const profile = { role: 'PATIENT', create_patient: true, birth_date: '1999-02-03',
            mobile: '09179990001', consent: true, consent_date: '2025-02-03' };
        await api(owner, accounts, 'POST', { ...profile, username: patientName, name: patientName, consent: false }, 400);
        const patientCreated = await api(owner, accounts, 'POST', { ...profile, username: patientName, name: patientName });
        const patient = await api(owner, accounts + '/' + patientCreated.id);
        assert.equal((await stored('SELECT condition_name FROM patients WHERE id=$1', [patient.patient_id]))[0].condition_name, null);
        assert.ok(!('condition_name' in patient) && !('password_hash' in patient));
        await api(owner, accounts, 'POST', { ...profile, username: patientName + '-duplicate', name: patientName }, 409);
        const patientSession = await browser.newContext({ baseURL: frontend.origin });
        await api(patientSession, '/login', 'POST', { username: patientName, portal: 'patient', password: patientCreated.temporaryPassword });
        await api(patientSession, '/activation', 'POST', { password: replacement, confirmPassword: replacement });

        const [service] = await stored('INSERT INTO services(name,rate) VALUES($1,100) RETURNING id', [tag]);
        const [visit] = await stored(`INSERT INTO appointments(patient_id,service_id,visit_date,visit_time,status,visit_type)
            VALUES($1,$2,'2025-02-03','18:00','Completed','In clinic') RETURNING id`, [patient.patient_id, service.id]);
        const [note] = await stored(`INSERT INTO notes(patient_id,appointment_id,session_date,diagnosis,subjective,objective,
            assessment,plan,recorded_by,recorded_by_name)
            VALUES($1,$2,'2025-02-03','Test','Test','Test','Test','Test',$3,'QA Author') RETURNING id`, [patient.patient_id, visit.id, staffAccount.id]);
        await stored(`INSERT INTO note_amendments(note_id,author_id,author_name,reason,documentation)
            VALUES($1,$2,'QA Author','Test','Test')`, [note.id, staffAccount.id]);
        const [sent] = await stored("INSERT INTO messages(patient_id,message,sender,sender_id,sender_side) VALUES($1,'Test',$2,$3,'CLINIC') RETURNING id",
            [patient.patient_id, staffName, staffAccount.id]);
        await stored('INSERT INTO message_hides(user_id,message_id) VALUES($1,$2)', [staffAccount.id, sent.id]);
        await stored("INSERT INTO user_profile_pictures(user_id,content_type,content) VALUES($1,'image/png',$2)",
            [staffAccount.id, Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+j8xkAAAAASUVORK5CYII=', 'base64')]);
        const [bill] = await stored(`INSERT INTO bills(patient_id,appointment_id,bill_date,amount,discount,due_date)
            VALUES($1,$2,'2025-02-03',100,0,'2025-02-03') RETURNING id`, [patient.patient_id, visit.id]);
        const [payment] = await stored(`INSERT INTO payments(bill_id,amount,payment_date,method)
            VALUES($1,100,'2025-02-03','Cash') RETURNING id`, [bill.id]);
        await stored("INSERT INTO audit_log(actor,action,record_type,record_id) VALUES($1,'CREATE','payments',$2)",
            [staffName, payment.id]);

        const guardTable = 'qa_account_block_' + tag;
        await db.query('CREATE TABLE ' + guardTable + '(user_id BIGINT REFERENCES users(id))');
        await stored('INSERT INTO ' + guardTable + ' VALUES($1)', [staffAccount.id]);
        await api(owner, accounts + '/' + staffAccount.id, 'DELETE', undefined, 409);
        assert.equal((await stored('SELECT recorded_by FROM notes WHERE id=$1', [note.id]))[0].recorded_by, String(staffAccount.id));
        assert.equal((await stored('SELECT user_id FROM user_profile_pictures WHERE user_id=$1', [staffAccount.id])).length, 1);
        assert.equal((await api(nextStaff, '/me')).id, staffAccount.id);
        await stored('DELETE FROM ' + guardTable + ' WHERE user_id=$1', [staffAccount.id]);

        await page.reload();
        await button(await beginDelete(page, staffName), 'Continue').click();
        await button(dialog(page, 'Confirm Permanent Deletion'), 'Cancel').click();
        await row(page, staffName).waitFor();
        await beginDelete(page, staffName);
        await confirmDelete(page);
        await page.getByText('User account permanently deleted.', { exact: true }).waitFor();
        await row(page, staffName).waitFor({ state: 'hidden' });
        await api(owner, accounts + '/' + staffAccount.id, 'GET', undefined, 404);
        assert.equal((await stored('SELECT id FROM users WHERE id=$1', [staffAccount.id])).length, 0);
        assert.equal((await stored('SELECT user_id FROM user_profile_pictures WHERE user_id=$1', [staffAccount.id])).length, 0);
        assert.equal((await stored('SELECT id FROM message_hides WHERE message_id=$1', [sent.id])).length, 0);
        assert.deepEqual((await stored('SELECT recorded_by,former_recorded_by,recorded_by_name FROM notes WHERE id=$1', [note.id]))[0],
            { recorded_by: null, former_recorded_by: String(staffAccount.id), recorded_by_name: 'QA Author' });
        assert.deepEqual((await stored('SELECT author_id,former_author_id FROM note_amendments WHERE note_id=$1', [note.id]))[0],
            { author_id: null, former_author_id: String(staffAccount.id) });
        const [message] = await stored('SELECT sender_id,former_sender_role FROM messages WHERE patient_id=$1', [patient.patient_id]);
        assert.deepEqual(message, { sender_id: null, former_sender_role: 'STAFF' });
        await api(nextStaff, '/me', 'GET', undefined, 401);
        await api(nextStaff, '/login', 'POST', { username: staffName, portal: 'clinic', password: replacement }, 401);

        const patientConfirm = await beginDelete(page, patientName);
        await patientConfirm.getByText(/must be retained/).waitFor();
        await api(owner, accounts + '/' + patient.id + '?patientId=' + patient.patient_id, 'DELETE', undefined, 409);
        await confirmDelete(page);
        await row(page, patientName).waitFor({ state: 'hidden' });
        await api(patientSession, '/me', 'GET', undefined, 401);
        assert.equal((await stored('SELECT id FROM patients WHERE id=$1', [patient.patient_id])).length, 1);
        assert.equal((await stored('SELECT id FROM payments WHERE id=$1', [payment.id])).length, 1);
        assert.equal((await stored("SELECT actor FROM audit_log WHERE action='CREATE' AND record_type='payments' AND record_id=$1", [payment.id]))[0].actor, staffName);

        await page.getByRole('button', { name: /Create Account/ }).click();
        await create.getByLabel('Account Role').selectOption('PATIENT');
        await create.getByLabel('Patient Record', { exact: true }).selectOption('new');
        await create.getByLabel('Full Name').fill(safePatientName);
        await create.getByLabel('Username', { exact: true }).fill(safePatientName);
        await create.getByLabel('Date of Birth').fill('2000-02-03');
        await create.getByLabel('Mobile Number').fill('09179990002');
        await create.getByLabel('Privacy Consent').check();
        await create.getByLabel('Consent Date').fill('2025-02-03');
        assert.equal(await create.getByText(/Clinical Documentation|Condition|Diagnosis/).count(), 0);
        await button(create, 'Create Account').click();
        await button(credentials, 'Done').click();
        const safe = (await api(owner, accounts)).find(account => account.username === safePatientName);
        await (await beginDelete(page, safePatientName)).getByLabel(/Also delete the linked patient record/).check();
        await confirmDelete(page);
        await page.getByText(/User account and linked patient record permanently deleted/).waitFor();
        assert.equal((await stored('SELECT id FROM patients WHERE id=$1', [safe.patient_id])).length, 0);

        await page.getByRole('button', { name: /Create Account/ }).click();
        await create.getByLabel('Account Role').selectOption('PATIENT');
        await create.getByRole('combobox', { name: 'Linked Patient' }).fill(patientName);
        await create.getByRole('option', { name: new RegExp(patientName) }).click();
        const linkedName = patientName + '-relinked';
        await create.getByLabel('Username', { exact: true }).fill(linkedName);
        await button(create, 'Create Account').click();
        await button(credentials, 'Done').click();
        const linked = (await api(owner, accounts)).find(account => account.username === linkedName);
        assert.equal((await api(owner, accounts + '/' + linked.id)).patient_id, patient.patient_id);
        await api(owner, accounts + '/' + linked.id, 'DELETE');
        const otherOwner = await api(owner, accounts, 'POST', { username: ownerName, role: 'OWNER', name: ownerName });
        assert.notEqual(otherOwner.temporaryPassword, patientCreated.temporaryPassword);
        const ownerFixture = await browser.newContext({ baseURL: frontend.origin });
        await api(ownerFixture, '/login', 'POST', { username: ownerName, portal: 'clinic', password: otherOwner.temporaryPassword });
        await api(ownerFixture, '/activation', 'POST', { password: replacement, confirmPassword: replacement });
        await api(ownerFixture, accounts + '/' + otherOwner.id, 'DELETE', undefined, 400);
        await api(owner, accounts + '/' + otherOwner.id, 'PUT', { role: 'STAFF' });
        await api(ownerFixture, '/me', 'GET', undefined, 401);
        await api(owner, accounts + '/' + otherOwner.id, 'DELETE');
        await page.reload();
        await row(page, 'owner').waitFor();
        assert.deepEqual((await api(owner, accounts)).filter(account => account.username.endsWith(tag)), []);
        assert.equal((await stored("SELECT COUNT(*)::int AS count FROM audit_log WHERE action='DELETE_ACCOUNT' AND record_id=$1", [patient.id]))[0].count, 1);
        await page.goto('/patients');
        await page.getByRole('button', { name: /Register patient/i }).click();
        const patientRegistration = dialog(page, 'Register patient');
        assert.equal(await patientRegistration.getByLabel(/Condition \/ diagnosis/i).count(), 1);
        assert.equal(await patientRegistration.getByLabel(/Condition \/ diagnosis/i).getAttribute('required'), '');
        console.log(`PASS: account creation, overlays, validation, activation, privileges, deletion, rollback, and retained history. Fixture ${tag}.`);
    } finally {
        await browser.close();
        await db.end();
    }
}

verify().catch(error => { console.error(error); process.exitCode = 1; });
