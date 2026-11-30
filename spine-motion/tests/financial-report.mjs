import assert from 'node:assert/strict';
import { groupAmounts, incomeRows, sumCents } from '../frontend/src/services/financialReport.js';

const records = [
    { transaction_date: '2026-11-29', service_name: 'Schroth Therapy', amount: '90' },
    { transaction_date: '2026-11-30', service_name: 'Schroth Therapy', amount: '30.50' },
    { transaction_date: '2026-12-01', amount: '20' },
];
assert.deepEqual(incomeRows(records, 'day'), [['Nov 29, 2026', 90], ['Nov 30, 2026', 30.5], ['Dec 01, 2026', 20]]);
assert.deepEqual(incomeRows(records, 'week'), [['Nov 23, 2026', 90], ['Nov 30, 2026', 50.5]]);
assert.deepEqual(incomeRows(records, 'month'), [['Nov 01, 2026', 120.5], ['Dec 01, 2026', 20]]);
assert.deepEqual(incomeRows(records, 'service'), [['Other income', 20], ['Schroth Therapy', 120.5]]);
assert.deepEqual(groupAmounts(records, () => 'constructor'), [['constructor', 140.5]]);
const fractional = [{ amount: '0.10' }, { amount: 0.2 }, { amount: '19.99' }];
assert.equal(sumCents(fractional), 2029n);
assert.deepEqual(groupAmounts(fractional, () => 'Manual income'), [['Manual income', 20.29]]);
