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
    let expenseOverlayReference;
    let expenseMobileOverlayReference;
    let expenseFocusReference;
    let expenseInvalidAmountReference;

    async function session() {
        const context = await browser.newContext({ baseURL: url.origin });
        // Use the declared local fallback stack in this offline browser fixture.
        // Remote font stalls must not delay navigation or change overlay comparisons between reloads.
        await context.route('https://fonts.googleapis.com/**', route => route.fulfill({
            contentType: 'text/css', body: '',
        }));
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

    async function captureOverlayStyles(page, selectors) {
        await page.mouse.move(0, 0);
        await page.locator('.modal.expense-modal').evaluate(async modal => {
            if (modal.contains(document.activeElement)) document.activeElement.blur();
            // Compare the settled controls with the pointer and keyboard focus clear of both overlays.
            await document.fonts.ready;
            void modal.offsetWidth;
            await Promise.allSettled(modal.getAnimations({ subtree: true })
                .filter(animation => animation instanceof CSSTransition).map(animation => animation.finished));
        });
        return page.locator('.modal.expense-modal').evaluate((modal, targets) => {
            const properties = [
                'fontFamily', 'fontSize', 'fontWeight', 'lineHeight', 'letterSpacing', 'color',
                'backgroundColor', 'textAlign', 'borderTopWidth', 'borderTopStyle', 'borderTopColor',
                'borderRightWidth', 'borderRightStyle', 'borderRightColor', 'borderBottomWidth',
                'borderBottomStyle', 'borderBottomColor', 'borderLeftWidth', 'borderLeftStyle',
                'borderLeftColor', 'borderRadius', 'borderTopLeftRadius', 'borderTopRightRadius',
                'borderBottomRightRadius', 'borderBottomLeftRadius', 'paddingTop', 'paddingRight',
                'paddingBottom', 'paddingLeft', 'boxSizing', 'minHeight', 'height', 'boxShadow',
                'transitionProperty', 'transitionDuration', 'visibility', 'overflowX', 'overflowY', 'width',
                'position', 'top', 'right', 'bottom', 'left', 'transform', 'opacity', 'appearance',
                'display', 'filter', 'marginTop', 'marginRight', 'marginBottom', 'marginLeft',
            ];
            const read = target => {
                const selector = typeof target === 'string' ? target : target.selector;
                const pseudo = typeof target === 'string' ? undefined : target.pseudo;
                const element = selector === '$modal' ? modal : modal.querySelector(selector);
                if (!element) throw new Error('Missing overlay style target: ' + selector);
                const style = getComputedStyle(element, pseudo);
                const rect = element.getBoundingClientRect();
                return {
                    style: Object.fromEntries(properties.map(property => [property, style[property]])),
                    rect: { x: rect.x, y: rect.y, width: rect.width, height: rect.height },
                };
            };
            return Object.fromEntries(Object.entries(targets).map(([name, target]) => [name, read(target)]));
        }, selectors);
    }

    async function captureFocusedControlStyles(page, selector) {
        return page.locator('.modal.expense-modal').locator(selector).evaluate(async element => {
            element.focus();
            void element.offsetWidth;
            await Promise.allSettled(element.getAnimations()
                .filter(animation => animation instanceof CSSTransition).map(animation => animation.finished));
            const style = getComputedStyle(element);
            const result = { borderColor: style.borderColor, boxShadow: style.boxShadow };
            element.blur();
            return result;
        });
    }

    async function captureInvalidAmountStyles(modal, alert) {
        await alert.waitFor();
        const control = await modal.locator('input[aria-invalid="true"]').evaluate(async input => {
            // Refocusing the recurring amount clears its feedback for the next edit.
            input.blur();
            void input.offsetWidth;
            await Promise.allSettled(input.getAnimations()
                .filter(animation => animation instanceof CSSTransition).map(animation => animation.finished));
            return {
                borderColor: getComputedStyle(input).borderColor,
                boxShadow: getComputedStyle(input).boxShadow,
            };
        });
        return { ...control, messageColor: await alert.evaluate(element => getComputedStyle(element).color) };
    }

    function assertStyleMatches(actual, reference, name, properties) {
        for (const property of properties) {
            assert.equal(actual.style[property], reference.style[property], `${name} ${property}`);
        }
    }

    async function assertRecurringOverlayLayout(page, reference, singleColumn) {
        const styles = await captureOverlayStyles(page, {
            modal: '$modal',
            title: '.pagehead h2',
            close: '.pagehead > button',
            intro: '.recurring-form-intro',
            label: '.recurring-payee-field',
            categoryLabel: '.recurring-category-field .searchable-picker > label',
            textInput: '.recurring-expense-name-field > input',
            categoryInput: '.recurring-category-field .searchable-picker-input > input',
            amountInput: '.recurring-amount-field .income-amount-input > input',
            amountPrefix: '.recurring-amount-field .income-amount-input > span',
            select: '.recurring-frequency-field > select',
            dateInput: '.recurring-due-field .recurring-date-control > input',
            dateDisplay: '.recurring-date-display',
            dateIndicator: { selector: '.recurring-due-field .recurring-date-control > input', pseudo: '::-webkit-calendar-picker-indicator' },
            notes: '.recurring-notes-field > textarea',
            helper: '#recurring-amount-help',
            amountFeedback: '#recurring-amount-error',
            formError: '.expense-form-error',
            cancel: '.formactions button[type="button"]',
            save: '.formactions button[type="submit"]',
            amountPlaceholder: { selector: '.recurring-amount-field input', pseudo: '::placeholder' },
        });
        const geometry = await page.locator('.modal.recurring-modal').evaluate(modal => {
            const form = modal.querySelector('.recurring-form');
            const grid = form.querySelector('.formgrid');
            const bounds = selector => {
                const element = form.querySelector(selector);
                const rect = element.getBoundingClientRect();
                return { x: rect.x, y: rect.y, width: rect.width, height: rect.height };
            };
            return {
                modal: {
                    width: modal.getBoundingClientRect().width,
                    clientWidth: modal.clientWidth,
                    scrollWidth: modal.scrollWidth,
                    viewportWidth: innerWidth,
                },
                columns: getComputedStyle(grid).gridTemplateColumns.trim().split(/\s+/).length,
                grid: bounds('.formgrid'),
                expenseName: bounds('.recurring-expense-name-field > input'),
                category: bounds('.recurring-category-field .searchable-picker-input > input'),
                amount: bounds('.recurring-amount-field .income-amount-input > input'),
                frequency: bounds('.recurring-frequency-field > select'),
                dateDue: bounds('.recurring-due-field .recurring-date-control > input'),
                dateDisplay: bounds('.recurring-due-field .recurring-date-display'),
                status: bounds('.recurring-status-field > select'),
                payee: bounds('.recurring-payee-field > input'),
                notes: bounds('.recurring-notes-field > textarea'),
                amountHelp: bounds('#recurring-amount-help'),
                frequencyHelp: bounds('#recurring-frequency-help'),
            };
        });
        const allProperties = [
            'fontFamily', 'fontSize', 'fontWeight', 'lineHeight', 'letterSpacing', 'color',
            'backgroundColor', 'textAlign', 'borderTopWidth', 'borderTopStyle', 'borderTopColor',
            'borderRightWidth', 'borderRightStyle', 'borderRightColor', 'borderBottomWidth',
            'borderBottomStyle', 'borderBottomColor', 'borderLeftWidth', 'borderLeftStyle',
            'borderLeftColor', 'borderTopLeftRadius', 'borderTopRightRadius',
            'borderBottomRightRadius', 'borderBottomLeftRadius', 'paddingTop', 'paddingRight',
            'paddingBottom', 'paddingLeft', 'boxSizing', 'minHeight', 'height', 'boxShadow',
            'transitionProperty', 'transitionDuration', 'visibility',
        ];
        const typographyProperties = ['fontFamily', 'fontSize', 'fontWeight', 'lineHeight', 'letterSpacing', 'color'];
        const responsiveProperties = singleColumn ? allProperties.filter(property => property !== 'width') : allProperties;
        const compare = (actualName, referenceName, properties = responsiveProperties) =>
            assertStyleMatches(styles[actualName], reference[referenceName], actualName, properties);
        compare('modal', 'modal', [
            'backgroundColor', 'borderTopWidth', 'borderTopStyle', 'borderTopColor',
            'borderRadius', 'paddingTop', 'paddingRight', 'paddingBottom', 'paddingLeft',
            'boxSizing', 'boxShadow', 'overflowX', 'overflowY', ...(singleColumn ? [] : ['width']),
        ]);
        compare('title', 'title', typographyProperties);
        compare('close', 'close');
        compare('intro', 'intro', typographyProperties);
        compare('label', 'label', typographyProperties);
        compare('categoryLabel', 'categoryLabel', typographyProperties);
        compare('textInput', 'textInput');
        compare('categoryInput', 'categoryInput');
        compare('amountInput', 'amountInput');
        compare('amountPrefix', 'amountPrefix', [
            'fontFamily', 'fontSize', 'fontWeight', 'lineHeight', 'color',
            'position', 'top', 'right', 'bottom', 'left', 'transform',
        ]);
        compare('select', 'select');
        compare('dateInput', 'dateInput', responsiveProperties.filter(property => property !== 'color'));
        compare('dateDisplay', 'dateInput', typographyProperties);
        compare('dateIndicator', 'dateIndicator', [
            'display', 'position', 'top', 'right', 'bottom', 'left', 'width', 'height',
            'marginTop', 'marginRight', 'marginBottom', 'marginLeft', 'opacity', 'color', 'filter',
        ]);
        compare('notes', 'notes');
        compare('helper', 'helper', typographyProperties);
        compare('amountFeedback', 'amountFeedback');
        compare('formError', 'formError');
        compare('cancel', 'cancel');
        compare('save', 'save', allProperties.filter(property => property !== 'width'));
        compare('amountPlaceholder', 'amountPlaceholder', typographyProperties);

        assert.ok(geometry.modal.width <= geometry.modal.viewportWidth);
        assert.ok(geometry.modal.scrollWidth <= geometry.modal.clientWidth + 1);
        if (!singleColumn) assert.equal(styles.modal.rect.width, reference.modal.rect.width);
        assert.equal(styles.close.rect.width, reference.close.rect.width);
        assert.equal(styles.close.rect.height, reference.close.rect.height);
        assert.equal(styles.cancel.rect.height, reference.cancel.rect.height);
        assert.equal(styles.save.rect.height, reference.save.rect.height);
        if (singleColumn) {
            // Each helper follows its own control when the fields stack on mobile.
            assert.ok(geometry.amountHelp.y >= geometry.amount.y + geometry.amount.height);
            assert.ok(geometry.amountHelp.y + geometry.amountHelp.height <= geometry.frequency.y);
            assert.ok(geometry.frequencyHelp.y >= geometry.frequency.y + geometry.frequency.height);
        } else {
            assert.equal(geometry.amountHelp.y, geometry.frequencyHelp.y);
        }
        assert.equal(geometry.amount.height, geometry.frequency.height);
        assert.equal(geometry.dateDue.height, geometry.status.height);
        assert.ok(geometry.dateDisplay.x + geometry.dateDisplay.width
            <= geometry.dateDue.x + geometry.dateDue.width - 24);
        assert.deepEqual(await captureFocusedControlStyles(page, '.recurring-expense-name-field > input'),
            expenseFocusReference);
        assert.equal(geometry.columns, singleColumn ? 1 : 2);
        for (const [name, left, right] of [
            ['Expense name and category', geometry.expenseName, geometry.category],
            ['Amount and frequency', geometry.amount, geometry.frequency],
            ['Due date and status', geometry.dateDue, geometry.status],
        ]) {
            if (singleColumn) {
                assert.ok(left.y + left.height <= right.y, name + ' stack without overlap');
                assert.equal(left.width, geometry.grid.width, name + ' full-width mobile field');
            } else {
                assert.equal(left.y, right.y, name + ' vertical alignment');
            }
            assert.equal(left.width, right.width, name + ' width');
            assert.equal(left.height, 42, name + ' first control height');
            assert.equal(right.height, 42, name + ' second control height');
        }
        assert.equal(geometry.payee.width, geometry.grid.width);
        assert.equal(geometry.notes.width, geometry.grid.width);
    }

    try {
        const owner = await session(), staff = await session(), patient = await session();
        const { page } = owner;
        await api(owner, '/login', 'POST', { portal: 'clinic', username: 'owner', password: process.env.CLINIC_TEST_OWNER_PASSWORD });
        const policy = await api(owner, '/permissions/staff');
        await api(owner, '/permissions/staff', 'PUT', { ...policy, expenses: 'edit', categories: 'view', recurring: 'view' });
        await api(owner, '/records/users', 'POST', { username: 'qa-expense-' + tag, name: 'Fictional Staff', role: 'STAFF', active: true, password });
        await api(staff, '/login', 'POST', { portal: 'clinic', username: 'qa-expense-' + tag, password });
        await api(staff, '/activation', 'POST', { password: password + ' changed', confirmPassword: password + ' changed' });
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
        const expenseStyleTargets = {
            modal: '$modal',
            title: '.pagehead h2',
            close: '.pagehead > button',
            intro: '.expense-intro',
            label: 'label[for="expense-payee"]',
            categoryLabel: '.expense-category-field .searchable-picker > label',
            textInput: '#expense-payee',
            categoryInput: '.expense-category-field .searchable-picker-input > input',
            amountInput: '#expense-amount',
            amountPrefix: '.income-amount-input > span',
            select: '#expense-payment_method',
            dateInput: '#expense-transaction_date',
            dateIndicator: { selector: '#expense-transaction_date', pseudo: '::-webkit-calendar-picker-indicator' },
            notes: '#expense-notes',
            helper: '#expense-amount-help',
            amountFeedback: '#expense-amount-error',
            formError: '.expense-form-error',
            cancel: '.formactions button[type="button"]',
            save: '.formactions button[type="submit"]',
            amountPlaceholder: { selector: '#expense-amount', pseudo: '::placeholder' },
        };
        expenseOverlayReference = await captureOverlayStyles(page, expenseStyleTargets);
        const referenceViewport = page.viewportSize();
        await page.setViewportSize({ width: 390, height: 800 });
        // Chromium resolves auto insets to pixels using the control's current viewport width.
        expenseMobileOverlayReference = await captureOverlayStyles(page, expenseStyleTargets);
        await page.setViewportSize(referenceViewport);
        expenseFocusReference = await captureFocusedControlStyles(page, '#expense-payee');
        await overlay.getByLabel(/Payee/).fill(original.payee);
        await overlay.getByLabel('Description', { exact: true }).fill(original.description);
        await overlay.getByLabel(/Amount \(PHP\)/).fill('0.00');
        await overlay.getByLabel(/Expense Date/).fill(date);
        await overlay.getByRole('combobox', { name: 'Payment Method' }).selectOption('GCash');
        await overlay.getByLabel('Reference Number').fill(original.reference_no);
        await overlay.getByRole('button', { name: 'Save Expense' }).click();
        const expenseAmountAlert = overlay.getByRole('alert')
            .filter({ hasText: 'Please enter a valid expense amount greater than ₱0.00.' });
        expenseInvalidAmountReference = await captureInvalidAmountStyles(overlay, expenseAmountAlert);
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

        assert.equal((await api(owner, recurring)).length, 0);
        await page.goto('/recurring');
        await page.getByRole('heading', { name: 'No recurring expenses recorded yet.', exact: true }).waitFor();
        await page.getByText('Manage regularly scheduled clinic expenses in one place.', { exact: true }).waitFor();
        assert.equal(await page.getByRole('button', { name: '+ Add Recurring Expense', exact: true }).count(), 1);
        assert.equal(await page.getByRole('button', { name: /Add Recurring Expense/ }).count(), 1);

        const legacySchedule = await api(owner, recurring, 'POST', { category_id: utilities.id,
            description: 'Fictional ending monthly bill', amount: '33.25', next_due: '2025-11-27',
            frequency: 'Monthly', end_date: '2027-01-31' });
        assert.equal((await api(owner, expenses)).length, 3);
        await page.goto('/recurring');
        await page.getByRole('heading', { name: 'Recurring expenses', exact: true }).waitFor();
        const legacyScheduleRow = page.getByRole('row').filter({ hasText: 'Fictional ending monthly bill' });
        await legacyScheduleRow.getByRole('button', { name: 'Edit', exact: true }).click();
        const recurringOverlay = dialog(page);
        const desktopViewport = page.viewportSize();
        await assertRecurringOverlayLayout(page, expenseOverlayReference, false);
        await page.setViewportSize({ width: 390, height: 800 });
        await assertRecurringOverlayLayout(page, expenseMobileOverlayReference, true);
        await page.setViewportSize(desktopViewport);
        assert.equal(await recurringOverlay.getByLabel('Date Due', { exact: true }).count(), 1);
        assert.equal(await recurringOverlay.getByLabel('End date').count(), 0);
        assert.equal(await recurringOverlay.locator('input[type=date]').count(), 1);
        assert.equal(await recurringOverlay.locator('.recurring-date-display').innerText(), 'Nov 27, 2025');
        await recurringOverlay.getByLabel(/Notes/).fill('Keep the legacy end date.');
        await recurringOverlay.getByRole('button', { name: 'Save Changes' }).click();
        await page.getByRole('status').filter({ hasText: 'Recurring expense updated successfully.' }).waitFor();
        assert.equal((await api(owner, recurring)).find(row => row.id === legacySchedule.id).end_date, '2027-01-31');

        await page.getByRole('button', { name: '+ Add Recurring Expense', exact: true }).click();
        const recurringForm = dialog(page);
        await assertRecurringOverlayLayout(page, expenseOverlayReference, false);
        await page.setViewportSize({ width: 390, height: 800 });
        await assertRecurringOverlayLayout(page, expenseMobileOverlayReference, true);
        await page.setViewportSize(desktopViewport);
        await pickCategory(page, 'Utilities');
        await recurringForm.getByLabel('Expense Name').fill('Fictional monthly bill');
        await recurringForm.getByLabel('Frequency').selectOption('Monthly');
        await recurringForm.getByLabel('Date Due', { exact: true }).fill(date);
        const recurringAmount = recurringForm.getByLabel(/Amount \(PHP\)/);
        await recurringAmount.fill('0.00');
        await recurringForm.getByRole('button', { name: 'Save Recurring Expense' }).click();
        const recurringAmountAlert = recurringForm.getByRole('alert')
            .filter({ hasText: 'Please enter a valid recurring expense amount greater than ₱0.00.' });
        assert.deepEqual(await captureInvalidAmountStyles(recurringForm, recurringAmountAlert), expenseInvalidAmountReference);
        for (const [typed, formatted] of [
            ['500', '500.00'], ['750.50', '750.50'], ['1500', '1,500.00'],
            ['12000', '12,000.00'], ['12500.75', '12,500.75'], ['12,500.75', '12,500.75'],
        ]) {
            await recurringAmount.fill(typed);
            await recurringAmount.evaluate(input => input.blur());
            assert.equal(await recurringAmount.inputValue(), formatted);
        }
        await recurringAmount.fill('33.25');
        await recurringAmount.evaluate(input => input.blur());
        await recurringForm.getByLabel(/Notes/).fill('Utility renewal details');
        await recurringForm.getByRole('button', { name: 'Save Recurring Expense' }).click();
        await page.getByRole('status').filter({ hasText: 'Recurring expense added successfully.' }).waitFor();
        const schedule = (await api(owner, recurring)).find(row => row.description === 'Fictional monthly bill');
        assert.ok(schedule);
        assert.equal(String(schedule.amount), '33.25');
        assert.equal(schedule.frequency, 'Monthly');
        assert.equal(schedule.next_due, date);
        assert.equal(schedule.end_date, null);

        await page.goto('/recurring');
        await page.getByRole('heading', { name: 'Recurring expenses', exact: true }).waitFor();
        const scheduleRow = page.getByRole('row').filter({ hasText: 'Fictional monthly bill' });
        const dueDateInput = page.getByLabel('Date Due', { exact: true });
        const dueDateControl = page.locator('.recurring-date-filter .recurring-date-control');
        assert.equal(await page.locator('.recurring-date-display').first().innerText(), 'All dates');
        const initialDateBox = await dueDateControl.boundingBox();
        await dueDateInput.click();
        await dueDateInput.fill(date);
        assert.equal(await page.locator('.recurring-date-display').innerText(), 'Nov 28, 2025');
        const selectedDateBox = await dueDateControl.boundingBox();
        assert.equal(selectedDateBox.width, initialDateBox.width);
        assert.equal(selectedDateBox.height, initialDateBox.height);
        const dateTextBox = await page.locator('.recurring-date-filter .recurring-date-display').boundingBox();
        const clearDateBox = await page.getByRole('button', { name: 'Clear Date Due' }).boundingBox();
        assert.ok(dateTextBox.x + dateTextBox.width < clearDateBox.x);
        assert.equal(await scheduleRow.count(), 1);
        await page.getByRole('button', { name: 'Clear Date Due' }).click();
        assert.equal(await page.locator('.recurring-date-display').first().innerText(), 'All dates');
        await dueDateInput.fill(date);
        await page.getByLabel('Search recurring schedules').fill('Fictional monthly bill');
        await page.getByLabel('Filter by category').selectOption(String(utilities.id));
        await page.getByLabel('Filter by frequency').selectOption('Monthly');
        await dueDateInput.fill('2025-11-27');
        await page.getByRole('heading', { name: 'No matching recurring expenses found.', exact: true }).waitFor();
        assert.equal(await page.getByRole('button', { name: 'Clear filters' }).count(), 1);
        assert.equal(await page.locator('.recurring-empty button').count(), 0);
        await page.getByRole('button', { name: 'Clear Date Due' }).click();
        assert.equal(await scheduleRow.count(), 1);
        await page.getByRole('button', { name: 'Clear filters' }).click();
        assert.equal(await scheduleRow.count(), 1);
        await scheduleRow.getByRole('button', { name: 'Edit', exact: true }).click();
        await dialog(page).getByLabel(/Notes/).fill('Utility renewal details');
        await dialog(page).getByRole('button', { name: 'Save Changes' }).click();
        await page.getByRole('status').filter({ hasText: 'Recurring expense updated successfully.' }).waitFor();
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
        // Resuming keeps the earliest unpaid occurrence, including an overdue one.
        await scheduleRow.getByText('Overdue', { exact: true }).waitFor();
        const resumedSchedule = (await api(owner, recurring)).find(row => row.id === schedule.id);
        assert.equal(resumedSchedule.active, true);
        assert.equal(resumedSchedule.next_due, '2025-12-28');
        await Promise.all([
            page.waitForEvent('dialog').then(confirmation => confirmation.accept()),
            scheduleRow.getByRole('button', { name: 'Archive', exact: true }).click(),
        ]);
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
        const addStatus = dialog(page).getByRole('combobox');
        assert.deepEqual(await addStatus.locator('option').allTextContents(),
            ['Active', 'Overdue', 'Due Soon', 'Upcoming', 'Inactive', 'Ended', 'Archived']);
        assert.equal(await addStatus.inputValue(), 'Active');
        await dialog(page).getByRole('button', { name: 'Save category', exact: true }).click();
        await page.getByRole('status').filter({ hasText: 'Category added.' }).waitFor();
        assert.equal((await api(owner, categories)).find(category => category.name === unusedCategory).status, 'Active');
        await categoryRow(unusedCategory).getByRole('button', { name: `Delete ${unusedCategory}`, exact: true }).click();
        await dialog(page).getByRole('button', { name: 'Delete category', exact: true }).click();
        await page.getByRole('status').filter({ hasText: 'Category deleted.' }).waitFor();
        assert.equal((await api(owner, categories)).some(category => category.name === unusedCategory), false);
        await categoryRow(testCategory).getByRole('button', { name: `Edit ${testCategory}`, exact: true }).click();
        await dialog(page).getByLabel('Category name').fill(renamed);
        const editStatus = dialog(page).getByRole('combobox');
        assert.deepEqual(await editStatus.locator('option').allTextContents(),
            ['Active', 'Overdue', 'Due Soon', 'Upcoming', 'Inactive', 'Ended', 'Archived']);
        assert.equal(await editStatus.inputValue(), 'Active');
        await editStatus.selectOption('Overdue');
        await dialog(page).getByRole('button', { name: 'Save category', exact: true }).click();
        await page.getByRole('status').filter({ hasText: 'Category updated.' }).waitFor();
        assert.equal((await api(owner, categories)).find(category => category.name === renamed).status, 'Overdue');
        await categoryRow(renamed).getByText('Overdue', { exact: true }).waitFor();
        const linkedDelete = categoryRow(renamed).getByRole('button', { name: `Delete ${renamed}`, exact: true });
        assert.equal(await linkedDelete.count(), 1);
        assert.equal(await linkedDelete.isDisabled(), true);
        await categoryRow(renamed).getByRole('button', { name: `Reactivate ${renamed}`, exact: true }).click();
        await page.getByRole('status').filter({ hasText: 'Category activated.' }).waitFor();
        await categoryRow(renamed).getByText('Active', { exact: true }).waitFor();
        await categoryRow(renamed).getByRole('button', { name: `Deactivate ${renamed}`, exact: true }).click();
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
        assert.equal(await staff.page.getByRole('link', { name: 'Alerts', exact: true }).count(), 0);
        await staff.page.goto('/alerts');
        await staff.page.waitForURL(url => url.pathname === '/');
        assert.equal(await staff.page.getByRole('heading', { name: 'Alerts', exact: true }).count(), 0);
        await staff.page.goto('/categories');
        await staff.page.getByRole('heading', { name: 'Expense categories', exact: true }).waitFor();
        const staffCategoryTable = staff.page.getByRole('table').filter({
            has: staff.page.getByRole('columnheader', { name: 'Category', exact: true }),
        });
        await staffCategoryTable.waitFor();
        assert.equal(await staff.page.getByRole('button', { name: '+ Add category', exact: true }).count(), 0);
        assert.equal(await staffCategoryTable.getByRole('button', { name: /^(Edit|Deactivate|Reactivate|Delete) / }).count(), 0);
        assert.deepEqual(await staffCategoryTable.getByRole('columnheader').allTextContents(),
            ['Category', 'Status', 'Expense activity', 'Actions']);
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

        const deletable = await api(owner, expenses, 'POST', {
            ...original, description: 'Fictional expense for deletion', amount: '12.50', request_id: randomUUID(),
        });
        await api(staff, `${expenses}/${deletable.id}`, 'DELETE', undefined, 403);
        await page.goto('/expenses');
        const deleteExpense = row(page, deletable.id).getByRole('button', { name: 'Delete', exact: true });
        await Promise.all([
            page.waitForEvent('dialog').then(confirmation => confirmation.dismiss()),
            deleteExpense.click(),
        ]);
        assert.ok((await api(owner, expenses)).some(expense => expense.id === deletable.id));
        await Promise.all([
            page.waitForEvent('dialog').then(confirmation => confirmation.accept()),
            deleteExpense.click(),
        ]);
        await page.getByRole('status').filter({ hasText: 'Expense deleted.' }).waitFor();
        await page.reload();
        await row(page, expense.id).waitFor();
        assert.equal(await row(page, deletable.id).count(), 0);
        assert.ok(!(await api(owner, expenses)).some(expense => expense.id === deletable.id));
        assert.deepEqual(pageErrors, []);
        await api(owner, '/permissions/staff', 'PUT', policy);
        console.log('PASS: Chrome defaults, quick add and draft retention, category workspace edits/status, receipt preview/download/removal, permissions, recurring posting, inactive history, exact reports and Excel export, and expense deletion.');
    } finally { await browser.close(); }
}

verify().catch(error => { console.error(error); process.exitCode = 1; });
