import { appointmentDateValue, appointmentTimeValue } from './appointmentDisplay.js';
import { formatDateOnly, formatDateTime } from './dateTimeFormatting.js';
import { normalizePatientSearch } from './patientSearch.js';

export function searchNotePrograms(programs, query) {
    const term = normalizePatientSearch(query);
    return programs.filter(program => normalizePatientSearch(program.name).includes(term));
}

export function noteDate(value) {
    return formatDateOnly(value);
}

export function noteTimestamp(value) {
    return formatDateTime(value);
}

export function eligibleNoteAppointment(appointment) {
    return Boolean(appointment && ['Scheduled', 'Completed'].includes(appointment.status));
}

export function canFinalizeNote(appointment, now = Date.now()) {
    if (appointment?.status !== 'Completed') return false;
    const day = appointmentDateValue(appointment.visit_date);
    const time = appointmentTimeValue(appointment.visit_time);
    return Boolean(day && time && Date.parse(day + 'T' + (time.length === 5 ? time + ':00' : time) + '+08:00') <= now);
}

export function filterTreatmentNotes(notes, query, from, to) {
    const terms = query.trim().toLowerCase().split(/\s+/).filter(Boolean);
    return notes.filter(note => {
        const date = appointmentDateValue(note.session_date);
        const searchable = [note.patient_name, note.appointment_id && 'appointment ' + note.appointment_id,
            note.appointment_service, note.diagnosis]
            .join(' ').toLowerCase();
        return (!from || date >= from) && (!to || date <= to) &&
            terms.every(term => searchable.includes(term.replace(/^#/, '')));
    });
}
