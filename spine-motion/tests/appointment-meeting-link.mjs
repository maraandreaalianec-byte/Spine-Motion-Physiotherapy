import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import modules from '../frontend/src/services/modules.json' with { type: 'json' };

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
assert.match(apiSource, /valid HTTP or HTTPS URL/);
assert.match(apiSource, /if \("In clinic"\.equals\(merged\.get\("visit_type"\)\)\)/);
console.log('PASS: meeting link visibility, type-change clearing, URL input, and backend validation');
