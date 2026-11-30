import test from 'node:test';
import assert from 'node:assert/strict';
import { filterExpenses } from './expenseFilters.js';

const records = [
    { id: 1, category_id: 7, category_name: 'Utilities', payee: 'Power Co', transaction_date: '2026-12-01' },
    { id: 2, category_id: 7, category_name: 'Utilities', payee: 'Water Co', transaction_date: '2026-12-31' },
    { id: 3, category_id: 8, category_name: 'Supplies', payee: 'Clinic Store', transaction_date: '2027-01-01' },
];

test('expense range filters include both boundaries and a selected single day', () => {
    assert.deepEqual(filterExpenses(records, { search: '', category: '', start: '2026-12-01', end: '2026-12-31' })
        .map(record => record.id), [1, 2]);
    assert.deepEqual(filterExpenses(records, { search: '', category: '', start: '2026-12-31', end: '' })
        .map(record => record.id), [2]);
    assert.deepEqual(filterExpenses(records, { search: '', category: '', start: '', end: '2026-12-01' })
        .map(record => record.id), [1]);
});

test('expense search, category, and date filters combine and reject reversed ranges', () => {
    assert.deepEqual(filterExpenses(records, {
        search: 'water', category: '7', start: '2026-12-01', end: '2026-12-31',
    }).map(record => record.id), [2]);
    assert.deepEqual(filterExpenses(records, {
        search: '', category: '', start: '2026-12-31', end: '2026-12-01',
    }), []);
});
