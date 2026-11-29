import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import modules from '../frontend/src/services/modules.json' with { type: 'json' };
import { safeMeetingLink } from '../frontend/src/services/appointmentDisplay.js';

const fields = modules.appointments.fields.map(field => field.key);
assert.ok(fields.indexOf('meeting_link') > fields.indexOf('visit_type'));
assert.ok(fields.indexOf('meeting_link') < fields.indexOf('reason'));

const recordsSource = await readFile(new URL('../frontend/src/pages/Records.jsx', import.meta.url), 'utf8');
assert.match(recordsSource, /f\.key === 'meeting_link' && form\.visit_type !== 'Online'\) return null/);
assert.match(recordsSource, /visit_type: e\.target\.value,\s*meeting_link: ''/);
assert.match(recordsSource, /next\.visit_type !== 'Online'\) next\.meeting_link = ''/);
assert.match(recordsSource, /f\.key === 'meeting_link' \? <input[\s\S]*?type="url"/);

const apiSource = await readFile(
    new URL('../backend/src/main/java/ph/spinemotion/ClinicApi.java', import.meta.url),
    'utf8',
);
assert.match(apiSource, /if \("In clinic"\.equals\(v\.get\("visit_type"\)\)\) v\.put\("meeting_link", null\)/);
assert.match(apiSource, /valid HTTPS URL without embedded credentials/);
assert.match(apiSource, /if \("In clinic"\.equals\(merged\.get\("visit_type"\)\)\)/);
assert.match(apiSource, /@GetMapping\("\/appointments\/sync"\)/);
for (const url of ['https://meet.google.com/abc-defg-hij', 'https://zoom.us/j/123456',
    'https://teams.microsoft.com/l/meetup-join/meeting?context=%7B%7D']) {
    assert.equal(safeMeetingLink(' ' + url + ' '), url);
}
for (const url of [undefined, 'javascript:alert(1)', 'http://zoom.us/j/123456',
    'https:zoom.us', 'https://user@zoom.us/test', 'https://zoom.us/\nlink']) {
    assert.equal(safeMeetingLink(url), '');
}
const linkSource = await readFile(new URL('../frontend/src/components/MeetingLink.jsx', import.meta.url), 'utf8');
assert.match(linkSource, /visit_type !== 'Online'\) return null/);
assert.match(linkSource, /Meeting link will show here, wait a couple of minutes\./);
assert.match(linkSource, /'Cancelled'.*includes\(appointment.status\)/);
assert.match(linkSource, /url && !closed/);
assert.match(linkSource, /target="_blank" rel="noopener noreferrer">Join Meeting/);
console.log('PASS: meeting link visibility, type-change clearing, URL input, and backend validation');
