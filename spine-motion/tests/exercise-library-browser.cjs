// Run against the production frontend and an isolated clinic database on loopback.
const { finishManagedPassword } = require('./account-fixture.cjs');
const assert = require('node:assert/strict');
const { randomBytes } = require('node:crypto');

async function verify() {
    const url = new URL(process.env.CLINIC_TEST_FRONTEND_URL);
    assert.equal(url.hostname, '127.0.0.1');
    assert.ok(url.port && !['5173', '8080'].includes(url.port));
    const { chromium } = require(process.env.CLINIC_TEST_PLAYWRIGHT);
    const browser = await chromium.launch({ executablePath: process.env.CLINIC_TEST_CHROME, headless: true });
    const tag = randomBytes(4).toString('hex');
    const runtimeErrors = [];
    const expectedResponses = new Set();
    const initialVideo = 'https://www.youtube.com/shorts/FictionalTest';
    const prescribedVideo = 'https://vimeo.com/123456789';
    const libraryName = 'QA Calf Mobility ' + tag;
    const sharedName = 'QA Bird Dog ' + tag;
    const programName = 'QA Clinic Progress ' + tag;
    const modal = page => page.getByRole('dialog');
    const field = (page, id) => modal(page).locator('#' + id);
    const picker = (page, label) => modal(page).getByRole('combobox', { name: label, exact: true });
    const options = (page, label) => modal(page).getByRole('listbox', { name: label }).getByRole('option');
    const row = (page, text) => page.getByRole('row').filter({ has: page.getByRole('cell', { name: text, exact: true }) });

    async function context() {
        const session = await browser.newContext({ baseURL: url.href });
        const page = await session.newPage();
        page.setDefaultTimeout(12000);
        let signedIn = false;
        function expectedHttpError(status, requestUrl) {
            const path = requestUrl ? new URL(requestUrl, url).pathname : '';
            if ((status === 401 && path === '/api/me' && !signedIn)
                || (status === 404 && path === '/favicon.ico')) {
                expectedResponses.add(status + ' ' + path);
                return true;
            }
            return false;
        }
        page.on('pageerror', error => runtimeErrors.push(error.message));
        page.on('response', response => {
            const status = response.status();
            if (status >= 400 && !expectedHttpError(status, response.url())) {
                runtimeErrors.push(status + ' ' + new URL(response.url()).pathname);
            }
        });
        page.on('console', message => {
            if (message.type() !== 'error') return;
            const status = Number(message.text().match(/^Failed to load resource: .*status of (\d+)/)?.[1]);
            if (!expectedHttpError(status, message.location().url)) {
                runtimeErrors.push(message.text() + ' ' + message.location().url);
            }
        });
        return { session, page, markSignedIn: () => { signedIn = true; } };
    }

    async function api(session, path, method = 'GET', data, expected = 200) {
        const headers = {};
        if (method !== 'GET') headers['X-CSRF-TOKEN'] = (await (await session.request.get('/api/csrf')).json()).token;
        const response = await session.request.fetch('/api' + path, { method, data, headers });
        const result = await response.json();
        assert.equal(response.status(), expected, path + ' ' + (result.message || ''));
        return result;
    }

    async function login(username, password, managed = false) {
        const { session, page, markSignedIn } = await context();
        await page.goto('/');
        await page.getByRole('banner').getByRole('button', { name: 'Book an Appointment' }).click();
        await page.getByRole('dialog').getByRole('button', { name: /I.m clinic personnel/ }).click();
        await page.getByLabel('Username', { exact: true }).fill(username);
        await page.getByLabel('Password', { exact: true }).fill(password);
        await page.getByRole('button', { name: 'Sign in', exact: true }).click();
        if (managed) await finishManagedPassword(page, password);
        await page.getByRole('heading', { name: 'Clinic Dashboard' }).waitFor();
        markSignedIn();
        return { session, page };
    }

    async function patient(name, mobile) {
        const { session, page, markSignedIn } = await context();
        const password = 'Fictional patient exercise password!';
        const registered = await api(session, '/register', 'POST', { portal: 'patient', username: name, name,
            password, confirmPassword: password, birth_date: '1999-02-02', mobile, condition_name: 'Fixture', consent: true });
        markSignedIn();
        return { session, page, name, id: registered.patient_id };
    }

    async function select(page, label, query, name) {
        const input = picker(page, label);
        await input.click();
        await input.fill(query);
        await options(page, label).filter({ hasText: name }).click();
    }

    async function choosePatient(page, fixture, label = 'Patient') {
        await select(page, label, fixture.name, fixture.name);
    }

    async function save(page) {
        await modal(page).getByRole('button', { name: 'Save record', exact: true }).click();
        try {
            await modal(page).waitFor({ state: 'detached', timeout: 8000 });
        } catch (error) {
            throw new Error(await modal(page).evaluate(form => JSON.stringify({
                errors: [...form.querySelectorAll('.error')].map(item => item.textContent),
                invalid: [...form.querySelectorAll(':invalid')].map(item => item.id).filter(Boolean),
            })), { cause: error });
        }
    }

    async function assignment(page) {
        await page.getByRole('button', { name: /Assign exercise/i }).click();
    }

    try {
        const owner = await login('owner', process.env.CLINIC_TEST_OWNER_PASSWORD);
        const { page } = owner;
        await page.goto('/exercises');
        await page.getByRole('button', { name: /Add record/i }).click();
        for (const [id, value] of Object.entries({
            name: libraryName, category: 'Ankle', description: 'Reusable QA description', purpose: 'QA library purpose',
            instructions: 'Reusable QA demonstration', suggested_sets: '2', suggested_repetitions: '10 per leg',
            suggested_duration: '20 seconds per side', suggested_frequency: 'Once daily', video_url: initialVideo,
        })) await field(page, id).fill(value);
        assert.equal(await modal(page).getByRole('link', { name: 'Preview Video' }).getAttribute('href'), initialVideo);
        await save(page);
        const libraryRow = row(page, libraryName);
        await libraryRow.getByRole('button', { name: 'View', exact: true }).click();
        await modal(page).getByText('Reusable QA description', { exact: true }).waitFor();
        assert.equal(await modal(page).getByRole('link', { name: 'Watch Video' }).getAttribute('href'), initialVideo);
        await modal(page).getByRole('button', { name: 'Close', exact: true }).click();

        const first = await patient('QA Exercise First ' + tag, '09170114001');
        const second = await patient('QA Exercise Second ' + tag, '09170114002');
        const original = await api(owner.session, '/permissions/staff');
        await api(owner.session, '/permissions/staff', 'PUT', {
            ...original, programs: 'edit', exercises: 'edit', notes: 'edit', patients: 'edit', appointments: 'view',
        });
        const staffPassword = 'Fictional staff exercise password!';
        await api(owner.session, '/records/users', 'POST', {
            username: 'qa-exercise-' + tag, name: 'Fictional QA Staff', role: 'STAFF', active: true,
            clinical_notes_access: true, password: staffPassword,
        });
        const staff = await login('qa-exercise-' + tag, staffPassword, true);
        const staffPage = staff.page;
        await staffPage.goto('/programs');
        await assignment(staffPage);
        await picker(staffPage, 'Program Name').click();
        const defaultPrograms = options(staffPage, 'Program Name');
        await defaultPrograms.last().waitFor();
        assert.equal(await defaultPrograms.last().textContent(), 'Others...');
        await picker(staffPage, 'Program Name').fill('ZZZ');
        await modal(staffPage).getByText(/No matching program names found/).waitFor();
        assert.deepEqual(await defaultPrograms.allTextContents(), ['Others...']);
        await select(staffPage, 'Program Name', 'lower', 'Lower Back Rehabilitation Program');
        await choosePatient(staffPage, first);
        await select(staffPage, 'Exercise', '  qa     CALF ', libraryName);
        for (const [id, expected] of Object.entries({
            sets: '2', repetitions: '10 per leg', duration: '20 seconds per side', frequency: 'Once daily', video_url: initialVideo,
        })) assert.equal(await field(staffPage, id).inputValue(), expected);
        await field(staffPage, 'sets').fill('4');
        staffPage.once('dialog', prompt => prompt.dismiss());
        await select(staffPage, 'Exercise', 'ankle', 'Ankle Pumps');
        assert.equal(await picker(staffPage, 'Exercise').inputValue(), libraryName);
        assert.equal(await field(staffPage, 'sets').inputValue(), '4');
        await field(staffPage, 'video_url').fill(prescribedVideo);
        await field(staffPage, 'instructions').fill('Private QA patient instruction');
        await field(staffPage, 'assigned_date').fill('2026-11-29');
        await save(staffPage);

        await page.goto('/exercises');
        await libraryRow.getByRole('button', { name: 'Edit', exact: true }).click();
        await field(page, 'suggested_sets').fill('7');
        await field(page, 'suggested_duration').fill('35 seconds');
        await field(page, 'video_url').fill('');
        await save(page);
        await libraryRow.getByText('Not provided', { exact: true }).waitFor();

        const firstAssignments = await api(first.session, '/records/programs');
        assert.equal(firstAssignments.length, 1);
        await row(staffPage, '#' + firstAssignments[0].id).getByRole('button', { name: 'Edit', exact: true }).click();
        assert.equal(await field(staffPage, 'sets').inputValue(), '4');
        assert.equal(await field(staffPage, 'duration').inputValue(), '20 seconds per side');
        assert.equal(await field(staffPage, 'video_url').inputValue(), prescribedVideo);
        assert.equal(await field(staffPage, 'assigned_date').inputValue(), '2026-11-29');
        await modal(staffPage).getByRole('button', { name: 'Cancel', exact: true }).click();

        await assignment(staffPage);
        await choosePatient(staffPage, second);
        await select(staffPage, 'Program Name', 'missing', 'Others...');
        await field(staffPage, 'custom-program-name').fill(programName);
        await select(staffPage, 'Exercise', 'bird', 'Others...');
        await field(staffPage, 'custom-exercise-name').fill(sharedName);
        await field(staffPage, 'custom-exercise-category').fill('Back');
        await field(staffPage, 'custom-exercise-instructions').fill('Reusable QA instructions');
        await field(staffPage, 'sets').fill('3');
        await field(staffPage, 'repetitions').fill('10 seconds per side');
        await field(staffPage, 'duration').fill('15 minutes');
        await field(staffPage, 'frequency').fill('Weekly');
        await field(staffPage, 'video_url').fill(initialVideo);
        await field(staffPage, 'instructions').fill('Second patient private instruction');
        await save(staffPage);

        await page.goto('/exercises');
        await row(page, sharedName).getByText('10 seconds per side', { exact: true }).waitFor();
        await page.goto('/programs');
        await assignment(page);
        await select(page, 'Exercise', 'qa calf', libraryName);
        assert.equal(await field(page, 'sets').inputValue(), '7');
        assert.equal(await field(page, 'duration').inputValue(), '35 seconds');
        assert.equal(await field(page, 'video_url').inputValue(), '');
        await select(page, 'Exercise', 'qa bird', sharedName);
        await select(page, 'Program Name', 'qa clinic', programName);
        assert.equal(await field(page, 'repetitions').inputValue(), '10 seconds per side');
        assert.equal(await field(page, 'duration').inputValue(), '15 minutes');
        assert.equal(await field(page, 'video_url').inputValue(), initialVideo);
        assert.equal(await field(page, 'instructions').inputValue(), '');
        await select(page, 'Exercise', 'unused', 'Others...');
        await field(page, 'custom-exercise-name').fill('QA unsaved exercise ' + tag);
        await modal(page).getByRole('button', { name: 'Cancel', exact: true }).click();
        assert.ok(!(await api(owner.session, '/records/exercises')).some(exercise => exercise.name.includes('unsaved exercise')));

        await first.page.goto('/programs');
        await row(first.page, '#' + firstAssignments[0].id).getByRole('button', { name: 'View', exact: true }).click();
        for (const text of ['Nov 29, 2026', 'Reusable QA description', 'QA library purpose',
            'Private QA patient instruction', '20 seconds per side']) await modal(first.page).getByText(text, { exact: true }).waitFor();
        const watch = modal(first.page).getByRole('link', { name: 'Watch Exercise Video' });
        assert.equal(await watch.getAttribute('href'), prescribedVideo);
        assert.equal(await watch.getAttribute('target'), '_blank');
        assert.match(await watch.getAttribute('rel'), /noopener/);
        await first.session.route(prescribedVideo, route => route.fulfill({ status: 200, body: 'QA video destination' }));
        const [newTab] = await Promise.all([first.page.waitForEvent('popup'), watch.click()]);
        await newTab.waitForLoadState();
        assert.equal(newTab.url(), prescribedVideo);
        await newTab.close();
        await second.page.goto('/programs');
        await row(second.page, programName).getByText(sharedName, { exact: true }).waitFor();
        assert.equal(await row(first.page, programName).count(), 0);
        assert.equal((await api(second.session, '/records/programs')).length, 1);

        const service = (await api(owner.session, '/records/services', 'POST', { name: 'QA Service ' + tag, rate: 125 })).id;
        const appointment = (await api(owner.session, '/records/appointments', 'POST', { patient_id: first.id, service_id: service,
            visit_date: '2025-12-05', visit_time: '18:00', status: 'Completed', visit_type: 'In clinic' })).id;
        await staffPage.goto('/notes');
        await staffPage.getByRole('button', { name: '+ Add Treatment Note', exact: true }).first().click();
        await choosePatient(staffPage, first, 'Patient Name');
        await picker(staffPage, 'Associated Appointment').selectOption(String(appointment));
        await select(staffPage, 'Associated Exercise Program (Optional)', 'lower', 'Lower Back Rehabilitation Program');
        await modal(staffPage).getByRole('button', { name: 'Save as Draft', exact: true }).click();
        await staffPage.getByText('Treatment note draft saved.', { exact: true }).waitFor();
        const notes = await api(owner.session, '/records/notes?patientId=' + first.id);
        assert.equal(notes.find(note => note.appointment_id === appointment)?.program_id, firstAssignments[0].id);
        assert.deepEqual(runtimeErrors, []);
        console.log('Observed expected browser responses:', [...expectedResponses].sort().join(', ') || 'none');
        console.log('PASS: Chrome exercised Owner, Staff, Patient, assignment snapshots, video, and Treatment Notes with real PostgreSQL.');
    } finally {
        await browser.close();
    }
}

verify().catch(error => { console.error(error); process.exitCode = 1; });
