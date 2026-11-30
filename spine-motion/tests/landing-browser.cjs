const assert = require('node:assert/strict');
const path = require('node:path');
const { randomUUID } = require('node:crypto');

async function verify() {
    const url = new URL(process.env.CLINIC_TEST_FRONTEND_URL);
    assert.equal(url.hostname, '127.0.0.1');
    assert.ok(url.port && !['5173', '8080'].includes(url.port));
    const { chromium } = require(process.env.CLINIC_TEST_PLAYWRIGHT);
    const browser = await chromium.launch({ executablePath: process.env.CLINIC_TEST_CHROME, headless: true });
    const errors = [];
    const tag = randomUUID().slice(0, 8);
    const staffName = 'qa-landing-staff-' + tag;
    const patientName = 'Fictional Landing Patient ' + tag;
    const phone = '0917' + String(parseInt(tag.slice(0, 6), 16)).slice(-7).padStart(7, '0');
    const password = 'Fictional landing QA password!';
    const ownerPassword = process.env.CLINIC_TEST_OWNER_PASSWORD;
    const artifacts = process.env.CLINIC_TEST_LANDING_ARTIFACTS;
    const patientOption = 'I’m a patient';
    const clinicOption = 'I’m clinic personnel';

    async function session() {
        const context = await browser.newContext({ baseURL: url.origin, viewport: { width: 1440, height: 900 } });
        const page = await context.newPage();
        const expectedErrors = new Set();
        page.setDefaultTimeout(15000);
        page.on('pageerror', error => errors.push(error.message));
        page.on('console', message => {
            if (message.type() !== 'error') return;
            const source = new URL(message.location().url || '/', url).pathname;
            if ((source === '/api/me' && message.text().includes('401')) || (source === '/favicon.ico' && message.text().includes('404'))) return;
            const status = message.text().match(/(?:status of|status code) (\d+)/)?.[1];
            if (expectedErrors.delete(status + ' ' + source)) return;
            errors.push(message.text() + ' ' + source);
        });
        return { context, page, expectedErrors };
    }

    async function api(session, endpoint, body, method = body ? 'POST' : 'GET') {
        const headers = method !== 'GET' ? { 'X-CSRF-TOKEN': (await (await session.context.request.get('/api/csrf')).json()).token } : {};
        const response = await session.context.request.fetch('/api' + endpoint, { method, headers, data: body });
        assert.equal(response.status(), 200, endpoint + ': ' + await response.text());
        return response.json();
    }

    const bookButton = page => page.getByRole('banner').getByRole('button', { name: 'Book an Appointment', exact: true });
    const roleDialog = page => page.getByRole('dialog', { name: 'Which one are you?' });
    const heading = page => page.getByRole('heading', { level: 1, name: 'Move Better, Live Better.' });

    async function signIn(page, role, username, secret) {
        await page.goto('/');
        await bookButton(page).click();
        await roleDialog(page).getByRole('button', { name: role, exact: true }).click();
        const signInDialog = page.getByRole('dialog', { name: 'Welcome back' });
        const field = signInDialog.getByLabel('Username', { exact: true });
        assert.equal(await field.evaluate(input => document.activeElement === input), true);
        await field.fill(username);
        await signInDialog.getByLabel('Password', { exact: true }).fill(secret);
        await signInDialog.getByRole('button', { name: 'Sign in', exact: true }).click();
    }

    async function registration(page, role, name) {
        await roleDialog(page).getByRole('button', { name: role, exact: true }).click();
        await page.getByRole('dialog', { name: 'Welcome back' }).getByRole('button', { name: 'Create an account' }).click();
        return page.getByRole('dialog', { name });
    }

    async function rejectedSubmission(session, dialog, endpoint, status, message) {
        const urlPath = '/api' + endpoint;
        const expectedError = status + ' ' + urlPath;
        session.expectedErrors.add(expectedError);
        const response = session.page.waitForResponse(reply => new URL(reply.url()).pathname === urlPath && reply.request().method() === 'POST');
        await dialog.getByRole('button', { name: endpoint === '/login' ? 'Sign in' : 'Create account', exact: true }).click();
        assert.equal((await response).status(), status);
        assert.match(await dialog.getByRole('alert').innerText(), message);
        session.expectedErrors.delete(expectedError);
    }

    try {
        const owner = await session();
        const publicRequests = [];
        owner.page.on('request', request => publicRequests.push(new URL(request.url()).pathname));
        await owner.page.goto('/');
        await heading(owner.page).waitFor();
        assert.equal(await roleDialog(owner.page).count(), 0);
        await owner.page.getByRole('heading', { name: 'Physical Therapy', exact: true }).waitFor();
        await owner.page.getByRole('heading', { name: 'Scoliosis Therapy', exact: true }).waitFor();
        assert.equal(await owner.page.locator('.landing-benefit-list > li').count(), 3);
        assert.ok(!publicRequests.includes('/api/records/services'));
        const servicesRequest = await owner.context.request.get('/api/records/services');
        assert.equal(servicesRequest.status(), 401);

        const portrait = owner.page.getByRole('img', { name: 'Sharmaine Aura M. Lago, PTRP — Physical Therapist' });
        const pixels = await portrait.evaluate(async image => {
            await image.decode();
            const canvas = document.createElement('canvas');
            canvas.width = image.naturalWidth;
            canvas.height = image.naturalHeight;
            const context = canvas.getContext('2d');
            context.drawImage(image, 0, 0);
            const alpha = (x, y) => context.getImageData(x, y, 1, 1).data[3];
            return { width: canvas.width, height: canvas.height, corner: alpha(0, 0), gap: alpha(146, 600), face: alpha(415, 200) };
        });
        assert.deepEqual(pixels, { width: 837, height: 967, corner: 0, gap: 0, face: 255 });

        const firstHeight = await owner.page.locator('.landing-hero').evaluate(hero => hero.getBoundingClientRect().height);
        const overlap = await owner.page.locator('.landing-care').evaluate(panel => {
            const hero = panel.previousElementSibling.getBoundingClientRect();
            const bounds = panel.getBoundingClientRect();
            return hero.bottom > bounds.top && bounds.top < innerHeight && bounds.bottom > innerHeight;
        });
        assert.equal(overlap, true);

        const heroBook = owner.page.locator('.landing-actions').getByRole('button', { name: 'Book an Appointment' });
        await heroBook.press('Enter');
        const dialog = roleDialog(owner.page);
        await dialog.waitFor();
        assert.equal(await dialog.locator('.role-options .role-art').count(), 2);
        const patientChoice = dialog.getByRole('button', { name: patientOption, exact: true });
        const clinicChoice = dialog.getByRole('button', { name: clinicOption, exact: true });
        assert.equal(await patientChoice.evaluate(button => document.activeElement === button), true);
        await owner.page.keyboard.press('Tab');
        assert.equal(await clinicChoice.evaluate(button => document.activeElement === button), true);
        if (artifacts) await owner.page.screenshot({ path: path.join(artifacts, 'landing-dialog.png') });
        await owner.page.keyboard.press('Escape');
        await dialog.waitFor({ state: 'hidden' });
        assert.equal(await heroBook.evaluate(button => document.activeElement === button), true);
        await bookButton(owner.page).click();
        await dialog.getByRole('button', { name: 'Close authentication' }).click();
        assert.equal(await bookButton(owner.page).evaluate(button => document.activeElement === button), true);
        await bookButton(owner.page).click();
        await owner.page.mouse.click(8, 8);
        await dialog.waitFor({ state: 'hidden' });
        assert.equal(await bookButton(owner.page).evaluate(button => document.activeElement === button), true);

        await owner.page.getByRole('link', { name: 'Explore Our Services' }).click();
        assert.equal(new URL(owner.page.url()).hash, '#services');
        assert.ok(await owner.page.locator('#services').evaluate(section => section.getBoundingClientRect().top < innerHeight));
        assert.equal(await owner.page.locator('.landing-hero').evaluate(hero => hero.getBoundingClientRect().height), firstHeight);
        await owner.page.getByRole('navigation', { name: 'Main navigation' }).getByRole('link', { name: 'Why Choose Us' }).click();
        assert.equal(new URL(owner.page.url()).hash, '#why-choose-us');
        await owner.page.getByRole('navigation', { name: 'Main navigation' }).getByRole('link', { name: 'Home' }).click();
        assert.equal(new URL(owner.page.url()).hash, '#home');

        for (const size of [{ width: 1440, height: 900 }, { width: 900, height: 840 }, { width: 390, height: 844 }, { width: 320, height: 620 }]) {
            await owner.page.setViewportSize(size);
            await owner.page.evaluate(() => window.scrollTo(0, 0));
            const layout = await owner.page.evaluate(() => ({ width: innerWidth, scroll: document.documentElement.scrollWidth,
                overflow: [...document.querySelectorAll('.clinic-landing *')].filter(node => node.getBoundingClientRect().right > innerWidth)
                    .map(node => `${node.tagName}.${node.className}`).slice(0, 8) }));
            assert.ok(layout.scroll <= layout.width, JSON.stringify(layout));
            if (artifacts && size.width !== 320) await owner.page.screenshot({ path: path.join(artifacts, 'landing-' + size.width + '.png'), fullPage: true });
            await bookButton(owner.page).click();
            const bounds = await dialog.boundingBox();
            assert.ok(bounds.x >= 0 && bounds.y >= 0 && bounds.x + bounds.width <= size.width && bounds.y + bounds.height <= size.height);
            const grid = await dialog.locator('.role-options').evaluate(options => getComputedStyle(options).gridTemplateColumns.split(' ').length);
            assert.equal(grid, size.width > 600 ? 2 : 1);
            await dialog.getByRole('button', { name: 'Close authentication' }).click();
        }

        await signIn(owner.page, clinicOption, 'owner', ownerPassword);
        await owner.page.getByRole('heading', { name: 'Clinic Dashboard' }).waitFor();
        assert.equal((await api(owner, '/me')).role, 'OWNER');

        const staff = await session();
        await staff.page.goto('/');
        await bookButton(staff.page).click();
        const staffForm = await registration(staff.page, clinicOption, 'Create staff account');
        await staffForm.getByLabel('Full name', { exact: true }).fill('Fictional QA Staff');
        await staffForm.getByLabel('Username', { exact: true }).fill(staffName);
        await staffForm.getByLabel('Password', { exact: true }).fill(password);
        await staffForm.getByLabel('Confirm password', { exact: true }).fill(password);
        await staffForm.getByLabel('Owner username', { exact: true }).fill('owner');
        await staffForm.getByLabel('Owner password', { exact: true }).fill('Invalid test password');
        await rejectedSubmission(staff, staffForm, '/register', 401, /Invalid clinic owner credentials/i);
        assert.ok(!(await api(owner, '/records/users')).some(user => user.username === staffName));
        if (artifacts) await staff.page.screenshot({ path: path.join(artifacts, 'staff-registration.png') });
        await staffForm.getByLabel('Owner password', { exact: true }).fill(ownerPassword);
        await staffForm.getByRole('button', { name: 'Create account', exact: true }).click();
        await staff.page.getByRole('heading', { name: 'Clinic Dashboard' }).waitFor();
        assert.equal((await api(staff, '/me')).role, 'STAFF');
        const staffRecord = (await api(owner, '/records/users')).find(user => user.username === staffName);
        assert.equal(staffRecord.role, 'STAFF');
        assert.equal(staffRecord.patient_id, null);
        assert.equal('password_hash' in staffRecord, false);

        const patient = await session();
        await patient.page.setViewportSize({ width: 390, height: 620 });
        await patient.page.goto('/');
        const background = await patient.page.locator('#home').elementHandle();
        const patientHeroBook = patient.page.locator('.landing-actions').getByRole('button', { name: 'Book an Appointment' });
        await patientHeroBook.click();
        const openedScroll = await patient.page.evaluate(() => window.scrollY);
        await roleDialog(patient.page).getByRole('button', { name: clinicOption, exact: true }).click();
        const signInDialog = patient.page.getByRole('dialog', { name: 'Welcome back' });
        await signInDialog.getByRole('button', { name: /Change account type/ }).click();
        await roleDialog(patient.page).getByRole('button', { name: patientOption, exact: true }).click();
        await signInDialog.getByLabel('Username', { exact: true }).fill('unknown-' + tag);
        const secretField = signInDialog.getByLabel('Password', { exact: true });
        await secretField.fill('Invalid test password');
        await signInDialog.getByLabel('Show password').check();
        assert.equal(await secretField.getAttribute('type'), 'text');
        await signInDialog.getByLabel('Show password').uncheck();
        assert.equal(await secretField.getAttribute('type'), 'password');
        await rejectedSubmission(patient, signInDialog, '/login', 401, /Invalid username or password/i);
        await signInDialog.getByRole('button', { name: 'Create an account' }).click();
        const patientForm = patient.page.getByRole('dialog', { name: 'Create patient account' });
        await patientForm.getByRole('button', { name: /Back to sign in/ }).click();
        await signInDialog.getByRole('button', { name: 'Create an account' }).click();
        assert.equal(await background.evaluate(element => element.isConnected), true);
        assert.equal(await patient.page.locator('.entry-backdrop').count(), 0);
        assert.equal(await patient.page.evaluate(() => window.scrollY), openedScroll);
        assert.equal(await patientForm.locator('.landing-auth-content').evaluate(panel => panel.scrollHeight > panel.clientHeight), true);
        await patientForm.getByLabel('Full name', { exact: true }).fill(patientName);
        await patientForm.getByLabel('Date of birth', { exact: true }).fill('1998-01-12');
        await patientForm.getByLabel('Mobile number', { exact: true }).fill(phone);
        await patientForm.getByLabel('Condition / reason for visit', { exact: true }).fill('Fictional fixture');
        await patientForm.getByLabel('Username', { exact: true }).fill(patientName);
        await patientForm.getByLabel('Password', { exact: true }).fill(password);
        const confirmation = patientForm.getByLabel(/^Confirm password/);
        await confirmation.fill('Fictional wrong confirmation!');
        await patientForm.getByText('Passwords do not match.').waitFor();
        await confirmation.fill(password);
        const consent = patientForm.getByLabel(/I agree to the collection/);
        assert.equal(await consent.evaluate(input => input.validity.valueMissing), true);
        await consent.check();
        if (artifacts) await patient.page.screenshot({ path: path.join(artifacts, 'patient-registration-mobile.png') });
        await patientForm.getByRole('button', { name: 'Create account', exact: true }).click();
        await patient.page.getByRole('heading', { name: 'Welcome, ' + patientName, exact: true }).waitFor();
        const account = await api(patient, '/me');
        assert.equal(account.role, 'PATIENT');
        for (const clinic of [owner, staff, patient]) {
            const record = (await api(clinic, '/records/patients')).find(row => row.id === account.patient_id);
            assert.equal(record.name, patientName);
            assert.equal(record.consent, true);
        }
        await patient.page.reload();
        await patient.page.getByRole('heading', { name: 'Welcome, ' + patientName, exact: true }).waitFor();
        const returning = await session();
        await signIn(returning.page, patientOption, patientName, password);
        await returning.page.getByRole('heading', { name: 'Welcome, ' + patientName, exact: true }).waitFor();
        assert.equal((await api(returning, '/me')).patient_id, account.patient_id);

        const recordPath = '/records/patients/' + account.patient_id;
        await api(staff, recordPath, { address: 'Fictional address after staff edit' }, 'PUT');
        assert.equal((await api(patient, '/records/patients')).find(row => row.id === account.patient_id).address, 'Fictional address after staff edit');

        const provisioned = await api(owner, '/records/patients', {
            name: 'Fictional Activation ' + tag, birth_date: '1999-06-15', mobile: phone,
            condition_name: 'Fictional activation fixture', consent: true, consent_date: '2026-01-10',
        });
        const activation = await session();
        await signIn(activation.page, patientOption, provisioned.credentials.username, provisioned.credentials.temporaryPassword);
        const activationDialog = activation.page.getByRole('dialog', { name: 'Create Your Password' });
        await activationDialog.waitFor();
        assert.equal(await activation.page.locator('#home').isVisible(), true);
        await activation.page.reload();
        await activationDialog.getByRole('button', { name: 'Close authentication' }).click();
        await activationDialog.waitFor({ state: 'hidden' });
        assert.deepEqual(await api(activation, '/activation'), { activationRequired: false });

        assert.deepEqual(errors, []);
        console.log('PASS: responsive original overlays, persistent landing, keyboard focus and dismissal, Owner/Staff/Patient sign-in, Staff registration authorization, and shared Patient registration records.');
    } finally { await browser.close(); }
}

verify().catch(error => { console.error(error); process.exitCode = 1; });
