// Run against a disposable clinic and a production frontend preview on loopback.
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
    const errors = [];
    const testPassword = 'Fictional payment workflow password!';
    const name = 'QA Finance Santos ' + tag;
    const paymentPath = '/records/payments';
    const pesos = '\u20B1';
    const dialog = page => page.getByRole('dialog');
    const picker = page => dialog(page).getByRole('combobox', { name: /Bill \/ Patient/ });
    const amount = page => dialog(page).getByLabel(/Payment Amount \(PHP\)/);
    const method = page => dialog(page).getByLabel(/Payment Method/);
    const reference = page => dialog(page).getByLabel(/Reference Number/);
    const button = (page, name) => dialog(page).getByRole('button', { name, exact: true });
    const historyRow = (page, id) => page.getByRole('row').filter({ has: page.getByRole('cell', { name: '#' + id, exact: true }) });

    async function open() {
        const context = await browser.newContext({ baseURL: url.origin });
        const page = await context.newPage();
        page.setDefaultTimeout(15000);
        const state = { signedIn: false, expectBalanceRejection: false, expectDuplicateReference: false };
        function expected(status, resource) {
            const path = new URL(resource || '/', url).pathname;
            return (status === 401 && path === '/api/me' && !state.signedIn)
                || (status === 404 && path === '/favicon.ico')
                || (path === '/api' + paymentPath && ((status === 400 && state.expectBalanceRejection)
                    || (status === 409 && state.expectDuplicateReference)));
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
        return { context, page, state };
    }

    async function api(context, path, method = 'GET', body) {
        const headers = method === 'GET' ? {} : { 'X-CSRF-TOKEN': (await (await context.request.get('/api/csrf')).json()).token };
        const response = await context.request.fetch('/api' + path, { method, data: body, headers });
        assert.equal(response.status(), 200, path + ': ' + await response.text());
        return response.json();
    }

    async function login(username, password, managed = false) {
        const session = await open();
        const { page } = session;
        await page.goto('/');
        await page.getByRole('banner').getByRole('button', { name: 'Book an Appointment' }).click();
        await page.getByRole('dialog').getByRole('button', { name: /I.m clinic personnel/ }).click();
        await page.getByLabel('Username', { exact: true }).fill(username);
        await page.getByLabel('Password', { exact: true }).fill(password);
        await page.getByRole('button', { name: 'Sign in', exact: true }).click();
        if (managed) await finishManagedPassword(page, password);
        await page.getByRole('heading', { name: 'Clinic Dashboard' }).waitFor();
        session.state.signedIn = true;
        return session;
    }

    async function start(page, billId, checkName = false) {
        await page.bringToFront();
        await page.getByRole('button', { name: /Record payment/i }).click();
        if (!billId) return;
        await selectBill(page, billId, checkName);
    }

    async function selectBill(page, id, checkName = false) {
        await picker(page).click();
        if (checkName) {
            await picker(page).fill('  sAN  ');
            await dialog(page).getByRole('option').filter({ hasText: name }).first().waitFor();
        }
        await picker(page).fill('#00' + id);
        const choice = dialog(page).getByRole('option').filter({ hasText: new RegExp('#' + id + '(?![0-9])') });
        await choice.waitFor();
        assert.match(await choice.textContent(), /Jun 14, 2024/);
        await choice.click();
        await dialog(page).getByRole('region', { name: 'Bill Information' }).getByText(name, { exact: true }).waitFor();
    }

    async function fill(page, value, method, date = '2025-11-28') {
        await amount(page).fill(value);
        await dialog(page).getByLabel(/Payment Date/).fill(date);
        await dialog(page).getByLabel(/Payment Method/).selectOption(method);
    }

    function moneyRow(page, section, label) {
        return dialog(page).getByRole('region', { name: section }).getByText(label, { exact: true }).locator('..').locator('dd');
    }

    async function review(page) {
        await button(page, 'Save Payment').click();
        await dialog(page).getByRole('heading', { name: 'Confirm Payment', exact: true }).waitFor();
    }

    async function confirm(page) {
        await button(page, 'Confirm Payment').click();
        await page.getByRole('status').filter({ hasText: 'Payment recorded successfully.' }).waitFor();
    }

    try {
        const owner = await login('owner', process.env.CLINIC_TEST_OWNER_PASSWORD);
        const policy = await api(owner.context, '/permissions/staff');
        await api(owner.context, '/permissions/staff', 'PUT', { ...policy, bills: 'view', payments: 'edit' });
        const staffUser = 'qa-pay-staff-' + tag;
        await api(owner.context, '/records/users', 'POST', { username: staffUser, name: 'Fictional Payment Staff',
            password: testPassword, role: 'STAFF', active: true });
        const staff = await login(staffUser, testPassword, true);
        const patient = await open();
        const patientId = (await api(patient.context, '/register', 'POST', { portal: 'patient', username: name, name,
            birth_date: '1999-01-01', mobile: '09170019101', password: testPassword, confirmPassword: testPassword,
            consent: true, condition_name: 'Fictional QA' })).patient_id;
        patient.state.signedIn = true;
        const service = (await api(owner.context, '/records/services', 'POST', { name: 'QA Payment rate ' + tag, rate: '2500.50' })).id;
        async function makeBill(time) {
            const visit = await api(owner.context, '/records/appointments', 'POST', { patient_id: patientId, service_id: service,
                visit_date: '2024-06-14', visit_time: time, visit_type: 'In clinic', status: 'Completed' });
            return (await api(owner.context, '/records/bills', 'POST', { appointment_id: visit.id, bill_date: '2024-06-14',
                due_date: '2099-12-31', discount: 0 })).id;
        }

        const primary = await makeBill('18:00');
        const stale = await makeBill('19:00');
        await staff.page.goto('/payments');
        await staff.page.setViewportSize({ width: 390, height: 810 });
        await start(staff.page);
        await button(staff.page, 'Save Payment').click();
        await dialog(staff.page).getByText('Please select a bill first.', { exact: true }).waitFor();
        await dialog(staff.page).getByText('Please enter a payment amount.', { exact: true }).waitFor();
        await dialog(staff.page).getByText('Please select a payment method.', { exact: true }).waitFor();
        await selectBill(staff.page, primary, true);
        assert.equal(await moneyRow(staff.page, 'Bill Information', 'Outstanding Balance').textContent(), pesos + '2,500.50');
        assert.ok(await dialog(staff.page).evaluate(element => {
            const bounds = element.getBoundingClientRect();
            return bounds.top >= 0 && bounds.left >= 0 && bounds.right <= innerWidth && bounds.bottom <= innerHeight;
        }));
        await amount(staff.page).fill('2500.51');
        await dialog(staff.page).getByText('Payment cannot exceed the outstanding balance of ' + pesos + '2,500.50.', { exact: true }).waitFor();
        await fill(staff.page, '1000.50', 'GCash');
        await dialog(staff.page).getByPlaceholder('Enter GCash transaction reference number...').waitFor();
        await button(staff.page, 'Save Payment').click();
        await dialog(staff.page).getByText('Please enter the GCash reference number.', { exact: true }).waitFor();
        await reference(staff.page).fill('000-SHOULD-CLEAR');
        await method(staff.page).selectOption('PayPal');
        assert.equal(await reference(staff.page).inputValue(), '');
        await dialog(staff.page).getByPlaceholder('Enter PayPal transaction ID...').waitFor();
        await reference(staff.page).fill('000-ALSO-CLEAR');
        await method(staff.page).selectOption('Cash');
        assert.equal(await reference(staff.page).count(), 0);
        assert.equal(await method(staff.page).evaluate(el => el.closest('.field').classList.contains('wide')), true);
        assert.equal(await amount(staff.page).inputValue(), '1000.50');
        assert.equal(await dialog(staff.page).getByLabel(/Payment Date/).inputValue(), '2025-11-28');
        assert.equal(await moneyRow(staff.page, 'Payment Summary', 'Remaining Balance After Payment').textContent(), pesos + '1,500.00');
        await review(staff.page);
        assert.equal(await dialog(staff.page).getByText('Reference Number', { exact: true }).count(), 0);
        await button(staff.page, 'Cancel').click();
        assert.equal(await amount(staff.page).inputValue(), '1000.50');
        assert.equal((await api(owner.context, paymentPath)).filter(row => row.bill_id === primary).length, 0);
        await review(staff.page);
        let posts = 0;
        staff.page.on('request', request => {
            if (request.method() === 'POST' && new URL(request.url()).pathname === '/api' + paymentPath) posts++;
        });
        await button(staff.page, 'Confirm Payment').evaluate(element => { element.click(); element.click(); });
        await staff.page.getByRole('status').filter({ hasText: 'Payment recorded successfully.' }).waitFor();
        assert.equal(posts, 1);
        const saved = (await api(owner.context, paymentPath)).find(row => row.bill_id === primary);
        assert.equal(saved.reference_no, null);
        await historyRow(staff.page, saved.id).getByText(pesos + '1,000.50', { exact: true }).waitFor();
        await historyRow(staff.page, saved.id).getByRole('cell', { name: '\u2014', exact: true }).waitFor();

        await owner.page.goto('/payments');
        await start(owner.page, primary);
        assert.equal(await moneyRow(owner.page, 'Bill Information', 'Previously Paid').textContent(), pesos + '1,000.50');
        await fill(owner.page, '500.25', 'GCash');
        await reference(owner.page).fill('000QA-GCASH-' + tag);
        await review(owner.page);
        await dialog(owner.page).getByText('000QA-GCASH-' + tag, { exact: true }).waitFor();
        await confirm(owner.page);
        await staff.page.reload();
        await start(staff.page, primary);
        await fill(staff.page, '200.50', 'PayPal');
        await button(staff.page, 'Save Payment').click();
        await dialog(staff.page).getByText('Please enter the PayPal transaction ID.', { exact: true }).waitFor();
        await reference(staff.page).fill('000QA-PAYPAL-' + tag);
        await review(staff.page);
        await dialog(staff.page).getByText('000QA-PAYPAL-' + tag, { exact: true }).waitFor();
        await confirm(staff.page);
        await start(staff.page, primary);
        await fill(staff.page, '799.25', 'Bank transfer');
        await dialog(staff.page).getByPlaceholder('Enter bank transfer reference number...').waitFor();
        await button(staff.page, 'Save Payment').click();
        await dialog(staff.page).getByText('Please enter the bank transfer reference number.', { exact: true }).waitFor();
        await reference(staff.page).fill('000QA-BANK/' + tag);
        assert.equal(await moneyRow(staff.page, 'Payment Summary', 'Remaining Balance After Payment').textContent(), pesos + '0.00');
        await review(staff.page);
        await confirm(staff.page);
        const primaryHistory = (await api(owner.context, paymentPath)).filter(row => row.bill_id === primary);
        assert.deepEqual(primaryHistory.map(row => [row.method, row.reference_no]), [
            ['Bank transfer', '000QA-BANK/' + tag], ['PayPal', '000QA-PAYPAL-' + tag],
            ['GCash', '000QA-GCASH-' + tag], ['Cash', null],
        ]);
        await historyRow(staff.page, primaryHistory[0].id).getByText('Bank Transfer', { exact: true }).waitFor();
        await staff.page.goto('/bills');
        const paid = historyRow(staff.page, primary);
        await paid.getByText('Paid', { exact: true }).waitFor();
        await paid.getByText(pesos + '0.00', { exact: true }).waitFor();
        await paid.getByText('Jun 14, 2024', { exact: true }).waitFor();

        await staff.page.goto('/payments');
        await start(staff.page);
        await picker(staff.page).click();
        await picker(staff.page).fill('#00' + primary);
        await dialog(staff.page).getByText('No matching bills found.', { exact: true }).waitFor();
        await picker(staff.page).press('Escape');
        await selectBill(staff.page, stale);
        await fill(staff.page, '2000', 'GCash');
        await reference(staff.page).fill('000qa-gcash-' + tag);
        await review(staff.page);
        staff.state.expectDuplicateReference = true;
        await button(staff.page, 'Confirm Payment').click();
        await dialog(staff.page).getByText('This transaction reference has already been recorded.', { exact: true }).waitFor();
        await method(staff.page).selectOption('Maya');
        assert.equal(await reference(staff.page).inputValue(), '');
        assert.equal(await dialog(staff.page).getByText('This transaction reference has already been recorded.', { exact: true }).count(), 0);
        await review(staff.page);
        await api(owner.context, paymentPath, 'POST', { bill_id: stale, amount: '1000', payment_date: '2025-11-28', method: 'Cash' });
        staff.state.expectBalanceRejection = true;
        await button(staff.page, 'Confirm Payment').click();
        await dialog(staff.page).getByText('Payment cannot exceed the outstanding balance of ' + pesos + '1,500.50.', { exact: true }).waitFor();
        assert.equal(await amount(staff.page).inputValue(), '2000');
        await dialog(staff.page).getByRole('region', { name: 'Bill Information' })
            .getByText(pesos + '1,500.50', { exact: true }).waitFor();
        await button(staff.page, 'Cancel').click();
        assert.equal((await api(owner.context, paymentPath)).filter(row => row.bill_id === stale).length, 1);

        await staff.page.reload();
        await staff.page.getByRole('textbox', { name: 'Search records' }).fill('QA-GCASH-' + tag);
        await staff.page.getByLabel('Start date').fill('2025-11-28');
        await staff.page.getByLabel('End date').fill('2025-11-28');
        const gcash = staff.page.getByRole('row').filter({ hasText: 'QA-GCASH-' + tag });
        await gcash.getByText('Nov 28, 2025', { exact: true }).waitFor();
        await gcash.getByRole('button', { name: 'Receipt details' }).click();
        await dialog(staff.page).getByText('Current bill status', { exact: true }).waitFor();
        await dialog(staff.page).getByRole('region', { name: 'Original bill' }).getByText('Paid', { exact: true }).waitFor();
        const payment = primaryHistory.find(row => row.method === 'GCash');
        const receiptNumber = 'Payment Acknowledgement #' + payment.id;
        const historyReceipt = await staff.page.locator('.receipt-block').innerText();
        const incomeBeforePrint = await api(owner.context, '/records/income');
        const paymentsBeforePrint = await api(owner.context, paymentPath);
        const income = incomeBeforePrint.find(row => row.payment_id === payment.id);
        await owner.page.goto('/income');
        await owner.page.getByRole('textbox', { name: 'Search records' }).fill(payment.reference_no);
        const linked = historyRow(owner.page, income.id);
        await linked.getByRole('cell', { name: 'Patient payment', exact: true }).waitFor();
        await linked.getByRole('cell', { name: 'GCash', exact: true }).waitFor();
        assert.equal(await linked.getByRole('button', { name: 'Edit', exact: true }).count(), 0);
        assert.equal(await linked.getByRole('button', { name: 'Delete', exact: true }).count(), 0);
        await linked.getByRole('button', { name: 'View Receipt', exact: true }).click();
        await dialog(owner.page).getByText(receiptNumber, { exact: true }).waitFor();
        assert.equal(await owner.page.locator('.receipt-block').innerText(), historyReceipt);
        await owner.page.evaluate(() => { window.qaPrintCalls = 0; window.print = () => { window.qaPrintCalls++; }; });
        await button(owner.page, 'Print / save PDF').click();
        assert.equal(await owner.page.evaluate(() => window.qaPrintCalls), 1);
        const pdf = await owner.page.pdf({ format: 'A4', printBackground: true, path: process.env.CLINIC_TEST_RECEIPT_PDF });
        assert.equal(pdf.subarray(0, 5).toString(), '%PDF-');
        await dialog(owner.page).locator('.formactions').getByRole('button', { name: 'Close', exact: true }).click();
        await linked.getByRole('button', { name: 'View', exact: true }).click();
        await dialog(owner.page).getByRole('heading', { name: 'Transaction Overview' }).waitFor();
        await dialog(owner.page).getByText('Related Patient and Billing Information').waitFor();
        await dialog(owner.page).getByText('Receipt number', { exact: true }).waitFor();
        await button(owner.page, 'Print / save PDF').click();
        await owner.page.waitForFunction(() => window.qaPrintCalls === 2);
        assert.deepEqual(await api(owner.context, '/records/income'), incomeBeforePrint);
        assert.deepEqual(await api(owner.context, paymentPath), paymentsBeforePrint);

        await patient.page.goto('/bills');
        await historyRow(patient.page, primary).getByRole('button', { name: 'View', exact: true }).click();
        await dialog(patient.page).getByRole('region', { name: 'Payment Acknowledgements' }).locator('.listrow')
            .filter({ hasText: '#' + payment.id + ' ·' }).getByRole('button', { name: 'View Receipt' }).click();
        await dialog(patient.page).getByText(receiptNumber, { exact: true }).waitFor();
        assert.equal(await dialog(patient.page).getByText('Recorded by', { exact: true }).count(), 0);

        await owner.page.goto('/income');
        await owner.page.getByRole('button', { name: /Record income/i }).click();
        await dialog(owner.page).getByRole('heading', { name: 'Income Information' }).waitFor();
        const manualName = 'Fictional workshop income ' + tag;
        await dialog(owner.page).getByLabel(/Description/).fill(manualName);
        await dialog(owner.page).getByLabel(/Amount \(PHP\)/).fill('0.00');
        await dialog(owner.page).getByLabel(/Income Date/).fill('2025-11-28');
        await dialog(owner.page).getByLabel(/Income Source/).fill('Workshop');
        await button(owner.page, 'Save Income').click();
        await dialog(owner.page).getByRole('alert').getByText(/greater than zero/).waitFor();
        await dialog(owner.page).getByLabel(/Amount \(PHP\)/).fill('125.25');
        await button(owner.page, 'Save Income').evaluate(element => { element.click(); element.click(); });
        await owner.page.getByRole('status').filter({ hasText: 'Income recorded successfully.' }).waitFor();
        const manualRows = (await api(owner.context, '/records/income')).filter(row => row.description === manualName);
        assert.equal(manualRows.length, 1);
        const [manual] = manualRows;
        const manualRow = historyRow(owner.page, manual.id);
        await manualRow.getByRole('button', { name: 'View', exact: true }).click();
        await dialog(owner.page).getByText('No payment receipt is associated with this income record.', { exact: true }).waitFor();
        assert.equal(await dialog(owner.page).getByText('Bill ID', { exact: true }).count(), 0);
        await dialog(owner.page).getByRole('button', { name: 'Close', exact: true }).click();
        await manualRow.getByRole('button', { name: 'Edit', exact: true }).click();
        await dialog(owner.page).getByRole('heading', { name: 'Edit Income' }).waitFor();
        await dialog(owner.page).getByLabel(/Amount \(PHP\)/).fill('125.50');
        await button(owner.page, 'Save Income').click();
        await owner.page.getByRole('status').filter({ hasText: 'Income updated successfully.' }).waitFor();

        const inPeriod = list => list.filter(row => row.transaction_date === '2025-11-28');
        const cents = list => list.reduce((total, row) => total + Math.round(row.amount * 100), 0);
        const expectedIncome = cents(inPeriod(incomeBeforePrint)) + 12550;
        const expectedExpenses = cents(inPeriod(await api(owner.context, '/records/expenses')));
        const fmt = value => new Intl.NumberFormat('en-PH', { style: 'currency', currency: 'PHP' }).format(value / 100);
        await owner.page.goto('/reports');
        await owner.page.getByLabel('From date', { exact: true }).fill('2025-11-28');
        await owner.page.getByLabel('To date', { exact: true }).fill('2025-11-28');
        const net = owner.page.getByRole('region', { name: 'Financial summary' })
            .getByRole('article').filter({ hasText: 'Net income' });
        await net.getByText(fmt(expectedIncome - expectedExpenses), { exact: true }).waitFor();
        await owner.page.getByLabel('Report type', { exact: true }).selectOption('income');
        await owner.page.getByLabel('Group income by').selectOption('day');
        await owner.page.getByRole('row').filter({ hasText: 'Nov 28, 2025' })
            .getByRole('cell', { name: fmt(expectedIncome), exact: true }).waitFor();
        const downloadEvent = owner.page.waitForEvent('download');
        await owner.page.getByRole('button', { name: 'Export Excel' }).click();
        const download = await downloadEvent;
        assert.equal(download.suggestedFilename(), 'spine-income-2025-11-28-2025-11-28.xlsx');
        if (process.env.CLINIC_TEST_INCOME_XLSX) await download.saveAs(process.env.CLINIC_TEST_INCOME_XLSX);

        await owner.page.goto('/income');
        owner.page.once('dialog', dialog => dialog.accept());
        await historyRow(owner.page, manual.id).getByRole('button', { name: 'Delete', exact: true }).click();
        await historyRow(owner.page, manual.id).waitFor({ state: 'detached' });
        await owner.page.reload();
        await linked.getByRole('button', { name: 'View Receipt', exact: true }).waitFor();
        assert.deepEqual(errors, []);
        await api(owner.context, '/permissions/staff', 'PUT', policy);
        console.log('PASS: Chrome payment methods and balances, shared Income/Payment History/Patient receipts, print and PDF, manual income lifecycle, report totals, and Excel export.');
    } finally {
        await browser.close();
    }
}

verify().catch(error => { console.error(error); process.exitCode = 1; });
