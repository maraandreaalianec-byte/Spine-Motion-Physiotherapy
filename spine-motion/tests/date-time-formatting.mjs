import assert from 'node:assert/strict';
import {
    formatDateOnly,
    formatDateTime,
    formatDateTimeField,
    formatLocalDateTime,
    formatTimeOnly,
} from '../frontend/src/services/dateTimeFormatting.js';

assert.equal(formatDateOnly('2026-11-30'), 'Nov 30, 2026');
assert.equal(formatDateOnly('2026-11-30T00:30:00Z'), 'Nov 30, 2026');
assert.equal(formatDateOnly('2026-02-29'), '—');
assert.equal(formatDateOnly(null), '—');

assert.equal(formatTimeOnly('00:00:00'), '12:00 AM');
assert.equal(formatTimeOnly('12:00'), '12:00 PM');
assert.equal(formatTimeOnly('18:30:44'), '6:30 PM');
assert.equal(formatTimeOnly('25:00'), '—');
assert.equal(formatTimeOnly('2026-11-29T22:30:00Z'), '6:30 AM');

assert.equal(formatDateTime('2026-11-29T22:30:00Z'), 'Nov 30, 2026 - 6:30 AM');
assert.equal(formatDateTime('2026-11-29T14:30:00+08:00'), 'Nov 29, 2026 - 2:30 PM');
assert.equal(formatDateTime('2026-02-29T00:00:00Z'), '—');
assert.equal(formatDateTime(null), '—');
assert.equal(formatLocalDateTime('2026-11-30', '18:30:00'), 'Nov 30, 2026 - 6:30 PM');

assert.equal(formatDateTimeField('2026-11-30', { key: 'transaction_date', type: 'date' }), 'Nov 30, 2026');
assert.equal(formatDateTimeField('00:00', { key: 'visit_time', type: 'time' }), '12:00 AM');
assert.equal(formatDateTimeField('2026-11-29T22:30:00Z', { key: 'created_at' }), 'Nov 30, 2026 - 6:30 AM');
assert.equal(formatDateTimeField('plain text', { key: 'description' }), null);

for (const timeZone of ['UTC', 'America/Los_Angeles', 'Asia/Tokyo']) {
    process.env.TZ = timeZone;
    assert.equal(formatDateOnly('2026-11-30'), 'Nov 30, 2026');
    assert.equal(formatDateTime('2026-11-29T22:30:00Z'), 'Nov 30, 2026 - 6:30 AM');
}

console.log('PASS: shared date/time formatting, PHT timestamp conversion, invalid values, and device timezone independence');
