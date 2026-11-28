import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import {
    CLINIC_TIME_ZONE,
    clinicScheduleForDate,
    isClinicAppointmentTime,
    isSameAppointmentTime,
} from '../frontend/src/services/appointmentSchedule.js';

assert.equal(CLINIC_TIME_ZONE, 'Asia/Manila');
const weekdayTimes = ['6:00 PM', '6:30 PM', '7:00 PM', '7:30 PM'];
for (const date of ['2026-11-30', '2026-12-01', '2026-12-02', '2026-12-03', '2026-12-04']) {
    assert.deepEqual(clinicScheduleForDate(date).times.map(time => time.label), weekdayTimes);
}

const saturday = clinicScheduleForDate('2026-11-28');
assert.equal(saturday.day, 'Saturday');
assert.equal(saturday.times.length, 18);
assert.equal(saturday.times[0].label, '9:00 AM');
assert.equal(saturday.times.at(-1).label, '5:30 PM');

const sunday = clinicScheduleForDate('2026-11-29');
assert.equal(sunday.closed, true);
assert.equal(sunday.hours, 'Clinic is closed on Sundays.');
assert.deepEqual(sunday.times, []);

assert.equal(isClinicAppointmentTime('2026-11-30', '18:00'), true);
assert.equal(isClinicAppointmentTime('2026-11-30', '19:30'), true);
assert.equal(isClinicAppointmentTime('2026-11-30', '20:00'), false);
assert.equal(isClinicAppointmentTime('2026-11-30', '18:15'), false);
assert.equal(isClinicAppointmentTime('2026-11-28', '17:30'), true);
assert.equal(isClinicAppointmentTime('2026-11-29', '09:00'), false);
assert.equal(isClinicAppointmentTime('2026-11-30', '09:00'), false);
assert.equal(isClinicAppointmentTime('2026-11-30', '18:00:10'), false);
assert.equal(isSameAppointmentTime('09:00:00', '09:00'), true);
assert.equal(isSameAppointmentTime('09:00:10', '09:00'), false);

const recordsSource = await readFile(new URL('../frontend/src/pages/Records.jsx', import.meta.url), 'utf8');
assert.match(recordsSource, /Select appointment time\./);
assert.match(recordsSource, /disabled={!form\.visit_date \|\| \(appointmentSchedule\.closed && !unchangedAppointmentTime\)}/);
assert.match(recordsSource, /if \(schedule\.closed\)/);
assert.match(recordsSource, /isClinicAppointmentTime\(v\.visit_date, v\.visit_time\)/);
assert.match(recordsSource, /visit_time: isClinicAppointmentTime\(nextValue, current\.visit_time\)/);
assert.match(recordsSource, /body: JSON\.stringify\(v\)/);
console.log('PASS: clinic schedule slots, closed Sunday, date-dependent time reset, and appointment validation');
