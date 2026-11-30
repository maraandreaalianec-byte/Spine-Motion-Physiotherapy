import test from 'node:test';
import assert from 'node:assert/strict';
import { groupCents, incomeCentsRows, sumCents } from './financialReport.js';
import { paymentDecimal } from './paymentForm.js';
import { workbook } from './export.js';
import { estimatedMonthlyCents, recurringStatus } from './recurringSchedule.js';

test('financial report sums and grouped values retain exact cents', () => {
    const records = [
        { amount: '0.10', source: 'Patient payment', transaction_date: '2025-11-28' },
        { amount: '0.20', source: 'Patient payment', transaction_date: '2025-11-28' },
    ];

    assert.equal(sumCents(records), 30n);
    assert.deepEqual(groupCents(records, row => row.source), [['Patient payment', 30n]]);
    assert.deepEqual(incomeCentsRows(records, 'day'), [['Nov 28, 2025', 30n]]);
});

test('currency decimal conversion preserves negative values and two places', () => {
    assert.equal(paymentDecimal(-305n), '-3.05');
    assert.equal(paymentDecimal(100n), '1.00');
});

test('recurring summaries annualize frequency and statuses use requested labels', () => {
    assert.equal(estimatedMonthlyCents({ amount: '1200.00', frequency: 'Annually' }), 10000n);
    assert.equal(recurringStatus({ active: false, next_due: '2025-11-28' }, '2025-11-28'), 'Inactive');
    assert.equal(recurringStatus({ active: true, next_due: '2025-11-28' }, '2025-11-28'), 'Due Soon');
    assert.equal(recurringStatus({ active: true, next_due: '2025-12-05' }, '2025-11-28'), 'Due Soon');
    assert.equal(recurringStatus({ active: true, next_due: '2025-12-06' }, '2025-11-28'), 'Upcoming');
    assert.equal(recurringStatus({ active: true, next_due: '2025-11-27' }, '2025-11-28'), 'Overdue');
});

test('Excel currency cells remain numeric and have a peso format', async () => {
    const content = new TextDecoder().decode(new Uint8Array(await workbook([
        ['Amount (PHP)', { value: '-3.05', format: 'currency' }],
    ]).arrayBuffer()));

    assert.match(content, /<c r="B1" s="1"><v>-3\.05<\/v><\/c>/);
    assert.match(content, /formatCode="&quot;₱&quot;#,##0\.00;\[Red\]-&quot;₱&quot;#,##0\.00"/);
});
