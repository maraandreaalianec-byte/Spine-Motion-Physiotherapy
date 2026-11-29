import assert from 'node:assert/strict';
import { formatMessageTimestamp } from '../frontend/src/services/messageTimestamp.js';

const expected = 'November 29, 2026 | 1:42 AM';
assert.equal(formatMessageTimestamp('2026-11-28T17:42:00.000Z'), expected);
assert.equal(formatMessageTimestamp('2026-11-28T17:42:00.000+00:00'), expected);
assert.equal(formatMessageTimestamp('2026-11-29T01:42:00.000+08:00'), expected);
assert.equal(formatMessageTimestamp('2026-11-28T17:42:00'), expected);
assert.equal(formatMessageTimestamp('invalid timestamp'), 'Timestamp unavailable');
assert.equal(formatMessageTimestamp(null), 'Timestamp unavailable');

for (const timeZone of ['UTC', 'America/Los_Angeles', 'Asia/Tokyo']) {
    process.env.TZ = timeZone;
    assert.equal(formatMessageTimestamp('2026-11-28T17:42:00.000Z'), expected);
}

console.log('PASS: message timestamp format, UTC/PHT offsets, timezone-naive database values, and device timezone independence');
