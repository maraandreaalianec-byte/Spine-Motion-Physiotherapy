const assert = require('node:assert/strict');

async function verify() {
    const url = new URL(process.env.CLINIC_TEST_FRONTEND_URL);
    assert.equal(url.hostname, '127.0.0.1');
    assert.ok(url.port && !['5173', '8080'].includes(url.port));
    const { chromium } = require(process.env.CLINIC_TEST_PLAYWRIGHT);
    const browser = await chromium.launch({ executablePath: process.env.CLINIC_TEST_CHROME, headless: true });
    const patientName = process.env.CLINIC_TEST_NOTICE_PATIENT_NAME;
    const appointmentId = process.env.CLINIC_TEST_NOTICE_APPOINTMENT_ID;
    const errors = [];
    try {
        const context = await browser.newContext({ baseURL: url.origin, viewport: { width: 390, height: 720 } });
        const page = await context.newPage();
        page.setDefaultTimeout(12000);
        page.on('pageerror', error => errors.push(error.message));
        const csrf = await (await context.request.get('/api/csrf')).json();
        const login = await context.request.post('/api/login', {
            headers: { 'X-CSRF-TOKEN': csrf.token },
            data: { portal: 'patient', username: process.env.CLINIC_TEST_NOTICE_PATIENT_USERNAME,
                password: process.env.CLINIC_TEST_NOTICE_PATIENT_PASSWORD },
        });
        assert.equal(login.status(), 200);
        await page.goto('/');
        const bell = page.getByRole('button', { name: 'Notifications, 1 unread', exact: true });
        await bell.click();
        const tray = page.getByRole('dialog', { name: 'Notifications' });
        const notice = tray.getByRole('article');
        assert.equal(await notice.count(), 1);
        await notice.getByRole('heading', { name: 'Upcoming Appointment Reminder' }).waitFor();
        assert.ok((await notice.locator('.patient-reminder-message').innerText()).startsWith(`Dear ${patientName},`));
        assert.ok((await notice.locator('dl').innerText()).includes('Fictional Reminder Service'));
        assert.match(await notice.locator('dl').innerText(), /\d{1,2}:\d{2} [AP]M/);
        const bounds = await tray.boundingBox();
        assert.ok(bounds.x >= 0 && bounds.x + bounds.width <= 390);

        const retrieved = page.waitForResponse(response => response.url().endsWith('/api/appointments/' + appointmentId));
        await notice.getByRole('button', { name: 'View Appointment' }).click();
        assert.equal((await retrieved).status(), 200);
        const detail = page.getByRole('dialog', { name: 'Appointment details · #' + appointmentId });
        await detail.getByText('Fictional Reminder Service', { exact: true }).waitFor();
        await detail.getByRole('button', { name: 'Close' }).click();
        await bell.click();
        await notice.getByRole('button', { name: 'Mark as Read' }).click();
        await notice.getByText(/^Read · /).waitFor();
        assert.equal(await notice.getByRole('button', { name: 'Mark as Read' }).count(), 0);
        await tray.getByRole('button', { name: 'Close' }).click();

        await page.reload();
        await page.getByRole('button', { name: 'Notifications', exact: true }).click();
        await tray.getByText(/^Read · /).waitFor();
        assert.deepEqual(errors, []);
        console.log('PASS: patient bell, owned notice details, appointment retrieval by ID, explicit read, and persisted read after reload.');
    } finally {
        await browser.close();
    }
}

verify().catch(error => { console.error(error); process.exitCode = 1; });
