import assert from 'node:assert/strict';
import test from 'node:test';
import { formatPaymentDate } from './paymentForm.js';
import { filterRecurringSchedules } from './recurringSchedule.js';

const schedules = [
    {
        id: 1, description: 'Utilities monthly bill', category_id: 4, payee: 'Power provider',
        frequency: 'Monthly', next_due: '2026-12-05', active: true,
    },
    {
        id: 2, description: 'Utilities monthly inspection', category_id: 4, payee: 'Local contractor',
        frequency: 'Monthly', next_due: '2027-01-05', active: true,
    },
    {
        id: 3, description: 'Office rent', category_id: 5, payee: 'Property manager',
        frequency: 'Monthly', next_due: '2026-12-05', active: true,
    },
];

test('recurring filters match one due date and combine it with search/category/frequency', () => {
    const filtered = filterRecurringSchedules(schedules, {
        today: '2026-12-01',
        query: 'utilities',
        categoryFilter: '4',
        frequencyFilter: 'Monthly',
        dueDate: '2026-12-05',
    });

    assert.deepEqual(filtered.map(schedule => schedule.id), [1]);
});

test('clearing Date Due restores matching records and a different date finds no records', () => {
    const filters = {
        today: '2026-12-01',
        query: 'utilities',
        categoryFilter: '4',
        frequencyFilter: 'Monthly',
    };

    assert.deepEqual(
        filterRecurringSchedules(schedules, { ...filters, dueDate: '2026-12-06' }),
        [],
    );
    assert.deepEqual(
        filterRecurringSchedules(schedules, { ...filters, dueDate: '' }).map(schedule => schedule.id),
        [1, 2],
    );
});

test('Date Due uses the system date-only display format', () => {
    assert.equal(formatPaymentDate('2026-12-05'), 'Dec 05, 2026');
});
