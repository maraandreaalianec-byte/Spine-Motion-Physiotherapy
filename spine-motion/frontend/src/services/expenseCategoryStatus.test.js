import test from 'node:test';
import assert from 'node:assert/strict';
import { expenseCategoryStatus, expenseCategoryStatuses, isExpenseCategoryAvailable } from './expenseCategoryStatus.js';

test('category statuses are the seven approved values and only Active is eligible', () => {
    assert.deepEqual(expenseCategoryStatuses, [
        'Active', 'Overdue', 'Due Soon', 'Upcoming', 'Inactive', 'Ended', 'Archived',
    ]);
    assert.equal(isExpenseCategoryAvailable({ status: 'Active', active: false }), true);
    for (const status of expenseCategoryStatuses.slice(1)) {
        assert.equal(isExpenseCategoryAvailable({ status, active: true }), false);
    }
});

test('legacy category responses resolve from the active compatibility flag', () => {
    assert.equal(expenseCategoryStatus({ active: false }), 'Inactive');
    assert.equal(isExpenseCategoryAvailable({ active: true }), true);
});
