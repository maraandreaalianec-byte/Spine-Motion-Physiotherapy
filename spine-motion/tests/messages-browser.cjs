// Launch only against an isolated clinic API and the frontend preview on loopback.
const assert = require('node:assert/strict');
const { randomBytes } = require('node:crypto');

async function verify() {
    const url = new URL(process.env.CLINIC_TEST_FRONTEND_URL);
    assert.equal(url.hostname, '127.0.0.1');
    assert.ok(url.port && !['5173', '8080'].includes(url.port));
    const { chromium } = require(process.env.CLINIC_TEST_PLAYWRIGHT);
    const browser = await chromium.launch({ executablePath: process.env.CLINIC_TEST_CHROME, headless: true });
    const errors = [];
    const tag = randomBytes(4).toString('hex');
    const patientName = 'Fictional QA Santos ' + tag;
    const ownerPassword = process.env.CLINIC_TEST_OWNER_PASSWORD;
    const testPassword = 'Fictional messaging QA password!';
    const dialog = page => page.getByRole('dialog');
    const bubble = (page, message) => page.locator('[data-message-id]').filter({
        has: page.locator('.bubble').filter({ hasText: message }),
    });
    const picker = page => page.getByRole('combobox', { name: 'Patient Name' });
    const conversation = (page, name = patientName) => page.locator('.message-thread-select').filter({ hasText: name });

    async function open() {
        const context = await browser.newContext({ baseURL: url.origin });
        const page = await context.newPage();
        page.setDefaultTimeout(15000);
        let authenticated = false;
        function expected(status, resource) {
            const pathname = new URL(resource || '/', url).pathname;
            return (status === 401 && pathname === '/api/me' && !authenticated)
                || (status === 404 && pathname === '/favicon.ico');
        }
        page.on('pageerror', error => errors.push(error.message));
        page.on('response', response => {
            if (response.status() >= 400 && !expected(response.status(), response.url())) {
                errors.push(response.status() + ' ' + new URL(response.url()).pathname);
            }
        });
        page.on('console', message => {
            if (message.type() !== 'error') return;
            const status = Number(message.text().match(/^Failed to load resource: .*status of (\d+)/)?.[1]);
            if (!expected(status, message.location().url)) errors.push(message.text() + ' ' + message.location().url);
        });
        return { context, page, signedIn: () => { authenticated = true; } };
    }

    async function api(context, path, method = 'GET', body) {
        const headers = method === 'GET' ? {} : {
            'X-CSRF-TOKEN': (await (await context.request.get('/api/csrf')).json()).token,
        };
        const response = await context.request.fetch('/api' + path, { method, data: body, headers });
        assert.equal(response.status(), 200, path + ': ' + await response.text());
        return response.json();
    }

    async function login(name, password) {
        const session = await open();
        const { page } = session;
        await page.goto('/');
        await page.getByRole('button', { name: /clinic personnel/ }).click();
        await page.getByLabel('Username', { exact: true }).fill(name);
        await page.getByLabel('Password', { exact: true }).fill(password);
        await page.getByRole('button', { name: 'Sign in', exact: true }).click();
        await page.getByRole('heading', { name: 'Clinic Dashboard' }).waitFor();
        session.signedIn();
        await page.goto('/messages');
        return session;
    }

    async function register(name, mobile) {
        const session = await open();
        session.id = (await api(session.context, '/register', 'POST', { portal: 'patient', username: name, name,
            password: testPassword, confirmPassword: testPassword, birth_date: '1998-02-05', mobile,
            consent: true, condition_name: 'Fictional QA' })).patient_id;
        session.signedIn();
        return session;
    }

    async function recipient(page, name = patientName, query = '  sAN  ') {
        await page.bringToFront();
        await picker(page).click();
        await picker(page).fill(query);
        await page.getByRole('option').filter({ hasText: name }).click();
        await page.getByRole('heading', { name, exact: true }).waitFor();
    }

    async function send(page, text) {
        await page.bringToFront();
        await page.getByRole('textbox', { name: 'Message', exact: true }).fill(text);
        await page.getByRole('button', { name: 'Send', exact: true }).click();
        try {
            await bubble(page, text).waitFor();
        } catch (error) {
            throw new Error(JSON.stringify({
                messages: await page.locator('.thread').innerText(),
                alerts: await page.getByRole('alert').allTextContents(),
            }), { cause: error });
        }
    }

    async function messageRecord(context, patientId, text) {
        const path = patientId
            ? '/messages/workspace?patient_id=' + encodeURIComponent(patientId)
            : '/messages/workspace';
        const workspace = await api(context, path);
        const message = workspace.messages.find(row => row.message === text);
        assert.ok(message, 'Message record was not returned by the workspace API.');
        return message;
    }

    async function roleAppearance(page, message, outgoing, background) {
        const row = bubble(page, message.message);
        const role = message.sender_role.charAt(0) + message.sender_role.slice(1).toLowerCase();
        await row.locator('.message-sender').getByText(message.sender_name, { exact: true }).waitFor();
        await row.locator('.message-role').getByText(role, { exact: true }).waitFor();
        assert.equal(await row.locator('.bubble').evaluate(element => getComputedStyle(element).backgroundColor), background);
        const alignment = await row.evaluate(element => {
            const thread = element.closest('.thread').getBoundingClientRect();
            const bubbleGroup = element.getBoundingClientRect();
            return { left: bubbleGroup.left - thread.left, right: thread.right - bubbleGroup.right };
        });
        assert.equal(alignment.right < alignment.left, outgoing);
    }

    async function messageAction(page, text, action) {
        const row = bubble(page, text);
        await row.hover();
        await row.getByRole('button', { name: 'Message actions', exact: true }).click();
        await row.getByRole('button', { name: action, exact: true }).click();
    }

    async function conversationAction(page) {
        await page.getByRole('button', { name: 'Conversation actions', exact: true }).click();
        await page.getByRole('button', { name: 'Delete Conversation', exact: true }).click();
        await dialog(page).getByRole('heading', { name: 'Delete Conversation?' }).waitFor();
    }

    async function secondConfirmation(page, kind, confirm) {
        await dialog(page).getByRole('button', { name: 'Delete', exact: true }).click();
        await dialog(page).getByRole('heading', { name: 'Confirm ' + kind + ' Deletion', exact: true }).waitFor();
        assert.equal(await dialog(page).locator('input').count(), 0);
        await dialog(page).getByRole('button', { name: confirm ? 'Confirm Delete' : 'Cancel', exact: true }).click();
        await dialog(page).waitFor({ state: 'detached' });
    }

    try {
        const owner = await login('owner', ownerPassword);
        const prior = await api(owner.context, '/permissions/staff');
        await api(owner.context, '/permissions/staff', 'PUT', { ...prior, messages: 'edit', patients: 'edit' });
        const staffName = 'qa-message-staff-' + tag;
        await api(owner.context, '/records/users', 'POST', { username: staffName, name: 'Fictional Messaging Staff',
            role: 'STAFF', active: true, password: testPassword });
        const staff = await login(staffName, testPassword);
        const patient = await register(patientName, '09170014610');
        const otherName = 'Fictional QA Lim ' + tag;
        const other = await register(otherName, '09170014611');

        await recipient(staff.page);
        await send(staff.page, 'QA staff message');
        const staffMessage = await messageRecord(staff.context, patient.id, 'QA staff message');
        await roleAppearance(staff.page, staffMessage, true, 'rgb(220, 231, 211)');
        const originalId = await bubble(staff.page, 'QA staff message').getAttribute('data-message-id');
        const originalTime = await bubble(staff.page, 'QA staff message').locator('.message-timestamp').first().textContent();
        await patient.page.bringToFront();
        await patient.page.goto('/messages');
        await bubble(patient.page, 'QA staff message').waitFor();
        await roleAppearance(patient.page, staffMessage, false, 'rgb(220, 231, 211)');
        await send(patient.page, 'QA patient reply');
        const patientMessage = await messageRecord(patient.context, null, 'QA patient reply');
        await roleAppearance(patient.page, patientMessage, true, 'rgb(240, 242, 238)');
        await staff.page.bringToFront();
        await staff.page.setViewportSize({ width: 390, height: 810 });
        await bubble(staff.page, 'QA patient reply').waitFor();
        await roleAppearance(staff.page, patientMessage, false, 'rgb(240, 242, 238)');

        await messageAction(staff.page, 'QA staff message', 'Edit Message');
        assert.equal(await dialog(staff.page).getByRole('textbox', { name: 'Message' }).inputValue(), 'QA staff message');
        await dialog(staff.page).getByRole('textbox', { name: 'Message' }).fill('   ');
        assert.equal(await dialog(staff.page).getByRole('button', { name: 'Save Changes' }).isEnabled(), false);
        await dialog(staff.page).getByRole('button', { name: 'Cancel', exact: true }).click();
        await bubble(staff.page, 'QA staff message').waitFor();
        await messageAction(staff.page, 'QA staff message', 'Edit Message');
        await dialog(staff.page).getByRole('textbox', { name: 'Message' }).fill('QA staff revision');
        await dialog(staff.page).getByRole('button', { name: 'Save Changes' }).click();
        await bubble(staff.page, 'QA staff revision').getByText('Edited', { exact: true }).waitFor();
        assert.equal(await bubble(staff.page, 'QA staff revision').getAttribute('data-message-id'), originalId);
        assert.equal(await bubble(staff.page, 'QA staff revision').locator('.message-timestamp').first().textContent(), originalTime);
        await patient.page.bringToFront();
        await bubble(patient.page, 'QA staff revision').getByText('Edited', { exact: true }).waitFor();
        await messageAction(patient.page, 'QA patient reply', 'Edit Message');
        await dialog(patient.page).getByRole('textbox', { name: 'Message' }).fill('QA patient revision');
        await dialog(patient.page).getByRole('button', { name: 'Save Changes' }).click();
        await staff.page.bringToFront();
        await bubble(staff.page, 'QA patient revision').getByText('Edited', { exact: true }).waitFor();

        const incoming = bubble(staff.page, 'QA patient revision');
        await incoming.hover();
        await incoming.getByRole('button', { name: 'Message actions' }).click();
        assert.equal(await incoming.getByRole('button', { name: 'Edit Message' }).count(), 0);
        assert.equal(await incoming.getByRole('group', { name: 'Message actions' }).evaluate(element => {
            const bounds = element.getBoundingClientRect();
            return bounds.left >= 0 && bounds.right <= innerWidth;
        }), true);
        await incoming.getByRole('button', { name: 'Delete for Me' }).click();
        await dialog(staff.page).getByRole('button', { name: 'Cancel', exact: true }).click();
        await messageAction(staff.page, 'QA patient revision', 'Delete for Me');
        await secondConfirmation(staff.page, 'Message', false);
        await bubble(staff.page, 'QA patient revision').waitFor();
        await messageAction(staff.page, 'QA patient revision', 'Delete for Me');
        await secondConfirmation(staff.page, 'Message', true);
        await bubble(staff.page, 'QA patient revision').waitFor({ state: 'detached' });
        await patient.page.bringToFront();
        await bubble(patient.page, 'QA patient revision').waitFor();

        await staff.page.bringToFront();
        await messageAction(staff.page, 'QA staff revision', 'Delete Message');
        await dialog(staff.page).getByRole('radio', { name: 'Delete for Everyone' }).check();
        await secondConfirmation(staff.page, 'Message', true);
        await bubble(staff.page, 'This message was deleted.').waitFor();
        await patient.page.bringToFront();
        await bubble(patient.page, 'This message was deleted.').waitFor();

        await recipient(owner.page, otherName, 'lim');
        await send(owner.page, 'QA unrelated owner message');
        await recipient(owner.page);
        await send(owner.page, 'QA owner message');
        const ownerMessage = await messageRecord(owner.context, patient.id, 'QA owner message');
        await roleAppearance(owner.page, ownerMessage, true, 'rgb(35, 75, 34)');
        await roleAppearance(patient.page, ownerMessage, false, 'rgb(35, 75, 34)');
        await conversationAction(owner.page);
        await secondConfirmation(owner.page, 'Conversation', true);
        await owner.page.getByRole('status').filter({ hasText: 'Conversation deleted successfully.' }).waitFor();
        await owner.page.getByRole('heading', { name: 'Select a patient' }).waitFor();
        await conversation(owner.page).waitFor({ state: 'detached' });
        await conversation(owner.page, otherName).waitFor();

        await staff.page.bringToFront();
        await conversationAction(staff.page);
        await dialog(staff.page).getByRole('button', { name: 'Cancel', exact: true }).click();
        await conversationAction(staff.page);
        await secondConfirmation(staff.page, 'Conversation', false);
        await bubble(staff.page, 'QA owner message').waitFor();
        await conversationAction(staff.page);
        await secondConfirmation(staff.page, 'Conversation', true);
        await conversation(staff.page).waitFor({ state: 'detached' });
        await patient.page.bringToFront();
        await bubble(patient.page, 'QA owner message').waitFor();
        await conversationAction(patient.page);
        await secondConfirmation(patient.page, 'Conversation', true);
        await patient.page.reload();
        await patient.page.getByText('No messages yet.', { exact: true }).waitFor();
        await send(patient.page, 'QA fresh after removal');
        await staff.page.bringToFront();
        await conversation(staff.page).click();
        await bubble(staff.page, 'QA fresh after removal').waitFor();
        assert.equal(await staff.page.locator('[data-message-id]').count(), 1);

        await api(owner.context, '/records/patients/' + patient.id + '?patientAction=archive', 'DELETE');
        await staff.page.getByRole('heading', { name: 'Select a patient' }).waitFor();
        await conversation(staff.page).waitFor({ state: 'detached' });
        await picker(staff.page).click();
        await picker(staff.page).fill('san');
        await staff.page.getByText('No matching patients found.', { exact: true }).waitFor();
        await owner.page.bringToFront();
        await owner.page.getByRole('button', { name: 'Refresh messages' }).click();
        await conversation(owner.page, otherName).waitFor();
        await conversation(owner.page).waitFor({ state: 'detached' });
        await patient.page.bringToFront();
        await patient.page.getByText('This conversation is unavailable.', { exact: true }).waitFor();
        assert.equal(await patient.page.getByRole('button', { name: 'Send', exact: true }).count(), 0);
        assert.deepEqual(await api(other.context, '/messages/sync'), (await api(owner.context,
            '/messages/sync?patient_id=' + other.id)).map(message => ({ ...message, owned: false })));
        assert.deepEqual(errors, []);
        await api(owner.context, '/permissions/staff', 'PUT', prior);
        console.log('PASS: Chrome Owner, Staff, and Patient roles, message bubble colors and alignment, messaging workflows, mobile menu, and automatic archive refresh.');
    } finally {
        await browser.close();
    }
}

verify().catch(error => { console.error(error); process.exitCode = 1; });
