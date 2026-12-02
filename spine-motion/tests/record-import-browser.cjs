const assert = require('node:assert/strict');

async function verify() {
    const origin = new URL(process.env.CLINIC_TEST_FRONTEND_URL);
    assert.equal(origin.hostname, '127.0.0.1');
    assert.ok(origin.port && !['5173', '8080'].includes(origin.port));
    assert.equal(process.env.CLINIC_TEST_DISPOSABLE, 'yes');
    const { chromium } = require(process.env.CLINIC_TEST_PLAYWRIGHT);
    const browser = await chromium.launch({ executablePath: process.env.CLINIC_TEST_CHROME, headless: true });
    try {
        const context = await browser.newContext({ baseURL: origin.origin, viewport: { width: 1280, height: 900 } });
        const csrf = await (await context.request.get('/api/csrf')).json();
        const login = await context.request.post('/api/login', {
            headers: { 'X-CSRF-TOKEN': csrf.token },
            data: { portal: 'clinic', username: 'owner', password: process.env.CLINIC_TEST_OWNER_PASSWORD },
        });
        assert.equal(login.status(), 200);
        const page = await context.newPage();
        const errors = [];
        page.on('pageerror', error => errors.push(error.message));
        page.on('dialog', dialog => dialog.accept());
        await page.goto('/imports');
        await page.getByRole('heading', { name: 'Previous records import' }).waitFor();
        const file = page.locator('input[type=file]');
        const confirm = page.getByRole('button', { name: 'Confirm import' });
        const csv = 'name,birth_date,mobile,condition_name,consent,consent_date\r\n'
            + '"Fictional ""CSV"", Browser Patient",1999-05-14,09171230045,"Fictional condition",true,2024-04-12\r\n'
            + 'Fictional Rejected,1999-05-14,09171230046,Fictional,false,2024-04-12';
        const select = buffer => file.setInputFiles({ name: 'fictional-patients.csv', mimeType: 'text/csv', buffer: Buffer.from(buffer) });
        await select(csv.replace('Fictional Rejected', 'Fiction"al Rejected'));
        await page.getByText('malformed CSV quote', { exact: false }).waitFor();
        assert.ok(await confirm.isDisabled());
        await select(csv);
        await page.getByText('1 candidates ready for server validation', { exact: false }).waitFor();
        await page.getByText('Row 3: Privacy consent is required', { exact: false }).waitFor();
        await page.getByRole('cell', { name: 'Fictional "CSV", Browser Patient' }).waitFor();
        await confirm.click();
        await page.getByText('1 records saved; 0 rejected by server.').waitFor();
        await select(csv);
        await page.getByText('possible duplicate', { exact: false }).waitFor();
        assert.ok(await confirm.isDisabled());
        await page.goto('/patients');
        const importedPatient = page.getByRole('row').filter({ hasText: 'Fictional "CSV", Browser Patient' });
        await importedPatient.waitFor();
        await page.getByLabel('Start date').fill('1999-05-14');
        await page.getByLabel('End date').fill('1999-05-14');
        await importedPatient.waitFor();
        await page.reload();
        await importedPatient.waitFor();
        await page.goto('/appointments');
        await page.getByRole('button', { name: /create appointment/i }).click();
        const picker = page.getByRole('combobox', { name: /patient/i });
        await picker.fill('Fictional "CSV"');
        await page.getByRole('option', { name: /Browser Patient/ }).waitFor();
        await page.goto('/reports');
        await page.getByLabel('From date').fill('2024-04-01');
        await page.getByLabel('To date').fill('2024-04-30');
        const report = page.getByRole('region', { name: 'Financial summary' });
        await report.getByText('₱1,000.00', { exact: true }).waitFor();
        await report.getByText('₱200.00', { exact: true }).waitFor();
        await report.getByText('₱800.00', { exact: true }).waitFor();
        assert.deepEqual(errors, []);
        console.log('PASS: CSV validation and confirmation, duplicate preview, patient records after reload, appointment picker, and historical report totals.');
    } finally {
        await browser.close();
    }
}
verify().catch(error => { console.error(error); process.exitCode = 1; });
