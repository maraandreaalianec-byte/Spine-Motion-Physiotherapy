import React, { useEffect, useState } from 'react';
import { Heading, Status, useData } from '../components/Common';
import TreatmentNoteDialog, { NoteAppointment, notesPath } from '../components/TreatmentNoteDialog';
import StaffAccessNotice from '../components/StaffAccessNotice';
import { canWrite } from '../services/permissions';
import { filterTreatmentNotes, noteDate } from '../services/treatmentNotes';

function NoteTable({ notes, history, canEdit, open }) {
    return <div className="tablewrap"><table>
        <thead><tr>
            {!history && <><th>ID</th><th>Patient</th></>}
            {history && <th>Session Date</th>}
            <th>Appointment</th>
            {!history && <th>Session Date</th>}
            <th>Diagnosis</th>
            {history && <><th>Treatment Performed</th><th>Exercise Program</th></>}
            <th>Recorded By</th><th>Status</th><th>Actions</th>
        </tr></thead>
        <tbody>{notes.map(note => <tr key={note.id}>
            {!history && <><td>#{note.id}</td><td>{note.patient_name}</td></>}
            {history && <td>{noteDate(note.session_date)}</td>}
            <td><NoteAppointment note={note}/></td>
            {!history && <td>{noteDate(note.session_date)}</td>}
            <td>{note.diagnosis || '—'}</td>
            {history && <td className="note-treatment-summary">{note.treatment_performed || '—'}</td>}
            {history && <td>{note.program_name || '—'}</td>}
            <td>{note.recorded_by_name || 'Unrecorded'}</td>
            <td><Status value={note.status}/></td>
            <td><div className="actions">
                <button type="button" className="btn outline" onClick={() => open('view', note.id)}>View</button>
                {canEdit && (note.status === 'Draft' ? <>
                    <button type="button" className="btn outline" onClick={() => open('edit', note.id)}>Edit</button>
                    <button type="button" className="btn record-delete" onClick={() => open('delete', note.id, note.patient_name)}>Delete</button>
                </> : <button type="button" className="btn outline" onClick={() => open('amend', note.id)}>Amend</button>)}
            </div></td>
        </tr>)}</tbody>
    </table></div>;
}

export default function TreatmentNotes({ user, refreshAccess }) {
    const { data, loading, error, refresh } = useData([notesPath]);
    const [query, setQuery] = useState('');
    const [from, setFrom] = useState('');
    const [to, setTo] = useState('');
    const [dialog, setDialog] = useState(null);
    const [message, setMessage] = useState('');
    const [deletedNotes, setDeletedNotes] = useState([]);
    const notes = (data[notesPath] || []).filter(note => !deletedNotes.includes(note.id));
    const canEdit = canWrite(user, 'notes');
    const reversed = Boolean(from && to && from > to);
    const visible = reversed ? [] : filterTreatmentNotes(notes, query, from, to);
    const open = (initialMode, noteId, patientName) => {
        setMessage('');
        setDialog({ initialMode, noteId, patientName });
    };
    const addButton = <button type="button" className="btn" onClick={() => open('new')}>+ Add Treatment Note</button>;
    return <>
        <Heading title="Treatment session notes" description={!data[notesPath] || error ? undefined : `${notes.length} ${notes.length === 1 ? 'treatment note' : 'treatment notes'}`}>
            {canEdit && addButton}
        </Heading>
        {user.role === 'STAFF' && !canEdit && <StaffAccessNotice moduleName="treatment notes"
            authorization="clinical documentation" refreshAccess={refreshAccess}/>}
        {message && <p className="notice" role="status">{message}</p>}
        <section className="card">
            <div className="filters note-filters">
                <input type="search" aria-label="Search treatment notes" placeholder="Search patient, appointment, or diagnosis..."
                    value={query} onChange={event => setQuery(event.target.value)}/>
                <label className="field">From Date
                    <input type="date" value={from} max={to || undefined} aria-invalid={reversed}
                        onChange={event => setFrom(event.target.value)}/>
                </label>
                <label className="field">To Date
                    <input type="date" value={to} min={from || undefined} aria-invalid={reversed}
                        onChange={event => setTo(event.target.value)}/>
                </label>
                <button type="button" className="btn outline" onClick={() => { setQuery(''); setFrom(''); setTo(''); }}>Clear Filters</button>
            </div>
            {error ? <>
                <p className="error" role="alert">{error}</p>
                <button className="btn outline" onClick={refresh}>Retry</button>
            </> : loading && !data[notesPath] ? <p role="status">Loading treatment notes…</p>
                : reversed ? <p role="alert" className="error">From Date must be on or before To Date.</p>
                    : !notes.length ? <div className="empty note-empty">
                        <h2>No treatment notes yet</h2>
                        <p>Create a treatment note to document a patient's physiotherapy session, clinical findings, treatment, and progress.</p>
                        {canEdit && addButton}
                    </div> : visible.length ? <NoteTable notes={visible} canEdit={canEdit} open={open}/>
                        : <p className="empty">No matching treatment notes found. Try adjusting your search or filters.</p>}
        </section>
        {dialog && <TreatmentNoteDialog {...dialog} user={user} canEdit={canEdit} close={() => setDialog(null)} onSaved={(result, deletedId) => {
            if (deletedId != null) setDeletedNotes(current => [...current, deletedId]);
            setDialog(null);
            setMessage(result);
            refresh();
        }}/>}
    </>;
}

export function TreatmentHistory({ patientId, user }) {
    const path = notesPath + '?patientId=' + encodeURIComponent(patientId);
    const { data, error, loading, refresh } = useData([path]);
    const [noteId, setNoteId] = useState(null);
    const notes = data[path] || [];
    useEffect(() => {
        window.addEventListener('focus', refresh);
        return () => window.removeEventListener('focus', refresh);
    }, [refresh]);
    return <section className="card">
        <h2>Treatment History</h2>
        {error ? <><p className="error" role="alert">{error}</p><button className="btn outline" onClick={refresh}>Retry</button></>
            : loading ? <p role="status">Loading treatment history…</p>
                : notes.length ? <NoteTable notes={notes} history open={(_, id) => setNoteId(id)}/>
                    : <p className="empty">No treatment notes for this patient.</p>}
        {noteId != null && <TreatmentNoteDialog initialMode="view" noteId={noteId} user={user} close={() => setNoteId(null)}/>}
    </section>;
}

export function PatientTreatmentSummaries() {
    const path = '/patient/treatment-summaries';
    const { data, error, loading, refresh } = useData([path], { key: path, endpoint: path });
    const summaries = data[path] || [];
    if (loading || (!error && !summaries.length)) return null;
    return <section className="card">
        <h2>Treatment summaries</h2>
        {error ? <><p className="error" role="alert">{error}</p><button className="btn outline" onClick={refresh}>Retry</button></>
            : <div className="note-documentation">
                {summaries.map(summary => <article key={summary.id}>
                    <h3>{noteDate(summary.session_date)}</h3>
                    <p>{summary.patient_summary}</p>
                </article>)}
            </div>}
    </section>;
}
