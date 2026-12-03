const assert = require('node:assert/strict');
const { randomBytes } = require('node:crypto');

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
        const suffix = randomBytes(4).toString('hex');
        const patientName = 'Fictional "CSV", Browser Patient ' + suffix;
        await page.goto('/imports');
        await page.getByRole('heading', { name: 'Previous records import' }).waitFor();
        const file = page.locator('input[type=file]');
        const confirm = page.getByRole('button', { name: 'Confirm import' });
        const validate = page.getByRole('button', { name: 'Validate CSV', exact: true });
        const header = 'name,birth_date,mobile,condition_name,consent,consent_date,source_id\r\n';
        const patientRow = `"Fictional ""CSV"", Browser Patient ${suffix}",1999-05-14,09171230045,"Fictional condition",true,2024-04-12,patient-001\r\n`;
        const csv = header + patientRow
            + 'Fictional Rejected,1999-05-14,09171230046,Fictional,false,2024-04-12';
        const select = buffer => file.setInputFiles({ name: 'fictional-patients.csv', mimeType: 'text/csv', buffer: Buffer.from(buffer) });
        await page.getByLabel('Source name').fill('browser-qa-' + suffix);
        await page.getByRole('button', { name: 'Download CSV Template' }).waitFor();
        const download = page.waitForEvent('download');
        await page.getByRole('button', { name: 'Download CSV Template' }).click();
        assert.equal((await download).suggestedFilename(), 'patients-template.csv');
        await select(csv.replace('Fictional Rejected', 'Fiction"al Rejected'));
        await page.getByText('malformed CSV quote', { exact: false }).waitFor();
        assert.ok(await confirm.isDisabled());
        await select(csv + ',rejected');
        await validate.click();
        await page.getByText('Privacy consent is required', { exact: false }).waitFor();
        assert.ok(await confirm.isDisabled());
        await select(header + patientRow);
        await page.getByText(patientName, { exact: true }).waitFor();
        await validate.click();
        await page.getByText('1 ready to import', { exact: false }).waitFor();
        await confirm.click();
        const modal = page.getByRole('dialog', { name: 'Confirm CSV Import' });
        await modal.getByRole('button', { name: 'Cancel', exact: true }).click();
        const patientsBefore = await (await context.request.get('/api/records/patients')).json();
        assert.ok(!patientsBefore.some(patient => patient.name === patientName));
        await confirm.click();
        await modal.getByRole('button', { name: 'Import Records', exact: true }).click();
        await page.getByText('1 record saved.', { exact: false }).waitFor();
        await page.getByText('Temporary patient credentials', { exact: true }).waitFor();
        await select(header + patientRow);
        await validate.click();
        await page.getByText('1 duplicates', { exact: false }).waitFor();
        assert.ok(await confirm.isDisabled());
        const updatedCsrf = (await (await context.request.get('/api/csrf')).json()).token;
        const serviceName = 'Browser QA Service ' + suffix;
        const service = await (await context.request.post('/api/records/services', {
            headers: { 'X-CSRF-TOKEN': updatedCsrf }, data: { name: serviceName, rate: 900 },
        })).json();
        await page.getByLabel('Record type').selectOption('appointments');
        assert.equal(await file.inputValue(), '');
        await select('patient_id,service_id,visit_date,visit_time,status,visit_type,source_id\n'
            + 'patient-001,s-009,2023-08-11,09:30,Completed,In clinic,visit-003');
        await validate.click();
        await page.getByText('1 with unresolved references', { exact: false }).waitFor();
        await page.getByRole('button', { name: 'Map Reference', exact: true }).click();
        const mapper = page.getByRole('dialog', { name: 'Map Database Reference' });
        await mapper.getByRole('textbox').fill(serviceName);
        await mapper.getByRole('button', { name: 'Search', exact: true }).click();
        await mapper.getByRole('button', { name: 'Use #' + service.id }).click();
        await validate.click();
        await page.getByText('1 ready to import', { exact: false }).waitFor();
        await confirm.click();
        await modal.getByRole('button', { name: 'Import Records', exact: true }).click();
        await page.getByText('1 record saved.', { exact: false }).waitFor();
        const mappingDownload = page.waitForEvent('download');
        await page.getByRole('button', { name: 'Export ID Mappings' }).click();
        assert.equal((await mappingDownload).suggestedFilename(), 'browser-qa-' + suffix + '-clinic-mappings.json');
        await page.goto('/patients');
        const importedPatient = page.getByRole('row').filter({ hasText: patientName });
        await importedPatient.waitFor();
        await page.getByLabel('Start date').fill('1999-05-14');
        await page.getByLabel('End date').fill('1999-05-14');
        await importedPatient.waitFor();
        await page.reload();
        await importedPatient.waitFor();
        await page.goto('/appointments');
        await page.getByRole('button', { name: /create appointment/i }).click();
        const picker = page.getByRole('combobox', { name: /patient/i });
        await picker.fill(patientName);
        await page.getByRole('listbox', { name: /patient/i }).getByRole('option', { name: new RegExp(suffix) }).waitFor();
        await page.goto('/reports');
        await page.getByLabel('From date').fill('2023-03-01');
        await page.getByLabel('To date').fill('2023-03-31');
        const report = page.getByRole('region', { name: 'Financial summary' });
        await report.getByText('₱900.00', { exact: true }).waitFor();
        await report.getByText('₱150.00', { exact: true }).waitFor();
        await report.getByText('₱750.00', { exact: true }).waitFor();
        assert.deepEqual(errors, []);
        console.log('PASS: CSV validation and confirmation, duplicate preview, patient records after reload, appointment picker, and historical report totals.');
    } finally {
        await browser.close();
    }
}
verify().catch(error => { console.error(error); process.exitCode = 1; });
