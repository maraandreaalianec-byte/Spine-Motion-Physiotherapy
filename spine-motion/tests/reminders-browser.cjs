const assert = require('node:assert/strict');

async function verify() {
    const url = new URL(process.env.CLINIC_TEST_FRONTEND_URL);
    assert.equal(url.hostname, '127.0.0.1');
    assert.ok(url.port && !['5173', '8080'].includes(url.port));
    const { chromium } = require(process.env.CLINIC_TEST_PLAYWRIGHT);
    const browser = await chromium.launch({ executablePath: process.env.CLINIC_TEST_CHROME, headless: true });
    try {
        const context = await browser.newContext({ baseURL: url.origin, viewport: { width: 1280, height: 900 } });
        const page = await context.newPage();
        page.setDefaultTimeout(12000);
        const errors = [];
        page.on('pageerror', error => errors.push(error.message));
        page.on('response', response => {
            if (response.status() >= 400 && !response.url().endsWith('/favicon.ico')) errors.push(response.status() + ' ' + response.url());
        });
        const csrf = await (await context.request.get('/api/csrf')).json();
        const login = await context.request.post('/api/login', {
            headers: { 'X-CSRF-TOKEN': csrf.token },
            data: { portal: 'clinic', username: 'owner', password: process.env.CLINIC_TEST_OWNER_PASSWORD },
        });
        assert.equal(login.status(), 200);
        await page.goto('/reminders');
        await page.getByText('Active Reminders', { exact: true }).waitFor();
        await page.getByRole('heading', { name: 'In-App Notifications' }).waitFor();
        assert.equal(await page.getByRole('columnheader', { name: 'Channel' }).count(), 0);
        assert.equal(await page.getByRole('button', { name: 'Check providers' }).count(), 0);
        await page.getByRole('button', { name: 'Create Reminder' }).click();
        const create = page.getByRole('dialog', { name: 'Create Reminder' });
        const editor = create.getByLabel('Notification Message');
        await editor.waitFor();
        assert.equal(await create.getByLabel('Delivery channel').count(), 0);
        assert.equal(await create.getByLabel('Email body').count(), 0);
        assert.equal(await create.getByLabel('SMS message').count(), 0);
        await create.getByRole('heading', { name: 'Patient Notification Preview' }).waitFor();
        assert.equal(await create.getByRole('button', { name: 'Send Test' }).count(), 0);
        await create.getByText('Select a patient and appointment to preview the notification.').waitFor();
        assert.ok(await create.getByRole('button', { name: 'Save Reminder' }).isDisabled());
        const picker = create.getByRole('combobox', { name: 'Patient Name' });
        const appointments = create.getByLabel('Select Appointment *');
        assert.equal(await appointments.locator('option').textContent(), 'Select a patient first.');
        await picker.fill('fictional sched');
        await create.getByRole('option', { name: 'Fictional Schedule Alba', exact: false }).waitFor();
        await picker.fill('bell');
        assert.equal(await create.getByRole('option', { name: 'Fictional Schedule Alba', exact: false }).count(), 0);
        await picker.press('ArrowDown');
        await picker.press('Enter');
        await appointments.locator('option').nth(2).waitFor({ state: 'attached' });
        assert.equal(await appointments.locator('option').count(), 3);
        const optionIds = await appointments.locator('option').evaluateAll(options => options.slice(1).map(option => option.value));
        await appointments.selectOption(optionIds[0]);
        await create.getByText('Dear Fictional Schedule Bello,', { exact: false }).waitFor();
        await appointments.selectOption(optionIds[1]);
        await create.locator('.reminder-appointment-summary').getByText('Fictional Second Browser Service', { exact: false }).waitFor();
        await create.getByRole('button', { name: 'Clear selection' }).click();
        await picker.fill('no recipient');
        await create.getByRole('option', { name: 'Fictional No Recipient', exact: false }).click();
        await create.getByText('This patient cannot receive In-App Notifications without an active linked Patient account.').waitFor();
        assert.ok(await create.getByRole('button', { name: 'Save Reminder' }).isDisabled());
        await picker.fill('no visits');
        await create.getByRole('option', { name: 'Fictional No Visits', exact: false }).click();
        await create.locator('p').filter({ hasText: 'No eligible appointments found for this patient.' }).waitFor();
        await picker.fill('alba');
        await create.getByRole('option', { name: 'Fictional Schedule Alba', exact: false }).click();
        const preview = create.getByText('Dear Fictional Schedule Alba,', { exact: false });
        await preview.waitFor();
        const selectedId = await appointments.inputValue();
        assert.ok(selectedId && !optionIds.includes(selectedId));
        await create.locator('.reminder-preview-content strong').filter({ hasText: 'Spine & Motion Physiotherapy' }).waitFor();
        await create.getByRole('button', { name: 'Hide Preview' }).click();
        await preview.waitFor({ state: 'hidden' });
        await create.getByRole('button', { name: 'Show Preview' }).click();
        await editor.fill('Fictional Browser Reminder for ');
        await create.getByRole('button', { name: '+ Patient name', exact: true }).click();
        assert.equal(await editor.inputValue(), 'Fictional Browser Reminder for {{patient_name}}');
        await create.getByText('Fictional Browser Reminder for Fictional Schedule Alba', { exact: false }).waitFor();
        await create.getByLabel('Send reminder before visit').selectOption('custom');
        const minutes = create.getByLabel('Minutes before visit');
        await minutes.fill('15.5');
        assert.equal(await minutes.evaluate(input => input.validity.stepMismatch), true);
        await minutes.fill('45');
        await create.getByText('Scheduled notification', { exact: false }).waitFor();
        await create.getByLabel('Active reminder').uncheck();
        const posted = page.waitForResponse(response => response.url().endsWith('/api/records/reminders')
            && response.request().method() === 'POST');
        await create.getByRole('button', { name: 'Save Reminder' }).click();
        const response = await posted;
        assert.equal(response.status(), 200, await response.text());
        assert.equal(Object.hasOwn(response.request().postDataJSON(), 'channel'), false);
        assert.equal(response.request().postDataJSON().target_appointment_id, selectedId);
        await page.getByText('Reminder saved.', { exact: true }).waitFor();
        const row = page.getByRole('row').filter({ hasText: 'Fictional Browser Reminder' });
        await row.getByText('45 minutes before', { exact: false }).waitFor();
        await row.getByRole('button', { name: 'Edit', exact: true }).click();
        const edit = page.getByRole('dialog', { name: 'Edit Reminder' });
        assert.equal(await edit.getByLabel('Minutes before visit').inputValue(), '45');
        assert.equal(await edit.getByLabel('Notification Message').inputValue(), 'Fictional Browser Reminder for {{patient_name}}');
        assert.equal(await edit.getByLabel('Delivery channel').count(), 0);
        await edit.getByLabel('Notification Message').fill('Fictional Browser Reminder updated for {{patient_name}}');
        await edit.getByRole('button', { name: 'Save Reminder' }).click();
        await page.getByText('Reminder updated.', { exact: true }).waitFor();
        await page.getByRole('searchbox', { name: 'Search reminder rules' }).fill('unknown title');
        await page.getByText('No matching reminders.', { exact: true }).waitFor();
        await page.getByRole('searchbox', { name: 'Search reminder rules' }).fill('');
        await row.getByRole('button', { name: 'Activate', exact: true }).click();
        await row.getByRole('button', { name: 'Deactivate', exact: true }).click();
        await page.getByText('Reminder deactivated.', { exact: true }).waitFor();
        await row.getByRole('button', { name: 'Delete', exact: true }).click();
        await page.getByRole('dialog', { name: 'Delete reminder rule?' }).getByRole('button', { name: 'Delete', exact: true }).click();
        await page.getByText('Reminder deleted.', { exact: true }).waitFor();
        await page.setViewportSize({ width: 390, height: 720 });
        await page.getByRole('button', { name: 'Create Reminder' }).click();
        const bounds = await create.boundingBox();
        assert.ok(bounds.x >= 0 && bounds.x + bounds.width <= 390 && bounds.y + bounds.height <= 720);
        await page.keyboard.press('Escape');
        await create.waitFor({ state: 'hidden' });
        assert.deepEqual(errors, []);
        console.log('PASS: in-app-only reminder workspace, patient prefix search, keyboard selection, appointment switching, eligibility errors, signature preview, CRUD, and mobile layout.');
    } finally {
        await browser.close();
    }
}

verify().catch(error => { console.error(error); process.exitCode = 1; });
