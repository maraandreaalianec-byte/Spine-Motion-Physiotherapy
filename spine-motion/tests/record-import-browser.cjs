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
        for (const type of ['patients', 'appointments', 'notes', 'bills', 'payments', 'expenses']) {
            await page.getByLabel('Record type').selectOption(type);
            const download = page.waitForEvent('download');
            await page.getByRole('button', { name: 'Download CSV Template' }).click();
            const template = await download;
            assert.equal(template.suggestedFilename(), type + '-template.csv');
            const normalize = text => text.replace(/^\uFEFF/, '').trimEnd();
            assert.equal(normalize(await readFile(await template.path(), 'utf8')),
                normalize(await readFile(path.join(__dirname, '../docs/import-templates', template.suggestedFilename()), 'utf8')));
        }
        await page.getByLabel('Record type').selectOption('patients');
        await select(csv.replace('Fictional Rejected', 'Fiction"al Rejected'));
        await page.getByText('malformed CSV quote', { exact: false }).waitFor();
        assert.ok(await confirm.isDisabled());
        await select(csv + ',rejected');
        await validate.click();
        await page.getByText('Privacy consent is required', { exact: false }).waitFor();
        assert.ok(await confirm.isDisabled());
        const validationDownload = page.waitForEvent('download');
        await page.getByRole('button', { name: 'Download Result Report' }).click();
        const validationCsv = await readFile(await (await validationDownload).path(), 'utf8');
        assert.match(validationCsv, /Privacy consent is required/);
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
        const [clinicYear, clinicMonth] = new Intl.DateTimeFormat('en-CA', {
            timeZone: 'Asia/Manila', year: 'numeric', month: '2-digit', day: '2-digit',
        }).format(new Date()).split('-').map(Number);
        const visitDate = new Date(Date.UTC(clinicYear, clinicMonth - 2, 11)).toISOString().slice(0, 10);
        await page.getByLabel('Record type').selectOption('appointments');
        assert.equal(await file.inputValue(), '');
        await select('patient_id,service_id,visit_date,visit_time,status,visit_type,source_id\n'
            + `patient-001,s-009,${visitDate},09:30,Completed,In clinic,visit-003`);
        await validate.click();
        await page.getByText('1 with unresolved references', { exact: false }).waitFor();
        await page.getByRole('button', { name: 'Map Reference', exact: true }).click();
        const mapper = page.getByRole('dialog', { name: 'Map Database Reference' });
        await mapper.getByRole('checkbox', { name: /Apply this choice to all rows/ }).check();
        let respond;
        const delayed = new Promise(resolve => { respond = resolve; });
        await page.route('**/api/imports/reference-options/services?*', route =>
            new URL(route.request().url()).searchParams.get('q') === serviceName ? delayed.then(() => route.continue()) : route.continue());
        const serviceSearch = mapper.getByRole('combobox', { name: 'Search services' });
        await serviceSearch.fill(serviceName);
        await mapper.getByText('Loading choices…', { exact: true }).waitFor();
        assert.equal(await mapper.getByText('No eligible records match this search.').count(), 0);
        respond();
        await mapper.getByRole('option', { name: new RegExp(serviceName) }).click();
        await page.getByText('1 ready to import', { exact: false }).waitFor();
        await confirm.click();
        await modal.getByRole('button', { name: 'Import Records', exact: true }).click();
        await page.getByText('1 record saved.', { exact: false }).waitFor();
        const mappingDownload = page.waitForEvent('download');
        await page.getByRole('button', { name: 'Export ID Mappings' }).click();
        const mappingFile = await mappingDownload;
        assert.equal(mappingFile.suggestedFilename(), 'browser-qa-' + suffix + '-clinic-mappings.json');
        const exported = JSON.parse(await readFile(await mappingFile.path(), 'utf8'));
        assert.equal(exported.source, 'browser-qa-' + suffix);
        for (const [recordType, external] of [['patients', 'patient-001'], ['appointments', 'visit-003'], ['services', 's-009']]) {
            assert.ok(exported.mappings.some(row => row.record_type === recordType && row.source_id === external
                && /^[1-9]\d*$/.test(row.record_id)));
        }

        const referenceDownload = page.waitForEvent('download');
        await page.getByRole('button', { name: 'Download Reference List' }).click();
        const referenceCsv = await referenceDownload;
        assert.equal(referenceCsv.suggestedFilename(), 'patients-reference-list.csv');
        assert.match(await readFile(await referenceCsv.path(), 'utf8'), /"id","label"/);

        await select('patient_name,service_name,visit_date,visit_time,status,visit_type\n'
            + `"Fictional ""CSV"",   Browser Patient ${suffix}",${serviceName},2023-08-12,13:30,Completed,In clinic\n`
            + 'Unknown Patient,Unknown Service,2023-08-12,15:30,Completed,In clinic');
        await validate.click();
        await page.getByText('1 with unresolved references', { exact: true }).waitFor();
        assert.ok(await confirm.isDisabled());
        const statusFilter = page.getByLabel('Filter validation results');
        await statusFilter.selectOption('ready');
        assert.equal(await page.locator('.import-preview tbody tr').count(), 1);
        await page.getByText('1:30 PM', { exact: true }).waitFor();
        await statusFilter.selectOption('mapping');
        await page.getByText(/Patient not found.*Import or register/).waitFor();
        await page.getByRole('button', { name: 'Map Reference', exact: true }).first().click();
        await page.route('**/api/imports/reference-options/patients?*', route => route.fulfill({ status: 503,
            contentType: 'application/json', body: JSON.stringify({ message: 'Reference lookup temporarily unavailable.' }) }));
        await mapper.getByRole('combobox', { name: 'Search patients' }).fill('unavailable');
        await mapper.getByRole('alert').filter({ hasText: 'Reference lookup temporarily unavailable.' }).waitFor();
        assert.equal(await mapper.getByText('No eligible records match this search.').count(), 0);
        await mapper.getByRole('button', { name: 'Cancel', exact: true }).click();
        await page.unroute('**/api/imports/reference-options/patients?*');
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
        console.log('PASS: CSV validation and confirmation, duplicate preview, patient records after reload, appointment picker, and historical report totals.');
    } finally {
        await browser.close();
    }
}
verify().catch(error => { console.error(error); process.exitCode = 1; });
