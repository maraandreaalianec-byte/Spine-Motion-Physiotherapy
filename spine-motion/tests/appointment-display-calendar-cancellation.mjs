import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import {
    appointmentDateValue,
    appointmentTimeValue,
    formatAppointmentDate,
    formatAppointmentInstant,
    formatAppointmentTime,
} from '../frontend/src/services/appointmentDisplay.js';
import { calendarMonthCells, shiftCalendarMonth } from '../frontend/src/services/calendarDates.js';

assert.equal(formatAppointmentDate('2026-11-30'), 'Nov 30, 2026');
assert.equal(formatAppointmentDate('2026-11-30T00:00:00Z'), 'Nov 30, 2026');
assert.equal(formatAppointmentDate('2026-02-29'), '—');
assert.equal(formatAppointmentDate(null), '—');
assert.equal(formatAppointmentTime('18:30:00'), '6:30 PM');
assert.equal(formatAppointmentTime('00:00:00'), '12:00 AM');
assert.equal(formatAppointmentTime('12:00'), '12:00 PM');
assert.equal(formatAppointmentTime('25:00'), '—');
assert.equal(appointmentDateValue('2026-11-30T00:00:00+08:00'), '2026-11-30');
assert.equal(appointmentDateValue('2026-02-29T00:00:00Z'), '');
assert.equal(appointmentTimeValue('17:30:00.000'), '17:30');
assert.equal(appointmentTimeValue('17:30:12.5000'), '17:30:12.5');
assert.equal(formatAppointmentTime('17:30:12.5000'), '5:30 PM');
assert.equal(formatAppointmentInstant('2026-11-29T22:30:00Z'), 'Nov 30, 2026 - 6:30 AM');

const fiveWeekMonth = calendarMonthCells('2026-02-01');
assert.equal(fiveWeekMonth.length, 35);
assert.equal(fiveWeekMonth[0], '2026-02-01');
assert.equal(fiveWeekMonth[27], '2026-02-28');
assert.equal(fiveWeekMonth.filter(Boolean).length, 28);

const sixWeekMonth = calendarMonthCells('2026-08-01');
assert.equal(sixWeekMonth.length, 42);
assert.equal(sixWeekMonth[0], null);
assert.equal(sixWeekMonth[6], '2026-08-01');
assert.equal(sixWeekMonth[36], '2026-08-31');
assert.equal(shiftCalendarMonth('2026-01-31', 1), '2026-02-28');
assert.equal(shiftCalendarMonth('2026-12-01', 1), '2027-01-01');

const recordsSource = await readFile(new URL('../frontend/src/pages/Records.jsx', import.meta.url), 'utf8');
assert.match(recordsSource, /formatAppointmentDate\(r\[f\.key\]\)/);
assert.match(recordsSource, /formatAppointmentTime\(r\[f\.key\]\)/);
assert.match(recordsSource, /f\.key === 'visit_date'[\s\S]*?formatAppointmentDate\(detail\.visit_date\)/);
assert.match(recordsSource, /f\.key === 'visit_time'[\s\S]*?formatAppointmentTime\(detail\.visit_time\)/);
assert.match(recordsSource, /<div className="actions">[\s\S]*?Cancel Appointment<\/button>/);
assert.match(recordsSource, /appointment-hours-panel/);
assert.match(recordsSource, /appointment-formgrid/);
assert.match(recordsSource, /<strong>Clinic Operating Hours<\/strong>/);
assert.match(recordsSource, /closed-hours/);
assert.match(recordsSource, /Monday to Friday<\/span><strong>6:00 PM/);
assert.match(recordsSource, /Saturday<\/span><strong>9:00 AM/);
assert.match(recordsSource, /The clinic is closed on Sundays\. Please select another appointment date\./);
assert.match(recordsSource, /Cancel Appointment/);
assert.match(recordsSource, /Are you sure you want to cancel this appointment\? Your appointment request will be withdrawn from the clinic's pending appointment queue\./);
assert.match(recordsSource, /Confirm Cancellation/);
assert.match(recordsSource, /appointments\/\$\{cancelTarget\.id\}\/cancel/);
assert.match(recordsSource, /Appointment cancelled successfully\./);
assert.match(recordsSource, /window\.addEventListener\('focus', refresh\)/);
assert.match(recordsSource, /next\.visit_date = appointmentDateValue\(row\.visit_date\)/);
assert.match(recordsSource, /next\.visit_time = appointmentTimeValue\(row\.visit_time\)/);
assert.match(recordsSource, /formatAppointmentTime\(value\)} \(Current appointment\)/);

const calendarSource = await readFile(new URL('../frontend/src/components/Calendar.jsx', import.meta.url), 'utf8');
assert.match(calendarSource, /\['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'\]/);
assert.match(calendarSource, /calendarMonthCells\(day\)/);

const stylesSource = await readFile(new URL('../frontend/src/styles/global.css', import.meta.url), 'utf8');
assert.match(stylesSource, /\.appointment-formgrid\s*\{\s*align-items:\s*start;/);
assert.match(stylesSource, /\.appointment-hours-list\s+\.closed-hours/);
assert.match(stylesSource, /\.appointment-hours-list\s*\{\s*grid-template-columns:\s*1fr;/);
assert.doesNotMatch(stylesSource, /\.appointment-actions/);

const backendSource = await readFile(new URL(
    '../backend/src/main/java/ph/spinemotion/ClinicApi.java',
    import.meta.url,
), 'utf8');
assert.match(backendSource, /@PostMapping\("\/appointments\/\{appointmentId\}\/cancel"\)/);
assert.match(backendSource, /if \(!patient\(a\)\) throw denied\(\)/);
assert.match(backendSource, /WHERE id=\? AND patient_id=\? AND status='Pending'/);
assert.match(backendSource, /Cancelled appointments cannot be approved or reopened/);

console.log('PASS: appointment date/time display, full month calendar, and patient cancellation wiring');
