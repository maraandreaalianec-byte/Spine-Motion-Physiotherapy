import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import {
    isIncomingMessage,
    mergeMessageUpdates,
    messageSenderRole,
    messageStatus,
} from '../frontend/src/services/messageStatus.js';

assert.equal(messageStatus({}), 'Sent');
assert.equal(messageStatus({ delivered_at: '2026-11-29T01:00:00' }), 'Delivered');
assert.equal(messageStatus({
    delivered_at: '2026-11-29T01:00:00',
    seen_at: '2026-11-29T01:01:00',
}), 'Seen');
assert.equal(isIncomingMessage({ sender_side: 'CLINIC' }, 'PATIENT'), true);
assert.equal(isIncomingMessage({ sender_side: 'PATIENT' }, 'PATIENT'), false);
assert.equal(isIncomingMessage({ sender_side: 'PATIENT' }, 'STAFF'), true);
assert.equal(isIncomingMessage({ sender_side: 'CLINIC' }, 'OWNER'), false);
assert.equal(messageSenderRole({ sender_role: 'OWNER', sender_side: 'CLINIC' }, 'PATIENT'), 'OWNER');
assert.equal(messageSenderRole({ sender_role: 'STAFF', sender_side: 'CLINIC' }, 'PATIENT'), 'STAFF');
assert.equal(messageSenderRole({ sender_role: 'PATIENT', sender_side: 'PATIENT' }, 'STAFF'), 'PATIENT');
assert.equal(messageSenderRole({ owned: true }, 'OWNER'), 'OWNER');
assert.equal(messageSenderRole({ sender_side: 'PATIENT' }, 'OWNER'), 'PATIENT');
assert.equal(messageSenderRole({ sender_side: 'CLINIC' }, 'PATIENT'), null);

const merged = mergeMessageUpdates(
    [{ id: 8, message: 'Hello', delivered_at: 'first-delivery', seen_at: 'first-seen' }],
    [{ id: 8, message: 'Hello', delivered_at: null, seen_at: null }],
);
assert.equal(merged.length, 1);
assert.equal(messageStatus(merged[0]), 'Seen');
assert.deepEqual(mergeMessageUpdates([], [{ id: 2 }, { id: 1 }]).map(row => row.id), [1, 2]);

const messagesSource = await readFile(new URL('../frontend/src/pages/Messages.jsx', import.meta.url), 'utf8');
const stylesSource = await readFile(new URL('../frontend/src/styles/global.css', import.meta.url), 'utf8');
assert.match(messagesSource, /setInterval\(synchronize, 3000\)/);
assert.match(messagesSource, /document\.visibilityState !== 'visible'/);
assert.match(messagesSource, /IntersectionObserver/);
assert.match(messagesSource, /entry\.intersectionRatio >= 0\.5/);
assert.ok(messagesSource.includes("acknowledgeMessages('/messages/delivered'"));
assert.ok(messagesSource.includes("acknowledgeMessages('/messages/seen'"));
assert.match(messagesSource, /m\.owned && !m\.deleted_at && <small className=\{'message-status/);
assert.match(messagesSource, /message-timestamp[\s\S]*message-status/);
assert.match(messagesSource, /className="message-sender"/);
assert.match(messagesSource, /m\.sender_name/);
assert.match(messagesSource, /messageSenderRole\(m, user\.role\)/);
assert.match(messagesSource, /className=\{'bubble role-' \+ roleClass/);
assert.match(messagesSource, /formatMessageTimestamp\(m\.created_at\)[\s\S]*className=\{'message-status/);
assert.match(stylesSource, /\.message-role\.role-owner \{\s*background: var\(--primary\)/);
assert.match(stylesSource, /\.message-role\.role-staff \{\s*background: var\(--soft-border\)/);
assert.match(stylesSource, /\.message-role\.role-patient \{\s*background: var\(--bg\)/);
assert.match(stylesSource, /\.message-group\.mine \.bubble \{\s*background: var\(--soft\)/);
assert.match(messagesSource, /setWorkspace\(\{ \.\.\.latest, patientId: pid \}\)/);
assert.doesNotMatch(messagesSource, /mergeMessageUpdates/);

const apiSource = await readFile(
    new URL('../backend/src/main/java/ph/spinemotion/ClinicApi.java', import.meta.url),
    'utf8',
);
assert.match(apiSource, /@GetMapping\("\/messages\/sync"\)/);
assert.match(apiSource, /@PostMapping\("\/messages\/delivered"\)/);
assert.match(apiSource, /@PostMapping\("\/messages\/seen"\)/);
assert.match(apiSource, /COALESCE\(sender_user\.role,m\.former_sender_role\) AS sender_role/);
assert.match(apiSource, /sender_picture\.updated_at AS sender_profile_picture_updated_at/);
assert.match(apiSource, /COALESCE\(sender_user\.name,m\.former_sender_name,m\.sender\) AS sender_name/);
assert.match(apiSource, /COALESCE\(m\.delivered_at,CURRENT_TIMESTAMP\)/);
assert.match(apiSource, /COALESCE\(m\.seen_at,CURRENT_TIMESTAMP\)/);
assert.match(apiSource, /m\.patient_id=\?/);

const schemaSource = await readFile(
    new URL('../backend/src/main/resources/schema.sql', import.meta.url),
    'utf8',
);
assert.match(schemaSource, /ALTER TABLE messages ADD COLUMN IF NOT EXISTS delivered_at TIMESTAMP/);
assert.match(schemaSource, /ALTER TABLE messages ADD COLUMN IF NOT EXISTS seen_at TIMESTAMP/);

console.log('PASS: persisted message status mapping, monotonic client merging, and visible-thread acknowledgements');
