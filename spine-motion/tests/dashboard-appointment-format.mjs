import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { formatAppointmentDate, formatAppointmentTime } from '../frontend/src/services/appointmentDisplay.js';

assert.equal(formatAppointmentDate('2026-12-05'), '12/05/2026');
assert.equal(formatAppointmentDate('2026-12-05T00:00:00Z'), '12/05/2026');
assert.equal(formatAppointmentDate(null), '—');
assert.equal(formatAppointmentTime('10:30:00'), '10:30 AM');
assert.equal(formatAppointmentTime('18:30:00'), '6:30 PM');
assert.equal(formatAppointmentTime('invalid'), '—');
assert.equal(formatAppointmentTime(null), '—');

const dashboardSource = await readFile(new URL('../frontend/src/pages/Dashboard.jsx', import.meta.url), 'utf8');
const requestsAndHistory = dashboardSource.slice(
    dashboardSource.indexOf('<h2>Appointment requests and history</h2>'),
    dashboardSource.indexOf('</section>', dashboardSource.indexOf('<h2>Appointment requests and history</h2>')),
);
assert.match(requestsAndHistory, /formatAppointmentDate\(visit\.visit_date\)/);
assert.match(requestsAndHistory, /formatAppointmentTime\(visit\.visit_time\)/);
assert.doesNotMatch(requestsAndHistory, /String\(visit\.visit_time\)\.slice/);

console.log('PASS: Home appointment requests/history uses date-only and PHT-local time formatting');
