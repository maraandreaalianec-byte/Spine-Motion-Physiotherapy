// Run only against the isolated clinic with a real PostgreSQL database.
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
    const password = 'Fictional clinic test password!';
    const patientName = 'QA Billing Santos ' + tag;
    const serviceName = 'QA Sports Rehabilitation ' + tag;
    const internalNote = 'Fictional approved promotion ' + tag;
    const errors = [];
    const dialog = page => page.getByRole('dialog');
    const click = (page, name) => dialog(page).getByRole('button', { name, exact: true }).click();
    const row = (page, id) => page.getByRole('row').filter({ has: page.getByRole('cell', { name: '#' + id, exact: true }) });

    async function open() {
        const context = await browser.newContext({ baseURL: url.origin });
        const page = await context.newPage();
        page.setDefaultTimeout(15000);
        let authenticated = false;
        function expected(status, resource) {
            const path = new URL(resource || '/', url).pathname;
            return (status === 401 && path === '/api/me' && !authenticated)
                || (status === 404 && path === '/favicon.ico');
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

    async function api(session, path, method = 'GET', data) {
        const headers = method === 'GET' ? {} : {
            'X-CSRF-TOKEN': (await (await session.context.request.get('/api/csrf')).json()).token,
        };
        const response = await session.context.request.fetch('/api' + path, { method, data, headers });
        assert.equal(response.status(), 200, path + ': ' + await response.text());
        return response.json();
    }

    async function login(username, secret, managed = false) {
        const session = await open();
        const { page } = session;
        await page.goto('/');
        await page.getByRole('banner').getByRole('button', { name: 'Book an Appointment' }).click();
        await page.getByRole('dialog').getByRole('button', { name: /I.m clinic personnel/ }).click();
        await page.getByLabel('Username', { exact: true }).fill(username);
        await page.getByLabel('Password', { exact: true }).fill(secret);
        await page.getByRole('button', { name: 'Sign in', exact: true }).click();
        if (managed) await finishManagedPassword(page, secret);
        await page.getByRole('heading', { name: 'Clinic Dashboard' }).waitFor();
        session.signedIn();
        return session;
    }

    function summary(page, section, label) {
        return dialog(page).getByRole('region', { name: section }).getByText(label, { exact: true }).locator('..').locator('dd');
    }

    try {
        const owner = await login('owner', process.env.CLINIC_TEST_OWNER_PASSWORD);
        const { page } = owner;
        await page.goto('/services');
        await page.getByRole('button', { name: /Add service/i }).click();
        await dialog(page).getByRole('heading', { name: 'Service Information' }).waitFor();
        await dialog(page).getByRole('heading', { name: 'Additional Details' }).waitFor();
        await dialog(page).locator('#name').fill(serviceName);
        await dialog(page).locator('#rate').fill('1200.501');
        assert.ok(await dialog(page).locator('#rate').evaluate(input => input.validity.patternMismatch));
        await dialog(page).locator('#rate').fill('1200.50');
        await dialog(page).locator('#description').fill('Fictional sports injury rehabilitation.');
        await click(page, 'Save Service');
        await dialog(page).waitFor({ state: 'detached' });
        const service = (await api(owner, '/records/services')).find(record => record.name === serviceName);
        assert.equal(service.rate, 1200.50);
        assert.equal(service.description, 'Fictional sports injury rehabilitation.');
        await row(page, service.id).getByRole('button', { name: 'Edit', exact: true }).click();
        await dialog(page).getByRole('heading', { name: 'Edit Service' }).waitFor();
        assert.equal(await dialog(page).locator('#name').inputValue(), serviceName);
        assert.equal(Number(await dialog(page).locator('#rate').inputValue()), 1200.50);
        await click(page, 'Cancel');
        const alternate = await api(owner, '/records/services', 'POST', { name: 'Alternative Therapy ' + tag, rate: '850.00' });

        const policy = await api(owner, '/permissions/staff');
        await api(owner, '/permissions/staff', 'PUT', {
            ...policy, appointments: 'edit', bills: 'edit', payments: 'edit', patients: 'view', services: 'view',
        });
        const username = 'billing-browser-' + tag;
        await api(owner, '/records/users', 'POST', { username, name: 'Fictional QA Billing Staff', password, role: 'STAFF', active: true });
        const staff = await login(username, password, true);
        const patient = await open();
        const registered = await api(patient, '/register', 'POST', { portal: 'patient', name: patientName, username: patientName,
            password, confirmPassword: password, birth_date: '1997-05-12', mobile: '09170019601', consent: true,
            condition_name: 'Fictional' });
        patient.signedIn();

        await staff.page.goto('/appointments');
        await staff.page.getByRole('button', { name: /Create appointment/i }).click();
        const patientPicker = dialog(staff.page).getByRole('combobox', { name: 'Patient', exact: true });
        await patientPicker.click();
        await patientPicker.fill('Santos');
        await dialog(staff.page).getByRole('option').filter({ hasText: patientName }).click();
        await dialog(staff.page).locator('#service_id').selectOption(String(alternate.id));
        await dialog(staff.page).locator('output').getByText('\u20b1850.00').waitFor();
        await dialog(staff.page).locator('#service_id').selectOption({ label: serviceName });
        assert.equal(await dialog(staff.page).locator('#service_id').inputValue(), String(service.id));
        await dialog(staff.page).locator('output').getByText('\u20b11,200.50').waitFor();
        await dialog(staff.page).locator('#visit_date').fill('2024-08-16');
        await dialog(staff.page).locator('#visit_time').selectOption('18:00');
        await dialog(staff.page).locator('#status').selectOption('Completed');
        await click(staff.page, 'Save record');
        await dialog(staff.page).waitFor({ state: 'detached' });
        const visit = (await api(owner, '/records/appointments')).find(record => record.patient_id === registered.patient_id);
        assert.equal(visit.service_id, service.id);
        assert.equal(visit.service_rate, 1200.50);

        await staff.page.goto('/bills');
        await staff.page.setViewportSize({ width: 390, height: 810 });
        await staff.page.getByRole('button', { name: /Create bill/i }).click();
        const appointmentPicker = dialog(staff.page).getByRole('combobox', { name: /Completed Appointment/ });
        await appointmentPicker.fill('SaN');
        await dialog(staff.page).getByRole('option').filter({ hasText: patientName }).click();
        await dialog(staff.page).getByRole('region', { name: 'Appointment Information' })
            .getByText(serviceName, { exact: true }).waitFor();
        assert.equal(await summary(staff.page, 'Bill Summary', 'Total Amount Due').textContent(), '\u20b11,200.50');
        await click(staff.page, 'Save Bill');
        await dialog(staff.page).getByRole('heading', { name: 'Confirm Bill', exact: true }).waitFor();
        await click(staff.page, 'Cancel');
        assert.ok(!(await api(owner, '/records/bills')).some(bill => bill.appointment_id === visit.id));

        const discount = dialog(staff.page).getByLabel(/Discount Amount/);
        const type = dialog(staff.page).getByLabel('Discount Type', { exact: true });
        const source = dialog(staff.page).getByLabel(/Discount Source/);
        await discount.fill('100.25');
        await type.selectOption('Others');
        await click(staff.page, 'Save Bill');
        await dialog(staff.page).getByText('Please enter a discount source or description.', { exact: true }).waitFor();
        await source.fill('Discard this');
        await type.selectOption('Senior Citizen');
        assert.equal(await source.count(), 0);
        await type.selectOption('Others');
        assert.equal(await source.inputValue(), '');
        await source.fill(internalNote);
        await discount.fill('0');
        assert.equal(await source.count(), 0);
        assert.equal(await type.inputValue(), '');
        await discount.fill('100.25');
        await type.selectOption('Others');
        await source.fill(internalNote);
        await click(staff.page, 'Save Bill');
        await dialog(staff.page).getByRole('heading', { name: 'Confirm Bill', exact: true }).waitFor();

        await row(page, service.id).getByRole('button', { name: 'Edit', exact: true }).click();
        await dialog(page).locator('#rate').fill('1300.75');
        await click(page, 'Save Service');
        await page.getByRole('status').filter({ hasText: 'Service updated.' }).waitFor();
        await dialog(staff.page).getByRole('button', { name: 'Confirm Bill', exact: true })
            .evaluate(element => { element.click(); element.click(); });
        await staff.page.getByRole('status').filter({ hasText: 'Bill created successfully.' }).waitFor();
        const saved = (await api(owner, '/records/bills')).filter(bill => bill.appointment_id === visit.id);
        assert.equal(saved.length, 1);
        const [bill] = saved;
        assert.equal(bill.amount, 1100.25);
        assert.equal(bill.service_rate, 1200.50);
        await row(staff.page, bill.id).getByRole('button', { name: 'View', exact: true }).click();
        await dialog(staff.page).getByText(internalNote, { exact: true }).waitFor();

        await patient.page.goto('/bills');
        await row(patient.page, bill.id).getByRole('button', { name: 'View', exact: true }).click();
        await dialog(patient.page).getByText(serviceName, { exact: true }).waitFor();
        assert.equal(await dialog(patient.page).getByText(internalNote, { exact: true }).count(), 0);
        assert.equal(await patient.page.getByRole('button', { name: /Create bill/i }).count(), 0);
        await patient.page.goto('/appointments');
        await patient.page.getByRole('button', { name: /Request appointment/i }).click();
        await dialog(patient.page).locator('#service_id').selectOption({ label: serviceName });
        assert.equal(await dialog(patient.page).locator('#service_id').inputValue(), String(service.id));
        await dialog(patient.page).locator('output').getByText('\u20b11,300.75').waitFor();
        await click(patient.page, 'Cancel');

        await staff.page.goto('/payments');
        await staff.page.getByRole('button', { name: /Record payment/i }).click();
        await dialog(staff.page).getByRole('combobox', { name: /Bill \/ Patient/ }).fill('#' + bill.id);
        await dialog(staff.page).getByRole('option').filter({ hasText: patientName }).click();
        await dialog(staff.page).getByRole('region', { name: 'Bill Information' }).getByText(internalNote, { exact: true }).waitFor();
        assert.equal(await summary(staff.page, 'Bill Information', 'Original Service Subtotal').textContent(), '\u20b11,200.50');
        await dialog(staff.page).getByLabel(/Payment Amount/).fill('300.25');
        await dialog(staff.page).getByLabel(/Payment Method/).selectOption('Cash');
        assert.equal(await summary(staff.page, 'Payment Summary', 'Remaining Balance After Payment').textContent(), '\u20b1800.00');
        await click(staff.page, 'Save Payment');
        await dialog(staff.page).getByRole('heading', { name: 'Confirm Payment', exact: true }).waitFor();
        await click(staff.page, 'Confirm Payment');
        await staff.page.getByRole('status').filter({ hasText: 'Payment recorded successfully.' }).waitFor();
        const payment = (await api(owner, '/records/payments')).find(item => item.bill_id === bill.id);
        await row(staff.page, payment.id).getByRole('button', { name: 'View', exact: true }).click();
        await dialog(staff.page).getByRole('region', { name: 'Original bill' }).getByText(internalNote, { exact: true }).waitFor();

        const nextVisit = await api(owner, '/records/appointments', 'POST', {
            patient_id: registered.patient_id, service_id: service.id, status: 'Completed',
            visit_date: '2024-08-16', visit_time: '18:30', visit_type: 'In clinic',
        });
        await owner.page.goto('/bills');
        await owner.page.getByRole('button', { name: /Create bill/i }).click();
        await dialog(owner.page).getByRole('combobox', { name: /Completed Appointment/ }).fill('#' + nextVisit.id);
        await dialog(owner.page).getByRole('option').filter({ hasText: patientName }).click();
        await dialog(owner.page).getByRole('region', { name: 'Appointment Information' })
            .getByText(serviceName, { exact: true }).waitFor();
        await click(owner.page, 'Save Bill');
        await dialog(owner.page).getByRole('heading', { name: 'Confirm Bill', exact: true }).waitFor();
        await click(owner.page, 'Confirm Bill');
        await owner.page.getByRole('status').filter({ hasText: 'Bill created successfully.' }).waitFor();
        const ownerBill = (await api(owner, '/records/bills')).find(item => item.appointment_id === nextVisit.id);
        assert.equal(ownerBill.amount, 1300.75);
        assert.equal(ownerBill.discount, 0);

        await owner.page.goto('/services');
        owner.page.once('dialog', dialog => dialog.accept());
        await row(owner.page, service.id).getByRole('button', { name: 'Deactivate', exact: true }).click();
        await owner.page.getByRole('status').getByText('Service deactivated.').waitFor();
        await patient.page.goto('/appointments');
        await patient.page.getByRole('button', { name: /Request appointment/i }).click();
        await dialog(patient.page).locator('#service_id:enabled').waitFor();
        assert.equal(await dialog(patient.page).locator(`#service_id option[value="${service.id}"]`).count(), 0);
        await click(patient.page, 'Cancel');
        await staff.page.goto('/appointments');
        await row(staff.page, visit.id).getByRole('button', { name: 'Edit', exact: true }).click();
        assert.equal(await dialog(staff.page).locator('#service_id').inputValue(), String(service.id));
        await dialog(staff.page).locator('output').getByText('\u20b11,200.50').waitFor();

        await owner.page.goto('/reports');
        await owner.page.getByLabel('Report type', { exact: true }).selectOption('billing');
        await owner.page.getByText('Gross service charges', { exact: true }).waitFor();
        await owner.page.getByText('Approved discounts', { exact: true }).waitFor();
        assert.deepEqual(errors, []);
        await api(owner, '/permissions/staff', 'PUT', policy);
        console.log('PASS: Services form, dynamic booking rates, historical edit/deactivation behavior, owner/staff bills, patient privacy, payment receipts, and reports in Chrome.');
    } finally {
        await browser.close();
    }
}

verify().catch(error => { console.error(error); process.exitCode = 1; });
