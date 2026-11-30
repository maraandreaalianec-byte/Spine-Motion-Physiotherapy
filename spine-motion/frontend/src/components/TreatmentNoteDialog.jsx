import React, { useRef, useState } from 'react';
import { Modal, Status, useData } from './Common';
import PatientPicker, { patientLoadError } from './PatientPicker';
import SearchablePicker from './SearchablePicker';
import { api } from '../services/api';
import { appointmentDateValue, formatAppointmentTime } from '../services/appointmentDisplay';
import { formatLocalDateTime } from '../services/dateTimeFormatting';
import { canFinalizeNote, noteDate, noteTimestamp, searchNotePrograms } from '../services/treatmentNotes';

export const notesPath = '/records/notes';

const clinicalFields = [
    ['diagnosis', 'Diagnosis / Clinical Impression'],
    ['subjective', 'Subjective (S)', 'Patient-reported symptoms, pain, concerns, or improvements'],
    ['objective', 'Objective (O)', 'Assessment findings, range of motion, and observations'],
    ['assessment', 'Assessment (A)', 'Progress, current condition, and response to treatment'],
    ['treatment_performed', 'Treatment Performed', 'Interventions and therapeutic exercises performed'],
    ['plan', 'Plan and Recommendations (P)', 'Home exercises, follow-up, and patient care instructions'],
];

function visitType(type) {
    return type === 'In clinic' ? 'In-Person' : type || '—';
}

export function NoteAppointment({ note }) {
    return <span>{note.appointment_id ? `#${note.appointment_id}${note.appointment_service ? ' · ' + note.appointment_service : ''}` : '—'}</span>;
}

function NoteFields({ fields }) {
    return <dl className="note-fields">
        {fields.map(([label, value]) => <div key={label}>
            <dt className="muted">{label}</dt><dd>{value || '—'}</dd>
        </div>)}
    </dl>;
}

function NoteView({ note, canEdit, changeMode, close }) {
    return <>
        <Status value={note.status}/>
        <NoteFields fields={[
            ['Patient', `${note.patient_name} · #${note.patient_id}`],
            ['Appointment', <NoteAppointment note={note}/>],
            ['Session Date', noteDate(note.session_date)],
            ['Appointment Time', formatAppointmentTime(note.visit_time)],
            ['Service', note.appointment_service],
            ['Appointment Type', visitType(note.visit_type)],
            ['Recorded By', note.recorded_by_name || 'Unrecorded'],
            ['Created', noteTimestamp(note.created_at)],
            ['Last Modified', noteTimestamp(note.updated_at || note.created_at)],
            ['Finalized', noteTimestamp(note.finalized_at)],
            ['Exercise Program', note.program_name],
            ['Next Recommended Session', noteDate(note.next_session_date)],
        ]}/>
        <div className="note-documentation">
            {clinicalFields.map(([key, label]) => <section key={key}>
                <h3>{label}</h3><p>{note[key] || '—'}</p>
            </section>)}
            {note.patient_summary && <section>
                <h3>Patient-facing Summary</h3>
                <p>{note.patient_summary}</p>
                <small className="muted">{note.share_with_patient && note.status === 'Finalized'
                    ? 'Shared with the patient' : 'Private'}</small>
            </section>}
            {note.amendments?.length > 0 && <section>
                <h3>Amendment History</h3>
                {note.amendments.map(item => <article className="note-amendment" key={item.id}>
                    <strong>{item.author_name}</strong> · {noteTimestamp(item.created_at)}
                    <p><strong>Reason</strong> {item.reason}</p>
                    <p>{item.documentation}</p>
                </article>)}
            </section>}
        </div>
        <div className="formactions">
            <button type="button" className="btn outline" onClick={close}>Close</button>
            {canEdit && <button type="button" className="btn" onClick={() => changeMode(note.status === 'Draft' ? 'edit' : 'amend')}>
                {note.status === 'Draft' ? 'Edit Draft' : 'Amend'}
            </button>}
        </div>
    </>;
}

function NoteEditor({ note, preset, patients, user, busy, save, cancel }) {
    const [form, setForm] = useState({
        ...Object.fromEntries(clinicalFields.map(([key]) => [key, note?.[key] || ''])),
        patient_id: String(note?.patient_id ?? preset?.patient_id ?? ''),
        appointment_id: String(note?.appointment_id ?? preset?.id ?? ''),
        program_id: String(note?.program_id ?? ''),
        next_session_date: appointmentDateValue(note?.next_session_date),
        patient_summary: note?.patient_summary || '',
        share_with_patient: note?.share_with_patient === true,
    });
    const [validation, setValidation] = useState('');
    const choicePath = form.patient_id ? notesPath + '/options?patientId=' + encodeURIComponent(form.patient_id) : '';
    const { data, error, loading, refresh } = useData(choicePath ? [choicePath] : []);
    const choices = data[choicePath];
    const selectedPatient = patients.find(row => String(row.id) === form.patient_id);
    const appointments = (choices?.appointments || []).filter(row =>
        String(row.patient_id) === form.patient_id && (!row.has_treatment_note || String(row.id) === String(note?.appointment_id)));
    const appointment = appointments.find(row => String(row.id) === form.appointment_id);
    const savedAppointment = note ? { visit_date: note.session_date, visit_time: note.visit_time,
        service_name: note.appointment_service, visit_type: note.visit_type } : preset;
    const displayedAppointment = appointment || savedAppointment;
    const programs = (choices?.programs || []).filter(row => String(row.patient_id) === form.patient_id);
    const selectedProgram = programs.find(row => String(row.id) === form.program_id);
    const canSelectPrograms = choices?.can_select_programs === true;
    const locked = Boolean(note || preset);
    const waiting = Boolean(choicePath && (loading || (!choices && !error)));
    const change = (key, value) => setForm(current => ({ ...current, [key]: value }));
    function changePatient(value) {
        if (value === form.patient_id) return;
        setForm(current => ({ ...current, patient_id: value, appointment_id: '', program_id: '', next_session_date: '' }));
        setValidation('');
    }
    function submit(event) {
        event.preventDefault();
        setValidation('');
        const status = event.nativeEvent.submitter?.value || 'Draft';
        if (!selectedPatient || !appointment) {
            setValidation('Select a registered patient and an eligible appointment.');
            return;
        }
        if (status === 'Finalized' && !canFinalizeNote(appointment)) {
            setValidation('Finalize only after the session has taken place and the appointment is Completed.');
            return;
        }
        if (status === 'Finalized') {
            const missing = clinicalFields.find(([key]) => !form[key].trim());
            if (missing) {
                setValidation(`${missing[1]} is required to finalize the note.`);
                return;
            }
        }
        if (form.share_with_patient && !form.patient_summary.trim()) {
            setValidation('Enter a patient-facing summary before approving it for sharing.');
            return;
        }
        if (form.next_session_date && form.next_session_date < appointment.visit_date) {
            setValidation('The next recommended session cannot be before the session date.');
            return;
        }
        const payload = { ...form, status };
        if (canSelectPrograms) payload.program_id = form.program_id || null;
        else delete payload.program_id;
        save(notesPath + (note ? '/' + note.id : ''), note ? 'PUT' : 'POST', payload,
            status === 'Draft' ? 'Treatment note draft saved.' : 'Treatment note finalized.');
    }
    return <form onSubmit={submit} className="stack">
        {validation && <p className="error" role="alert">{validation}</p>}
        <div className="formgrid">
            <PatientPicker value={form.patient_id} selectedLabel={note?.patient_name} patients={patients} required
                readOnly={locked} disabled={busy} onSelect={changePatient}/>
            <label className="field">Associated Appointment
                <select disabled={busy || locked || !choices || waiting} value={form.appointment_id}
                    onChange={event => change('appointment_id', event.target.value)}>
                    <option value="">{waiting ? 'Loading appointments…' : choices && !appointments.length
                        ? 'No eligible appointments' : 'Select an appointment'}</option>
                    {locked && !appointment && <option value={form.appointment_id}>
                        #{form.appointment_id} · {formatLocalDateTime(savedAppointment?.visit_date, savedAppointment?.visit_time)}
                        {choices ? ' · No longer eligible' : ''}
                    </option>}
                    {appointments.map(row => <option key={row.id} value={row.id}>
                        #{row.id} · {formatLocalDateTime(row.visit_date, row.visit_time)} · {row.service_name} · {row.status}
                    </option>)}
                </select>
            </label>
        </div>
        {choicePath && error && <div className="error" role="alert">
            Unable to load this patient’s appointments and exercise programs. {error}{' '}
            <button type="button" className="btn outline" onClick={refresh}>Retry</button>
        </div>}
        {locked && choices && !appointment && <p className="notice">This appointment is unavailable for documentation. Drafts can still be viewed or deleted.</p>}
        <NoteFields fields={[
            ['Session Date', noteDate(displayedAppointment?.visit_date)],
            ['Appointment Time', formatAppointmentTime(displayedAppointment?.visit_time)],
            ['Service', displayedAppointment?.service_name],
            ['Appointment Type', visitType(displayedAppointment?.visit_type)],
            ['Recorded By', note?.recorded_by_name || user.name],
        ]}/>
        <div className="formgrid">
            {clinicalFields.map(([key, label, placeholder]) => <label className="field wide" key={key}>
                {label}
                {key === 'diagnosis'
                    ? <input value={form[key]} maxLength={255} disabled={busy} onChange={event => change(key, event.target.value)}/>
                    : <textarea rows={3} value={form[key]} placeholder={placeholder} maxLength={12000} disabled={busy}
                        onChange={event => change(key, event.target.value)}/>}
            </label>)}
            <SearchablePicker label="Associated Exercise Program (Optional)"
                className="wide"
                placeholder="Search or select an exercise program..."
                helper="Select an existing exercise program assigned to this patient, if applicable."
                value={form.program_id} selectedLabel={selectedProgram?.name || (form.program_id ? note?.program_name || '' : '')}
                items={programs.map(row => ({ ...row, detail: row.status + ' · #' + row.id }))} search={searchNotePrograms}
                empty="No exercise programs assigned to this patient." noMatches="No matching exercise programs found."
                disabled={busy || !canSelectPrograms || waiting} allowNone onSelect={value => change('program_id', value)}/>
            <label className="field">Next Recommended Session (Optional)
                <input type="date" min={appointment?.visit_date} value={form.next_session_date} disabled={busy}
                    onChange={event => change('next_session_date', event.target.value)}/>
                <small className="muted">Records a recommendation only.</small>
            </label>
            {choices && !canSelectPrograms && <p className="muted wide">Exercise program options require view access to Home exercise programs.</p>}
            <label className="field wide">Patient-facing Summary (Optional)
                <textarea rows={3} value={form.patient_summary} maxLength={12000} disabled={busy}
                    placeholder="Treatment summary, exercises, or follow-up instructions intended for the patient"
                    onChange={event => change('patient_summary', event.target.value)}/>
            </label>
            <label className="check wide">
                <input type="checkbox" checked={form.share_with_patient} disabled={busy}
                    onChange={event => change('share_with_patient', event.target.checked)}/>
                Share this summary with the patient when the note is finalized
            </label>
        </div>
        {appointment && !canFinalizeNote(appointment) && <p className="muted">Finalization is available after the session has taken place and the appointment is Completed.</p>}
        <div className="formactions note-actions">
            <button type="button" className="btn outline" disabled={busy} onClick={cancel}>Cancel</button>
            <button type="submit" className="btn outline" value="Draft" disabled={busy || !appointment}>Save as Draft</button>
            <button type="submit" className="btn" value="Finalized" disabled={busy || !canFinalizeNote(appointment)}>Finalize Treatment Note</button>
        </div>
    </form>;
}

export default function TreatmentNoteDialog({ initialMode, noteId, preset, patientName, user, canEdit, close, onSaved }) {
    const [mode, setMode] = useState(initialMode);
    const [busy, setBusy] = useState(false);
    const [failure, setFailure] = useState('');
    const [confirmDelete, setConfirmDelete] = useState(false);
    const inFlight = useRef(false);
    const endpoint = noteId ? notesPath + '/' + noteId : null;
    const editing = mode === 'new' || mode === 'edit';
    const optionsPath = notesPath + '/options?patientsOnly=true';
    const { data, error, loading, refresh } = useData([
        ...(endpoint && mode !== 'delete' ? [endpoint] : []), ...(editing ? [optionsPath] : []),
    ]);
    const note = endpoint ? data[endpoint] : null;
    const options = data[optionsPath];
    const dismiss = () => { if (!inFlight.current) close(); };
    const switchMode = next => { setFailure(''); setMode(next); };
    async function save(path, method, payload, message) {
        if (inFlight.current) return;
        inFlight.current = true;
        setBusy(true);
        setFailure('');
        try {
            await api(path, { method, ...(payload ? { body: JSON.stringify(payload) } : {}) });
            onSaved(message, method === 'DELETE' ? noteId : undefined);
        } catch (error) {
            setFailure(method === 'DELETE' ? 'Unable to delete the treatment note. Please try again.' : error.message);
        } finally {
            inFlight.current = false;
            setBusy(false);
        }
    }
    return <Modal title={{
        new: 'Add Treatment Note', view: 'Treatment Note', edit: 'Edit Treatment Note',
        delete: confirmDelete ? 'Confirm Permanent Deletion' : 'Delete Treatment Note?', amend: 'Amend Treatment Note',
    }[mode]} close={dismiss} className="treatment-note-modal">
        {failure && <p className="error" role="alert">{failure}</p>}
        {mode === 'delete' ? <>
            <p>{confirmDelete
                ? 'This treatment note will be permanently deleted from the system. This action cannot be undone. Are you sure you want to proceed?'
                : `Are you sure you want to delete this treatment note for ${patientName}?`}</p>
            <div className="formactions" key={String(confirmDelete)} aria-busy={busy}>
                <button type="button" className="btn outline" disabled={busy} onClick={dismiss} autoFocus>Cancel</button>
                {confirmDelete ? <button type="button" className="btn danger" disabled={busy}
                    onClick={() => save(endpoint, 'DELETE', null, 'Treatment note deleted successfully.')}>
                    {busy ? 'Deleting…' : 'Confirm Delete'}
                </button> : <button type="button" className="btn danger" onClick={() => setConfirmDelete(true)}>Delete</button>}
            </div>
        </> : error ? <>
            {editing && <p className="error">{patientLoadError}</p>}
            <p className="error" role="alert">{error}</p>
            <button className="btn outline" onClick={refresh}>Retry</button>
        </> : loading || (endpoint && !note) || (editing && !options) ? <p role="status">Loading treatment note…</p>
            : editing ? <NoteEditor note={note} preset={preset} patients={options.patients} user={user} busy={busy} save={save} cancel={dismiss}/>
                : mode === 'view' ? <NoteView note={note} canEdit={canEdit} changeMode={switchMode} close={dismiss}/>
                    : <form className="stack" onSubmit={event => {
                        event.preventDefault();
                        save(endpoint + '/amendments', 'POST', Object.fromEntries(new FormData(event.currentTarget)), 'Amendment recorded.');
                    }}>
                        <p>The original finalized documentation remains in the treatment history.</p>
                        <label className="field">Reason for Amendment<textarea name="reason" required maxLength={2000} disabled={busy}/></label>
                        <label className="field">Amendment<textarea name="documentation" rows={6} required maxLength={12000} disabled={busy}/></label>
                        <div className="formactions">
                            <button type="button" className="btn outline" disabled={busy} onClick={dismiss}>Cancel</button>
                            <button className="btn" disabled={busy}>Save Amendment</button>
                        </div>
                    </form>}
    </Modal>;
}
