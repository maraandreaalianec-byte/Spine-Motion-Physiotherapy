import assert from 'node:assert/strict';
import {
    estimatedMonthlyCents,
    nextRecurringOccurrence,
    recurringStatus,
    unpaidOccurrenceDates,
} from '../frontend/src/services/recurringSchedule.js';

assert.equal(nextRecurringOccurrence('2026-01-31', 'Monthly', 31), '2026-02-28');
assert.equal(nextRecurringOccurrence('2026-02-28', 'Monthly', 31), '2026-03-31');
assert.equal(nextRecurringOccurrence('2024-02-29', 'Annually', 29), '2025-02-28');
assert.equal(nextRecurringOccurrence('2025-12-29', 'Every Two Weeks', 29), '2026-01-12');
assert.equal(nextRecurringOccurrence('2026-01-31', 'Quarterly', 31), '2026-04-30');

assert.equal(estimatedMonthlyCents({ amount: '100.00', frequency: 'Weekly' }), 43333n);
assert.equal(estimatedMonthlyCents({ amount: '100.00', frequency: 'Quarterly' }), 3333n);

const schedule = {
    id: 8,
    next_due: '2026-11-01',
    frequency: 'Weekly',
    anchor_day: 1,
    active: true,
    pause_periods: '[{"paused_on":"2026-11-08","resumed_on":"2026-11-22"}]',
};
const payments = [{ recurring_id: 8, recurring_due_date: '2026-11-01' }];
assert.deepEqual(unpaidOccurrenceDates(schedule, payments, '2026-11-29'),
    ['2026-11-08', '2026-11-29']);
assert.deepEqual(unpaidOccurrenceDates({ ...schedule, active: false, pause_periods: '[{"paused_on":"2026-11-08","resumed_on":null}]' },
    payments, '2026-11-29'), ['2026-11-08']);
assert.throws(() => unpaidOccurrenceDates({ ...schedule, pause_periods: '[invalid]' }, payments, '2026-11-29'),
    /pause history/);
// The current UI groups due-today schedules under Due Soon and labels paused schedules Inactive.
assert.equal(recurringStatus({ ...schedule, next_due: '2026-11-30' }, '2026-11-30'), 'Due Soon');
assert.equal(recurringStatus({ ...schedule, next_due: '2026-11-20' }, '2026-11-30'), 'Overdue');
assert.equal(recurringStatus({ ...schedule, active: false }, '2026-11-30'), 'Inactive');

console.log('PASS recurring schedule calculations and pause-aware unpaid occurrences.');
