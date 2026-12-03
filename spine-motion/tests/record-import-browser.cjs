const assert = require('node:assert/strict');
const { randomBytes } = require('node:crypto');
const { readFile } = require('node:fs/promises');
const path = require('node:path');

async function verify() {
    const origin = new URL(process.env.CLINIC_TEST_FRONTEND_URL);
    assert.equal(origin.hostname, '127.0.0.1');
    assert.ok(origin.port && !['5173', '8080'].includes(origin.port));
    assert.equal(process.env.CLINIC_TEST_DISPOSABLE, 'yes');
    const { chromium } = require(process.env.CLINIC_TEST_PLAYWRIGHT);
    const browser = await chromium.launch({ executablePath: process.env.CLINIC_TEST_CHROME, headless: true });
    try {
        const context = await browser.newContext({ baseURL: origin.origin, viewport: { width: 1280, height: 900 } });
        await context.route('https://fonts.googleapis.com/**', route => route.fulfill({ contentType: 'text/css', body: '' }));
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
        assert.equal(await page.getByRole('button', { name: 'Validate CSV' }).count(), 0);
        const file = page.locator('input[type=file]');
        const confirm = page.getByRole('button', { name: 'Confirm import' });
        const header = 'name,birth_date,mobile,condition_name,consent,consent_date,source_id\r\n';
        const patientRow = `"Fictional ""CSV"", Browser Patient ${suffix}","May 14, 1999",09171230045,"Fictional condition",true,"April 12, 2024",patient-001\r\n`;
        const csv = header + patientRow
            + '"Fictional Rejected","May 14, 1999",09171230046,Fictional,false,"April 12, 2024"';
        const select = buffer => file.setInputFiles({ name: 'fictional-patients.csv', mimeType: 'text/csv', buffer: Buffer.from(buffer) });
        await page.getByRole('button', { name: 'Download CSV Template' }).waitFor();
        for (const type of ['patients', 'appointments', 'notes', 'bills', 'payments', 'expenses', 'services', 'categories', 'income']) {
            await page.getByLabel('Record type').selectOption(type);
            const download = page.waitForEvent('download');
            await page.getByRole('button', { name: 'Download CSV Template' }).click();
            const template = await download;
            assert.equal(template.suggestedFilename(), type + '-template.csv');
            const normalize = text => text.replace(/^\uFEFF/, '').trimEnd();
            const downloaded = normalize(await readFile(await template.path(), 'utf8'));
            assert.equal(downloaded,
                normalize(await readFile(path.join(__dirname, '../docs/import-templates', template.suggestedFilename()), 'utf8')));
            if (!['services', 'categories'].includes(type)) assert.match(downloaded, /"December 4, 2026"/);
            if (type === 'appointments') assert.match(downloaded, /,7:30AM,/);
            await page.getByText('External IDs are saved automatically for related imports.', { exact: false }).waitFor();
        }
        await page.getByLabel('Record type').selectOption('categories');
        let failFirstValidation = true;
        await page.route('**/api/imports/patients/validate', route => {
            if (failFirstValidation) {
                failFirstValidation = false;
                return route.fulfill({ status: 503, contentType: 'application/json',
                    body: JSON.stringify({ message: 'Temporary validation outage.' }) });
            }
            return route.continue();
        });
        await select(header + patientRow);
        const typeMismatch = page.getByRole('alert').filter({ hasText: 'contains Patient Records' });
        await typeMismatch.waitFor();
        assert.ok(await confirm.isDisabled());
        await typeMismatch.getByRole('button', { name: 'Switch to Patient Records' }).click();
        const retryValidation = page.getByRole('button', { name: 'Retry validation', exact: true });
        await retryValidation.waitFor();
        await retryValidation.click();
        await page.getByText('1 ready to import', { exact: false }).waitFor();
        await page.unroute('**/api/imports/patients/validate');

        await select(csv.replace('Fictional Rejected', 'Fiction"al Rejected'));
        await page.getByText('malformed CSV quote', { exact: false }).waitFor();
        assert.ok(await confirm.isDisabled());
        await select(csv + ',rejected');
        await page.getByText('Privacy consent is required', { exact: false }).waitFor();
        assert.ok(await confirm.isDisabled());
        const validationDownload = page.waitForEvent('download');
        await page.getByRole('button', { name: 'Download Result Report' }).click();
        const validationCsv = await readFile(await (await validationDownload).path(), 'utf8');
        assert.match(validationCsv, /Privacy consent is required/);
        await select(header + patientRow);
        await page.getByText(patientName, { exact: true }).waitFor();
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
        await page.getByText('1 duplicates', { exact: false }).waitFor();
        assert.ok(await confirm.isDisabled());
        const serviceName = 'Browser QA Service ' + suffix;
        await page.getByLabel('Record type').selectOption('services');
        await select(`name,rate,description,source_id\n${serviceName},900,,s-009`);
        await page.getByText('1 ready to import', { exact: false }).waitFor();
        await confirm.click();
        await page.getByRole('dialog', { name: 'Confirm CSV Import' })
            .getByRole('button', { name: 'Import Records', exact: true }).click();
        await page.getByText('1 record saved.', { exact: false }).waitFor();
        const [clinicYear, clinicMonth] = new Intl.DateTimeFormat('en-CA', {
            timeZone: 'Asia/Manila', year: 'numeric', month: '2-digit', day: '2-digit',
        }).format(new Date()).split('-').map(Number);
        const visitDate = new Date(Date.UTC(clinicYear, clinicMonth - 2, 11));
        const visitDateHuman = new Intl.DateTimeFormat('en-US', {
            timeZone: 'UTC', month: 'long', day: 'numeric', year: 'numeric',
        }).format(visitDate);
        await page.getByLabel('Record type').selectOption('appointments');
        await page.getByRole('alert').filter({ hasText: 'contains Services' }).waitFor();
        assert.notEqual(await file.inputValue(), '');
        await select('patient_id,service_id,visit_date,visit_time,status,visit_type,source_id\n'
            + `patient-001,s-009,"${visitDateHuman}",9:30AM,Completed,In clinic,visit-003`);
        await page.getByText('2 references resolved', { exact: true }).waitFor();
        await page.getByText('1 ready to import', { exact: false }).waitFor();
        await page.getByText(visitDateHuman, { exact: true }).waitFor();
        await page.getByText('9:30AM', { exact: true }).waitFor();
        await confirm.click();
        await modal.getByRole('button', { name: 'Import Records', exact: true }).click();
        await page.getByText('1 record saved.', { exact: false }).waitFor();

        await select('patient_name,service_name,visit_date,visit_time,status,visit_type\n'
            + `"Fictional ""CSV"",   Browser Patient ${suffix}",${serviceName},"August 12, 2023",1:30 PM,Completed,In clinic\n`
            + 'Unknown Patient,Unknown Service,"August 12, 2023",3:30PM,Completed,In clinic');
        await page.getByText('1 need information', { exact: true }).waitFor();
        assert.ok(await confirm.isDisabled());
        const statusFilter = page.getByLabel('Filter validation results');
        await statusFilter.selectOption('ready');
        assert.equal(await page.locator('.import-preview tbody tr').count(), 1);
        await page.getByText('1:30PM', { exact: true }).waitFor();
        await statusFilter.selectOption('mapping');
        await page.getByText(/Patient not found.*Import or register/).waitFor();
        await page.getByText('Correct unresolved IDs or names in the CSV', { exact: false }).waitFor();
        await page.goto('/patients');
        const importedPatient = page.getByRole('row').filter({ hasText: patientName });
        await importedPatient.waitFor();
        await page.getByLabel('Start date').fill('1999-05-14');
        await page.getByLabel('End date').fill('1999-05-14');
        await importedPatient.waitFor();
        await page.reload();
        await importedPatient.waitFor();
        await page.goto('/appointments');
        const calendar = page.getByRole('heading', { name: 'Appointment schedule' }).locator('../..');
        await calendar.getByRole('button', { name: '‹', exact: true }).click();
        await calendar.getByRole('button', { name: new RegExp(`9:30 AM.*${serviceName}.*Completed`) }).waitFor();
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
        console.log('PASS: automatic validation and retry, confirmation, duplicate preview, patient records after reload, appointment picker, and historical report totals.');
    } finally {
        await browser.close();
    }
}
verify().catch(error => { console.error(error); process.exitCode = 1; });
