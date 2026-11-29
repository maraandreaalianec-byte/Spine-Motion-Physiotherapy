import assert from 'node:assert/strict';
import { canFinalizeNote, eligibleNoteAppointment, filterTreatmentNotes, noteDate, noteTimestamp, searchNotePrograms }
    from '../frontend/src/services/treatmentNotes.js';
import { filterPatients } from '../frontend/src/services/patientSearch.js';
import { canWrite } from '../frontend/src/services/permissions.js';

const visit = { status: 'Completed', visit_date: '2026-11-29', visit_time: '14:30:10' };
assert.equal(eligibleNoteAppointment({ status: 'Scheduled' }), true);
for (const status of ['Pending', 'No-show', 'Declined', 'Cancelled']) {
    assert.equal(eligibleNoteAppointment({ status }), false);
}
assert.equal(canFinalizeNote(visit, Date.parse('2026-11-29T06:30:00Z')), false);
assert.equal(canFinalizeNote(visit, Date.parse('2026-11-29T06:31:00Z')), true);
assert.equal(canFinalizeNote({ ...visit, status: 'Scheduled' }, Date.parse('2026-12-01T00:00:00Z')), false);
assert.equal(noteDate(visit.visit_date), 'November 29, 2026');
assert.match(noteTimestamp('2026-11-29T18:30:00Z'), /November 30, 2026.*2:30 AM/);
const notes = [
    { patient_name: 'Sample Juan', appointment_id: 12, appointment_service: 'Physical Therapy',
        diagnosis: 'Fixture one', session_date: '2026-11-29' },
    { patient_name: 'Sample Ana', appointment_id: 13, diagnosis: 'Fixture two', session_date: '2026-11-30' },
];
assert.deepEqual(filterTreatmentNotes(notes, 'sample #12', '2026-11-29', '2026-11-29'), [notes[0]]);
assert.deepEqual(filterTreatmentNotes(notes, 'therapy', '', ''), [notes[0]]);
assert.deepEqual(filterTreatmentNotes(notes, 'fixture two', '', ''), [notes[1]]);
assert.deepEqual(filterTreatmentNotes(notes, '', '2026-11-30', '2026-11-29'), []);
const names = ['Michael Ramos', 'Anna Cruz', 'Maria Garcia', 'Angela Reyes', 'Mark Dela Cruz', 'Andrea Santos', 'Zoe Alonso'];
const patients = names.map((name, id) => ({ id, name }));
const matching = query => filterPatients(patients, query).map(patient => patient.name);
assert.deepEqual(matching('A'), ['Andrea Santos', 'Angela Reyes', 'Anna Cruz']);
assert.deepEqual(matching(' An '), matching('A'));
assert.deepEqual(matching('ANG'), ['Angela Reyes']);
assert.deepEqual(matching('M'), ['Maria Garcia', 'Mark Dela Cruz', 'Michael Ramos']);
assert.deepEqual(matching('Mar'), ['Maria Garcia', 'Mark Dela Cruz']);
assert.deepEqual(matching('Maria'), ['Maria Garcia']);
assert.deepEqual(matching('Garcia'), ['Maria Garcia']);
assert.deepEqual(matching('dela   cr'), ['Mark Dela Cruz']);
assert.deepEqual(matching('no match'), []);
assert.equal(matching('').length, patients.length);
const programs = [{ id: 1, name: 'Shoulder mobility' }, { id: 2, name: 'Hip strengthening' }];
assert.deepEqual(searchNotePrograms(programs, ' MOB '), [programs[0]]);
assert.deepEqual(searchNotePrograms(programs, 'unused'), []);
for (const access of ['none', 'view', 'edit']) {
    assert.equal(canWrite({ role: 'STAFF', permissions: { notes: access }, clinical_notes_access: false }, 'notes'), false);
    assert.equal(canWrite({ role: 'STAFF', permissions: { notes: access }, clinical_notes_access: true }, 'notes'), access === 'edit');
}
assert.equal(canWrite({ role: 'OWNER' }, 'notes'), true);
assert.equal(canWrite({ role: 'PATIENT', clinical_notes_access: true }, 'notes'), false);
console.log('PASS: treatment note filters, patient name prefixes, program search, Manila dates and times, appointment eligibility, and clinical grants.');
