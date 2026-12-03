// Launch only against an isolated clinic API and the frontend preview on loopback.
const { finishManagedPassword } = require('./account-fixture.cjs');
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
    const picker = page => page.getByRole('combobox', { name: 'Search patients' });
    const conversation = (page, name = patientName) => page.locator('.message-thread-select').filter({ hasText: name });

    async function open() {
        const context = await browser.newContext({ baseURL: url.origin });
        const page = await context.newPage();
        page.setDefaultTimeout(15000);
        let authenticated = false;
        let fixtureSendFailure = false;
        function expected(status, resource) {
            const pathname = new URL(resource || '/', url).pathname;
            return (status === 401 && pathname === '/api/me' && !authenticated)
                || (status === 404 && pathname === '/favicon.ico')
                || (fixtureSendFailure && status === 503 && pathname === '/api/records/messages');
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
        return { context, page, signedIn: () => { authenticated = true; }, expectSendFailure: value => { fixtureSendFailure = value; } };
    }

    async function api(context, path, method = 'GET', body) {
        const headers = method === 'GET' ? {} : {
            'X-CSRF-TOKEN': (await (await context.request.get('/api/csrf')).json()).token,
        };
        const response = await context.request.fetch('/api' + path, { method, data: body, headers });
        assert.equal(response.status(), 200, path + ': ' + await response.text());
        return response.json();
    }

    async function login(name, password, managed = false) {
        const session = await open();
        const { page } = session;
        await page.goto('/');
        await page.getByRole('banner').getByRole('button', { name: 'Book an Appointment' }).click();
        await page.getByRole('dialog').getByRole('button', { name: /I.m clinic personnel/ }).click();
        await page.getByLabel('Username', { exact: true }).fill(name);
        await page.getByLabel('Password', { exact: true }).fill(password);
        await page.getByRole('button', { name: 'Sign in', exact: true }).click();
        if (managed) await finishManagedPassword(page, password);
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

    async function uploadPhoto({ context }, role, color, format = 'png') {
        const profile = await context.newPage();
        try {
            await profile.goto(role === 'PATIENT' ? '/patients' : '/profile');
            const mimeType = 'image/' + format;
            const picture = await profile.evaluate(({ color, mimeType }) => {
                const canvas = document.createElement('canvas');
                canvas.width = canvas.height = 48;
                const brush = canvas.getContext('2d');
                brush.fillStyle = color;
                brush.fillRect(0, 0, 48, 48);
                return canvas.toDataURL(mimeType).split(',')[1];
            }, { color, mimeType });
            await profile.getByLabel('Choose profile picture').setInputFiles({
                name: 'fictional-profile.' + format, mimeType, buffer: Buffer.from(picture, 'base64'),
            });
            await profile.getByRole('button', { name: 'Save Picture' }).click();
            await profile.getByText('Profile picture updated.', { exact: true }).waitFor();
            const account = await api(context, '/me');
            await avatar(profile.locator('.sidefoot-profile'), '/api/profile-picture?');
            await avatar(profile.locator('.staff-profile-picture-card'), '/api/profile-picture?');
            return account;
        } finally {
            await profile.close();
        }
    }

    async function avatar(container, path) {
        const photo = container.locator(`.user-avatar img[src^="${path}"]`);
        await photo.waitFor();
        assert.equal(await photo.evaluate(async image => { await image.decode(); return image.naturalWidth > 0; }), true);
        return photo.getAttribute('src');
    }

    async function geometry(page) {
        return page.locator('.conversation > .card, .message-heading, .message-composer').evaluateAll(elements =>
            elements.map(element => {
                const { x, y, width, height } = element.getBoundingClientRect();
                return [x, y, width, height];
            }));
    }

    async function atBottom(page) {
        return page.locator('.thread').evaluate(element =>
            element.scrollHeight - element.scrollTop - element.clientHeight <= 2);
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
        const staff = await login(staffName, testPassword, true);
        const patient = await register(patientName, '09170014610');
        const otherName = 'Fictional QA Lim ' + tag;
        const other = await register(otherName, '09170014611');
        const staffAccount = await uploadPhoto(staff, 'STAFF', '#123456', 'webp');
        const ownerAccount = await uploadPhoto(owner, 'OWNER', '#654321');
        const patientAccount = await uploadPhoto(patient, 'PATIENT', '#345678', 'jpeg');
        const otherAccount = await uploadPhoto(other, 'PATIENT', '#876543');
        const pathFor = account => '/api/profile-pictures/' + account.id + '?';

        const csrf = (await (await patient.context.request.get('/api/csrf')).json()).token;
        const invalidPhoto = await patient.context.request.put('/api/profile-picture', {
            headers: { 'X-CSRF-TOKEN': csrf },
            multipart: { picture: { name: 'fake.png', mimeType: 'image/png', buffer: Buffer.from('<svg></svg>') } },
        });
        assert.equal(invalidPhoto.status(), 400);
        assert.equal((await api(patient.context, '/me')).profile_picture_updated_at, patientAccount.profile_picture_updated_at);

        const denied = await patient.context.request.get(pathFor(otherAccount));
        assert.equal(denied.status(), 404);
        assert.equal((await patient.context.request.get(pathFor(staffAccount))).status(), 404);
        const anonymous = await browser.newContext({ baseURL: url.origin });
        const anonymousImage = await anonymous.request.get(pathFor(patientAccount));
        assert.ok([401, 403].includes(anonymousImage.status()));
        await anonymous.close();

        await staff.page.bringToFront();
        await staff.page.getByRole('heading', { name: 'Select a conversation' }).waitFor();
        assert.equal(await staff.page.getByRole('button', { name: 'Send', exact: true }).isEnabled(), false);
        assert.equal(await staff.page.getByText('Patient Name', { exact: true }).count(), 0);
        const initialLayout = await geometry(staff.page);
        await picker(staff.page).click();
        await picker(staff.page).fill('sAN');
        await avatar(staff.page.getByRole('option').filter({ hasText: patientName }), pathFor(patientAccount));
        await staff.page.getByRole('option').filter({ hasText: patientName }).click();
        await staff.page.getByRole('heading', { name: 'Start a conversation' }).waitFor();
        assert.deepEqual(await geometry(staff.page), initialLayout);
        const firstPatientPhoto = await avatar(staff.page.locator('.message-heading'), pathFor(patientAccount));

        await send(staff.page, 'QA staff message');
        const staffMessage = await messageRecord(staff.context, patient.id, 'QA staff message');
        assert.equal(staffMessage.sender_id, staffAccount.id);
        assert.equal(staffMessage.sender_profile_picture_updated_at, staffAccount.profile_picture_updated_at);
        await roleAppearance(staff.page, staffMessage, true, 'rgb(229, 239, 223)');
        const firstStaffPhoto = await avatar(bubble(staff.page, staffMessage.message), pathFor(staffAccount));
        await avatar(conversation(staff.page), pathFor(patientAccount));
        const originalId = await bubble(staff.page, 'QA staff message').getAttribute('data-message-id');
        const originalTime = await bubble(staff.page, 'QA staff message').locator('.message-timestamp').first().textContent();
        await patient.page.bringToFront();
        await patient.page.goto('/messages');
        await bubble(patient.page, 'QA staff message').waitFor();
        await avatar(patient.page.locator('.message-heading'), '/favicon.png');
        await avatar(bubble(patient.page, staffMessage.message), pathFor(staffAccount));
        await roleAppearance(patient.page, staffMessage, false, 'rgb(255, 255, 255)');
        const allowed = await patient.context.request.get(pathFor(staffAccount));
        assert.equal(allowed.status(), 200);
        assert.equal(allowed.headers()['content-type'], 'image/webp');
        assert.match(allowed.headers()['cache-control'], /no-store/);
        await send(patient.page, 'QA patient reply');
        const patientMessage = await messageRecord(patient.context, null, 'QA patient reply');
        await roleAppearance(patient.page, patientMessage, true, 'rgb(229, 239, 223)');

        await uploadPhoto(patient, 'PATIENT', '#111111');
        await staff.page.bringToFront();
        await staff.page.waitForFunction(url => document.querySelector('.message-heading .user-avatar img')?.getAttribute('src') !== url, firstPatientPhoto);
        const currentPatientPhoto = await avatar(conversation(staff.page), pathFor(patientAccount));
        assert.notEqual(currentPatientPhoto, firstPatientPhoto);
        assert.equal(await avatar(staff.page.locator('.message-heading'), pathFor(patientAccount)), currentPatientPhoto);
        assert.equal(await avatar(bubble(staff.page, patientMessage.message), pathFor(patientAccount)), currentPatientPhoto);
        await uploadPhoto(staff, 'STAFF', '#222222');
        await patient.page.bringToFront();
        await patient.page.waitForFunction(({ id, old }) =>
            document.querySelector(`[data-message-id="${id}"] .user-avatar img`)?.getAttribute('src') !== old,
        { id: staffMessage.id, old: firstStaffPhoto });
        assert.notEqual(await avatar(bubble(patient.page, staffMessage.message), pathFor(staffAccount)), firstStaffPhoto);

        const ownThread = await api(patient.context, '/messages/workspace');
        assert.deepEqual((await api(patient.context, '/messages/workspace?patient_id=' + other.id)).messages, ownThread.messages);
        await owner.page.goto('/users');
        await avatar(owner.page.locator('tr').filter({ hasText: 'Fictional Messaging Staff' }), pathFor(staffAccount));
        await owner.page.goto('/patients');
        const record = owner.page.locator('tr').filter({ hasText: patientName });
        await avatar(record, pathFor(patientAccount));
        await record.getByRole('link', { name: 'Profile', exact: true }).click();
        await avatar(owner.page.locator('h1'), pathFor(patientAccount));
        await owner.page.goto('/messages');

        for (let i = 0; i < 12; i++) {
            await api(owner.context, '/records/messages', 'POST', { patient_id: other.id, message: `QA layout test ${i} — ${'x'.repeat(320)}` });
        }
        await recipient(staff.page, otherName, 'lim');
        await bubble(staff.page, 'QA layout test 11').waitFor();
        assert.deepEqual(await geometry(staff.page), initialLayout);
        assert.ok(await atBottom(staff.page));
        assert.ok(await staff.page.locator('.thread').evaluate(element => element.scrollWidth === element.clientWidth));
        await staff.page.locator('.thread').evaluate(element => { element.scrollTop = 0; });
        const draft = staff.page.getByRole('textbox', { name: 'Message', exact: true });
        await draft.fill('QA draft preserved');
        await api(owner.context, '/records/messages', 'POST', { patient_id: other.id, message: 'QA automatic refresh while reading' });
        await bubble(staff.page, 'QA automatic refresh while reading').waitFor();
        assert.equal(await staff.page.locator('.thread').evaluate(element => element.scrollTop), 0);
        assert.equal(await draft.inputValue(), 'QA draft preserved');
        await staff.page.getByRole('button', { name: 'Refresh messages' }).click();
        await staff.page.getByRole('button', { name: 'Refresh messages' }).waitFor();
        assert.deepEqual(await geometry(staff.page), initialLayout);
        assert.equal(await draft.inputValue(), 'QA draft preserved');
        const messageRoute = '**/api/records/messages';
        let unblockRequest;
        const pausedRequest = new Promise(resolve => { unblockRequest = resolve; });
        let submissions = 0;
        staff.expectSendFailure(true);
        await staff.page.route(messageRoute, async route => {
            submissions++;
            await pausedRequest;
            await route.fulfill({ status: 503, json: { message: 'Fictional test backend unavailable.' } });
        });
        try {
            await draft.press('Enter');
            await staff.page.getByRole('button', { name: 'Sending…', exact: true }).waitFor();
            assert.equal(await staff.page.getByRole('button', { name: 'Sending…', exact: true }).isEnabled(), false);
            await draft.press('Enter');
        } finally {
            unblockRequest();
        }
        await staff.page.getByRole('alert').filter({ hasText: 'Fictional test backend unavailable.' }).waitFor();
        assert.equal(submissions, 1);
        assert.equal(await draft.inputValue(), 'QA draft preserved');
        assert.deepEqual(await geometry(staff.page), initialLayout);
        await staff.page.unroute(messageRoute);
        staff.expectSendFailure(false);
        await staff.page.getByRole('button', { name: 'Send', exact: true }).click();
        await bubble(staff.page, 'QA draft preserved').waitFor();
        assert.ok(await atBottom(staff.page));
        await api(owner.context, '/records/messages', 'POST', { patient_id: other.id, message: 'QA automatic refresh at bottom' });
        await bubble(staff.page, 'QA automatic refresh at bottom').waitFor();
        assert.ok(await atBottom(staff.page));
        await recipient(staff.page);
        await staff.page.bringToFront();
        await staff.page.setViewportSize({ width: 390, height: 810 });
        await bubble(staff.page, 'QA patient reply').waitFor();
        await roleAppearance(staff.page, patientMessage, false, 'rgb(255, 255, 255)');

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
        await roleAppearance(owner.page, ownerMessage, true, 'rgb(229, 239, 223)');
        await roleAppearance(patient.page, ownerMessage, false, 'rgb(255, 255, 255)');
        await avatar(bubble(patient.page, ownerMessage.message), pathFor(ownerAccount));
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
        await patient.page.getByRole('heading', { name: 'Start a conversation' }).waitFor();
        await avatar(patient.page.locator('.sidefoot-profile'), '/api/profile-picture?');
        await send(patient.page, 'QA fresh after removal');
        await staff.page.bringToFront();
        await conversation(staff.page).click();
        await bubble(staff.page, 'QA fresh after removal').waitFor();
        assert.equal(await staff.page.locator('[data-message-id]').count(), 1);

        const fresh = bubble(staff.page, 'QA fresh after removal');
        await staff.page.route('**/api/profile-pictures/' + patientAccount.id + '?*', route =>
            route.fulfill({ status: 200, contentType: 'image/png', body: 'broken image' }));
        await staff.page.reload();
        await conversation(staff.page).click();
        await fresh.locator('.user-avatar').getByText('FQ', { exact: true }).waitFor();
        await fresh.locator('.user-avatar img').waitFor({ state: 'detached' });
        await staff.page.unroute('**/api/profile-pictures/' + patientAccount.id + '?*');
        await api(patient.context, '/profile-picture', 'DELETE');
        await staff.page.getByRole('button', { name: 'Refresh messages' }).click();
        assert.equal((await api(patient.context, '/me')).profile_picture_updated_at, null);
        assert.equal((await staff.context.request.get(pathFor(patientAccount))).status(), 404);

        await api(owner.context, '/records/patients/' + patient.id + '?patientAction=archive', 'DELETE');
        await staff.page.getByRole('heading', { name: 'Select a patient' }).waitFor();
        await conversation(staff.page).waitFor({ state: 'detached' });
        await picker(staff.page).click();
        await picker(staff.page).fill(patientName);
        await staff.page.getByText('No matching patients found.', { exact: true }).waitFor();
        await owner.page.bringToFront();
        await owner.page.getByRole('button', { name: 'Refresh messages' }).click();
        await conversation(owner.page, otherName).waitFor();
        await conversation(owner.page).waitFor({ state: 'detached' });
        await patient.page.bringToFront();
        await patient.page.getByText('This conversation is unavailable.', { exact: true }).waitFor();
        assert.equal(await patient.page.getByRole('button', { name: 'Send', exact: true }).isEnabled(), false);
        assert.deepEqual(await api(other.context, '/messages/sync'), (await api(owner.context,
            '/messages/sync?patient_id=' + other.id)).map(message => ({ ...message, owned: false })));
        assert.deepEqual(errors, []);
        await api(owner.context, '/permissions/staff', 'PUT', prior);
        console.log('PASS: Chrome Owner, Staff, and Patient roles, PNG/WebP/JPEG photos and invalid upload rejection, photo sync/fallback, avatar privacy, fixed desktop/mobile chat, scrolling, failed-send retry, message actions, and archive refresh.');
    } finally {
        await browser.close();
    }
}

verify().catch(error => { console.error(error); process.exitCode = 1; });
