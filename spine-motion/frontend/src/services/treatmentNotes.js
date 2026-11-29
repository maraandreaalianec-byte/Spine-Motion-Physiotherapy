import { appointmentDateValue, appointmentTimeValue } from './appointmentDisplay.js';
import { normalizePatientSearch } from './patientSearch.js';

export function searchNotePrograms(programs, query) {
    const term = normalizePatientSearch(query);
    return programs.filter(program => normalizePatientSearch(program.name).includes(term));
}

const dateFormat = new Intl.DateTimeFormat('en-US', {
    dateStyle: 'long', timeZone: 'Asia/Manila',
});
const timestampFormat = new Intl.DateTimeFormat('en-US', {
    dateStyle: 'long', timeStyle: 'short', timeZone: 'Asia/Manila',
});

export function noteDate(value) {
    const date = appointmentDateValue(value);
    return date ? dateFormat.format(new Date(date + 'T00:00:00Z')) : '—';
}

export function noteTimestamp(value) {
    if (!value) return '—';
    const date = new Date(value);
    return Number.isNaN(date.getTime()) ? '—' : timestampFormat.format(date);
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
