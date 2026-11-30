const assert = require('node:assert/strict');
const { randomUUID } = require('node:crypto');
const { readFile } = require('node:fs/promises');

async function verify() {
    const url = new URL(process.env.CLINIC_TEST_FRONTEND_URL);
    assert.equal(url.hostname, '127.0.0.1');
    assert.ok(url.port && !['5173', '8080'].includes(url.port));
    const { chromium } = require(process.env.CLINIC_TEST_PLAYWRIGHT);
    const browser = await chromium.launch({ executablePath: process.env.CLINIC_TEST_CHROME, headless: true });
    const tag = randomUUID().slice(0, 8);
    const password = 'Fictional expense QA password!';
    const expenses = '/records/expenses', categories = '/records/categories', recurring = '/records/recurring';
    const date = '2025-11-28';
    const dialog = page => page.getByRole('dialog');
    const row = (page, id) => page.getByRole('row').filter({ has: page.getByRole('cell', { name: '#' + id, exact: true }) });
    const pageErrors = [];

    async function session() {
        const context = await browser.newContext({ baseURL: url.origin });
        const page = await context.newPage();
        page.setDefaultTimeout(12000);
        page.on('pageerror', error => pageErrors.push(error.message));
        page.on('console', message => {
            if (message.type() !== 'error') return;
            const location = message.location().url;
            if (location && new URL(location).pathname === '/favicon.ico' && message.text().includes('404')) return;
            pageErrors.push(`${message.text()} ${location}`);
        });
        return { context, page };
    }

    async function request(session, path, method = 'GET', data, multipart) {
        const headers = method === 'GET' ? {} : {
            'X-CSRF-TOKEN': (await (await session.context.request.get('/api/csrf')).json()).token,
        };
        return session.context.request.fetch('/api' + path, { method, headers, data, multipart });
    }

    async function api(session, path, method = 'GET', data, expected = 200) {
        const response = await request(session, path, method, data);
        assert.equal(response.status(), expected, path + ': ' + await response.text());
        return response.json();
    }

    const filePart = (name, mimeType, buffer) => ({ name, mimeType, buffer });
    const multipart = (record, receipt) => ({ record: filePart('record.json', 'application/json', Buffer.from(JSON.stringify(record))), receipt });
    const receiptPath = id => `${expenses}/${id}/receipt`;

    async function pickCategory(page, name) {
        const input = dialog(page).getByRole('combobox', { name: 'Category' });
        await input.fill(name.slice(0, 7).toUpperCase());
        await dialog(page).getByRole('option', { name, exact: true }).click();
        assert.equal(await input.inputValue(), name);
    }

    async function close(page) {
        await dialog(page).getByRole('button', { name: 'Close', exact: true }).click();
    }

    try {
        const owner = await session(), staff = await session(), patient = await session();
        const { page } = owner;
        await api(owner, '/login', 'POST', { portal: 'clinic', username: 'owner', password: process.env.CLINIC_TEST_OWNER_PASSWORD });
        const policy = await api(owner, '/permissions/staff');
        await api(owner, '/permissions/staff', 'PUT', { ...policy, expenses: 'edit', categories: 'view', recurring: 'view' });
        await api(owner, '/records/users', 'POST', { username: 'qa-expense-' + tag, name: 'Fictional Staff', role: 'STAFF', active: true, password });
        await api(staff, '/login', 'POST', { portal: 'clinic', username: 'qa-expense-' + tag, password });
        await api(patient, '/register', 'POST', { portal: 'patient', username: 'Expense QA ' + tag, name: 'Expense QA ' + tag,
            password, confirmPassword: password, birth_date: '1996-10-05', mobile: '09170019341', consent: true, condition_name: 'Fictional' });
        const catalog = await api(owner, categories);
        assert.equal(catalog.length, 13);
        const utilities = catalog.find(item => item.name === 'Utilities');
        const testCategory = 'Clinic Renovation ' + tag;
        const original = { payee: 'Fictional supplier ' + tag, description: 'Fictional fixture supplies', amount: '125.75',
            transaction_date: date, category_id: utilities.id, payment_method: 'GCash', reference_no: 'QA-REF-' + tag };
        const assetPage = await browser.newPage();
        await assetPage.setContent('<h1>Fictional test receipt</h1><p>Expense attachment fixture</p>');
        const pdf = filePart('fictional.pdf', 'application/pdf', await assetPage.pdf());
        async function snapshot(type) {
            const encoded = await assetPage.evaluate(type => {
                const canvas = document.createElement('canvas');
                canvas.width = 60;
                canvas.height = 90;
                const paint = canvas.getContext('2d');
                paint.fillStyle = '#abcd90';
                paint.fillRect(0, 0, 60, 90);
                return canvas.toDataURL(type).split(',')[1];
            }, type);
            return Buffer.from(encoded, 'base64');
        }
        const png = filePart('fictional.png', 'image/png', await snapshot('image/png'));
        const jpeg = filePart('fictional.jpeg', 'image/jpeg', await snapshot('image/jpeg'));
        await assetPage.close();

        await page.goto('/expenses');
        await page.getByRole('heading', { name: 'No expenses recorded yet' }).waitFor();
        assert.equal(await page.getByRole('button', { name: 'Record Expense', exact: true }).count(), 1);
        assert.equal(await page.getByRole('button', { name: 'Date range' }).locator('span').first().innerText(), 'All Dates');
        assert.equal(await page.getByLabel('Start date').count(), 0);
        await page.getByRole('button', { name: 'Record Expense', exact: true }).click();
        await pickCategory(page, 'Utilities');
        const overlay = dialog(page);
        await overlay.getByLabel(/Payee/).fill(original.payee);
        await overlay.getByLabel('Description', { exact: true }).fill(original.description);
        await overlay.getByLabel(/Amount \(PHP\)/).fill('0.00');
        await overlay.getByLabel(/Expense Date/).fill(date);
        await overlay.getByRole('combobox', { name: 'Payment Method' }).selectOption('GCash');
        await overlay.getByLabel('Reference Number').fill(original.reference_no);
        await overlay.getByRole('button', { name: 'Save Expense' }).click();
        await overlay.getByRole('alert').filter({ hasText: 'Please enter a valid expense amount greater than ₱0.00.' }).waitFor();
        const amount = overlay.getByLabel(/Amount \(PHP\)/);
        for (const [typed, formatted] of [
            ['500', '500.00'], ['500.5', '500.50'], ['1,500', '1,500.00'], ['12,500.75', '12,500.75'],
        ]) {
            await amount.fill(typed);
            await amount.evaluate(input => input.blur());
            assert.equal(await amount.inputValue(), formatted);
        }
        await overlay.getByLabel(/Amount \(PHP\)/).fill(original.amount);
        await amount.evaluate(input => input.blur());
        await overlay.locator('input[type=file]').setInputFiles(png);
        await overlay.getByRole('img', { name: 'Selected receipt preview' }).waitFor();
        await overlay.getByRole('button', { name: /Add category/i }).click();
        await overlay.getByLabel(/Category Name/).fill(testCategory);
        await overlay.getByRole('button', { name: 'Save Category' }).click();
        await overlay.getByRole('heading', { name: 'Record Expense' }).waitFor();
        assert.equal(await overlay.getByRole('combobox', { name: 'Category' }).inputValue(), testCategory);
        assert.equal(await overlay.getByLabel(/Payee/).inputValue(), original.payee);
        assert.equal(await overlay.getByLabel(/Amount \(PHP\)/).inputValue(), original.amount);
        assert.equal(await overlay.getByLabel(/Expense Date/).inputValue(), date);
        assert.equal(await overlay.getByLabel('Description', { exact: true }).inputValue(), original.description);
        await overlay.getByText(png.name, { exact: true }).waitFor();
        await overlay.getByRole('button', { name: 'Save Expense' }).evaluate(button => { button.click(); button.click(); });
        await page.getByRole('status').filter({ hasText: 'Expense recorded successfully.' }).waitFor();
        const saved = await api(owner, expenses);
        assert.equal(saved.length, 1);
        const [expense] = saved;
        assert.equal(expense.receipt_type, 'image/png');
        assert.equal(expense.amount, 125.75);
        const category = await api(owner, categories);
        const categoryId = category.find(row => row.name === testCategory).id;
        assert.equal(expense.category_id, categoryId);
        await api(owner, categories, 'POST', { name: '  ' + testCategory.toUpperCase() + ' ' }, 409);
        await api(staff, categories, 'POST', { name: 'Forbidden ' + tag }, 403);

        await page.getByRole('textbox', { name: 'Search expenses' }).fill(original.reference_no);
        await page.getByRole('combobox', { name: 'Expense category' }).selectOption(String(categoryId));
        await page.getByRole('button', { name: 'Date range' }).click();
        const dateRange = page.getByRole('dialog', { name: 'Select expense date range' });
        await dateRange.getByLabel('Start date').fill(date);
        await dateRange.getByLabel('End date').fill(date);
        await dateRange.getByLabel('End date').fill('2025-11-27');
        await dateRange.getByText('The start date must be on or before the end date.').waitFor();
        assert.equal(await dateRange.getByLabel('End date').inputValue(), date);
        assert.ok((await page.getByRole('button', { name: 'Date range' }).locator('span').first().innerText())
            .includes('Nov 28, 2025'));
        await dateRange.getByRole('button', { name: 'Done' }).click();
        await row(page, expense.id).getByRole('button', { name: 'View Receipt' }).click();
        assert.equal(await overlay.getByRole('img', { name: 'Expense receipt preview' })
            .evaluate(async image => { await image.decode(); return image.naturalHeight; }), 90);
        await close(page);
        await page.getByRole('button', { name: 'Date range' }).click();
        await page.getByRole('dialog', { name: 'Select expense date range' }).getByRole('button', { name: 'Clear range' }).click();
        assert.equal(await page.getByRole('button', { name: 'Date range' }).locator('span').first().innerText(), 'All Dates');
        await row(page, expense.id).waitFor();
        await row(page, expense.id).getByRole('button', { name: 'Edit', exact: true }).click();
        await overlay.locator('input[type=file]').setInputFiles(pdf);
        await overlay.getByRole('button', { name: 'Save Expense' }).click();
        await page.getByRole('status').filter({ hasText: 'Expense updated.' }).waitFor();
        await row(page, expense.id).getByRole('button', { name: 'View Receipt' }).click();
        await overlay.getByRole('link', { name: 'Open PDF' }).waitFor();
        const event = page.waitForEvent('download');
        await overlay.getByRole('link', { name: 'Download receipt' }).click();
        const download = await event;
        assert.deepEqual(await readFile(await download.path()), pdf.buffer);
        assert.equal(download.suggestedFilename(), pdf.name);
        await close(page);
        assert.equal((await request(patient, receiptPath(expense.id))).status(), 403);
        await api(patient, expenses, 'GET', undefined, 403);
        const staffReceipt = await request(staff, receiptPath(expense.id));
        assert.equal(staffReceipt.headers()['content-type'], 'application/pdf');
        assert.equal(staffReceipt.headers()['x-content-type-options'], 'nosniff');
        assert.deepEqual(await staffReceipt.body(), pdf.buffer);

        await page.reload();
        await row(page, expense.id).getByRole('button', { name: 'Edit', exact: true }).click();
        await overlay.getByRole('button', { name: 'Remove attachment', exact: true }).click();
        await overlay.getByRole('button', { name: 'Save Expense' }).click();
        await page.getByRole('status').filter({ hasText: 'Expense updated.' }).waitFor();
        assert.equal((await request(owner, receiptPath(expense.id))).status(), 404);
        const newImage = await request(owner, expenses, 'POST', undefined, multipart({ ...original, request_id: randomUUID() }, jpeg));
        assert.equal(newImage.status(), 200, await newImage.text());
        const jpegId = (await newImage.json()).id;
        const downloadedJpeg = await request(owner, receiptPath(jpegId));
        assert.deepEqual(await downloadedJpeg.body(), jpeg.buffer);
        const badFile = await request(owner, expenses, 'POST', undefined,
            multipart({ ...original, request_id: randomUUID() }, filePart('disguised.pdf', 'application/pdf', Buffer.from('<script></script>'))));
        assert.equal(badFile.status(), 400);
        assert.equal((await api(owner, expenses)).length, 2);
        const legacy = await api(owner, expenses, 'POST', { ...original, amount: '19.00', receipt_name: 'legacy.pdf' });
        await page.reload();
        await row(page, legacy.id).getByRole('button', { name: 'View', exact: true }).click();
        await overlay.getByText(/legacy filename reference/).waitFor();
        assert.equal(await overlay.getByRole('link', { name: 'Download receipt' }).count(), 0);

        const schedule = await api(owner, recurring, 'POST', { category_id: utilities.id, description: 'Fictional monthly bill',
            amount: '33.25', next_due: date, frequency: 'Monthly' });
        assert.equal((await api(owner, expenses)).length, 3);
        await page.goto('/recurring');
        await page.getByRole('heading', { name: 'Recurring expenses', exact: true }).waitFor();
        const scheduleRow = page.getByRole('row').filter({ hasText: 'Fictional monthly bill' });
        await scheduleRow.getByRole('button', { name: 'Edit', exact: true }).click();
        await dialog(page).getByLabel(/Notes/).fill('Utility renewal details');
        await dialog(page).getByRole('button', { name: 'Save changes' }).click();
        await page.getByRole('status').filter({ hasText: 'Recurring schedule updated.' }).waitFor();
        await scheduleRow.getByRole('link', { name: 'Record due' }).click();
        await overlay.getByText('Recurring occurrence due Nov 28, 2025').waitFor();
        await page.waitForFunction(() => document.querySelector('[placeholder="Select expense category..."]')?.value === 'Utilities');
        assert.equal(await overlay.getByRole('combobox', { name: 'Category' }).inputValue(), 'Utilities');
        assert.equal(await overlay.getByLabel('Description', { exact: true }).inputValue(), 'Fictional monthly bill');
        await overlay.getByLabel(/Expense Date/).fill(date);
        await overlay.getByLabel(/Payee/).fill('Utility provider');
        await overlay.getByRole('button', { name: 'Save Expense' }).click();
        await page.getByRole('status').filter({ hasText: 'Expense recorded successfully.' }).waitFor();
        const linkedExpense = (await api(owner, expenses)).find(row => row.recurring_id === schedule.id);
        assert.ok(linkedExpense);
        assert.equal(linkedExpense.notes, 'Utility renewal details');
        const duplicate = { ...original, recurring_id: schedule.id, recurring_due_date: date, request_id: randomUUID() };
        await api(owner, expenses, 'POST', duplicate, 409);
        await api(staff, expenses, 'POST', duplicate, 403);
        assert.equal((await api(owner, recurring)).find(row => row.id === schedule.id).next_due, '2025-12-28');
        assert.equal((await api(owner, expenses)).filter(row => row.recurring_id === schedule.id).length, 1);
        await api(owner, `${expenses}/${linkedExpense.id}`, 'DELETE', undefined, 409);
        await page.goto('/recurring');
        await page.getByRole('heading', { name: 'Recurring expenses', exact: true }).waitFor();
        await scheduleRow.getByRole('button', { name: 'Pause', exact: true }).click();
        await scheduleRow.getByText('Inactive').waitFor();
        await scheduleRow.getByRole('button', { name: 'Resume', exact: true }).click();
        await scheduleRow.getByText('Upcoming').waitFor();
        const archiveDialog = page.waitForEvent('dialog');
        await scheduleRow.getByRole('button', { name: 'Archive', exact: true }).click();
        await (await archiveDialog).accept();
        await scheduleRow.getByText('Archived').waitFor();
        await api(owner, `${recurring}/${schedule.id}`, 'DELETE', undefined, 409);
        const requestId = randomUUID();
        const results = await Promise.all([1, 2].map(() => api(owner, expenses, 'POST', { ...original, request_id: requestId })));
        assert.equal(results[0].id, results[1].id);
        await api(owner, expenses, 'POST', { ...original, amount: '99.00', request_id: requestId }, 409);

        const renamed = 'Updated ' + testCategory;
        await page.goto('/categories');
        await page.getByRole('heading', { name: 'Expense categories', exact: true }).waitFor();
        const categoryRow = name => page.getByRole('row').filter({
            has: page.getByRole('cell', { name, exact: true }),
        });
        const unusedCategory = 'Unused Clinic Category ' + tag;
        await page.getByRole('button', { name: '+ Add category', exact: true }).click();
        await dialog(page).getByLabel('Category name').fill(unusedCategory);
        const addStatus = dialog(page).getByLabel('Status', { exact: true });
        assert.deepEqual(await addStatus.locator('option').allTextContents(),
            ['Active', 'Overdue', 'Due Soon', 'Upcoming', 'Inactive', 'Ended', 'Archived']);
        assert.equal(await addStatus.inputValue(), 'Active');
        await dialog(page).getByRole('button', { name: 'Save category', exact: true }).click();
        await page.getByRole('status').filter({ hasText: 'Category added.' }).waitFor();
        assert.equal((await api(owner, categories)).find(category => category.name === unusedCategory).status, 'Active');
        await categoryRow(unusedCategory).getByRole('button', { name: `More actions for ${unusedCategory}` }).click();
        await page.getByRole('menuitem', { name: 'Delete', exact: true }).click();
        await dialog(page).getByRole('button', { name: 'Delete category', exact: true }).click();
        await page.getByRole('status').filter({ hasText: 'Category deleted.' }).waitFor();
        assert.equal((await api(owner, categories)).some(category => category.name === unusedCategory), false);
        await categoryRow(testCategory).getByRole('button', { name: `More actions for ${testCategory}` }).click();
        await page.getByRole('menuitem', { name: 'Edit', exact: true }).click();
        await dialog(page).getByLabel('Category name').fill(renamed);
        const editStatus = dialog(page).getByLabel('Status', { exact: true });
        assert.deepEqual(await editStatus.locator('option').allTextContents(),
            ['Active', 'Overdue', 'Due Soon', 'Upcoming', 'Inactive', 'Ended', 'Archived']);
        assert.equal(await editStatus.inputValue(), 'Active');
        await editStatus.selectOption('Overdue');
        await dialog(page).getByRole('button', { name: 'Save category', exact: true }).click();
        await page.getByRole('status').filter({ hasText: 'Category updated.' }).waitFor();
        assert.equal((await api(owner, categories)).find(category => category.name === renamed).status, 'Overdue');
        await categoryRow(renamed).getByText('Overdue', { exact: true }).waitFor();
        await categoryRow(renamed).getByRole('button', { name: `More actions for ${renamed}` }).click();
        assert.equal(await page.getByRole('menuitem', { name: 'Delete', exact: true }).count(), 0);
        await page.getByRole('menuitem', { name: 'Activate', exact: true }).click();
        await page.getByRole('status').filter({ hasText: 'Category activated.' }).waitFor();
        await categoryRow(renamed).getByText('Active', { exact: true }).waitFor();
        await categoryRow(renamed).getByRole('button', { name: `More actions for ${renamed}` }).click();
        await page.getByRole('menuitem', { name: 'Deactivate', exact: true }).click();
        await page.getByRole('status').filter({ hasText: 'Category deactivated.' }).waitFor();
        await categoryRow(renamed).getByText('Inactive', { exact: true }).waitFor();
        await api(owner, categories + '/' + categoryId, 'DELETE', undefined, 409);
        await api(owner, expenses, 'POST', { ...original, category_id: categoryId }, 400);
        await page.goto('/expenses');
        await page.reload();
        await row(page, expense.id).getByRole('cell', { name: renamed, exact: true }).waitFor();
        await page.getByRole('button', { name: /Record Expense/i }).click();
        await overlay.getByRole('combobox', { name: 'Category' }).fill(renamed);
        await overlay.getByText('No matching expense categories.').waitFor();
        await close(page);

        await staff.page.setViewportSize({ width: 390, height: 800 });
        await staff.page.goto('/expenses');
        await staff.page.getByRole('button', { name: /Record Expense/i }).click();
        await pickCategory(staff.page, 'Utilities');
        assert.equal(await dialog(staff.page).getByRole('button', { name: /Add category/i }).count(), 0);
        assert.ok(await dialog(staff.page).evaluate(node => node.scrollHeight > node.clientHeight && node.getBoundingClientRect().width <= innerWidth));
        await staff.page.goto('/categories');
        await staff.page.getByRole('heading', { name: 'Expense categories', exact: true }).waitFor();
        assert.equal(await staff.page.getByRole('button', { name: '+ Add category', exact: true }).count(), 0);
        assert.equal(await staff.page.getByRole('button', { name: 'Edit', exact: true }).count(), 0);
        assert.equal(await staff.page.getByRole('button', { name: 'Deactivate', exact: true }).count(), 0);
        assert.ok(await staff.page.locator('.category-table-wrap').evaluate(node =>
            node.scrollWidth > node.clientWidth && node.getBoundingClientRect().width <= innerWidth));

        await page.goto('/reports');
        await page.getByLabel('From date', { exact: true }).fill(date);
        await page.getByLabel('To date', { exact: true }).fill(date);
        await page.getByLabel('Report type', { exact: true }).selectOption('expenses');
        await page.getByLabel('Filter expense category').selectOption(String(categoryId));
        await page.getByRole('row').filter({ hasText: renamed }).getByRole('cell', { name: '₱125.75', exact: true }).waitFor();
        const reportEvent = page.waitForEvent('download');
        await page.getByRole('button', { name: 'Export Excel' }).click();
        const report = await reportEvent;
        if (process.env.CLINIC_TEST_EXPENSE_XLSX) await report.saveAs(process.env.CLINIC_TEST_EXPENSE_XLSX);
        await page.getByLabel('Report type', { exact: true }).selectOption('net');
        await page.locator('.report-net-card').getByText('-₱429.50', { exact: true }).waitFor();
        assert.deepEqual(pageErrors, []);
        await api(owner, '/permissions/staff', 'PUT', policy);
        console.log('PASS: Chrome defaults, quick add and draft retention, category workspace edits/status, receipt preview/download/removal, permissions, recurring posting, inactive history, exact reports and Excel export.');
    } finally { await browser.close(); }
}

verify().catch(error => { console.error(error); process.exitCode = 1; });
