import React, { useRef, useState } from 'react';
import { Heading, Modal, Stat, Status, useData } from '../components/Common';
import PatientPicker from '../components/PatientPicker';
import ReminderText from '../components/ReminderText';
import { api } from '../services/api';
import { formatAppointmentInstant } from '../services/appointmentDisplay';
import { canWrite } from '../services/permissions';
import { reminderTiming, renderNotification, timingOptions } from '../services/reminderTemplates';
import '../styles/reminders.css';

const statuses = ['Scheduled', 'Processing', 'Available', 'Read', 'Cancelled', 'Failed', 'Skipped'];
const statusLabel = status => status === 'Available' ? 'Available in Patient Dashboard' : status;
const variables = [
    ['patient_name', 'Patient name'], ['service_name', 'Service'], ['appointment_date', 'Date'],
    ['appointment_time', 'Time'], ['appointment_type', 'Appointment type'], ['appointment_status', 'Appointment status'], ['clinic_name', 'Clinic name'],
    ['meeting_link', 'Meeting link'], ['clinic_contact', 'Clinic contact'],
];
const dash = '—';
const templateLimit = 12000;
const manilaDateTime = new Intl.DateTimeFormat('en-US', {
    timeZone: 'Asia/Manila', dateStyle: 'long', timeStyle: 'short',
});
const appointmentLabel = ({ values }) =>
    `${values.service_name} — ${values.appointment_date} — ${values.appointment_time} — ${values.appointment_status}`;

function Composer({ text, onChange, values, contact, readOnly, general }) {
    const input = useRef(null);
    const [preview, setPreview] = useState(true);
    function insert(field) {
        const editor = input.current;
        const start = editor.selectionStart;
        const token = '{{' + field + '}}';
        const next = text.slice(0, start) + token + text.slice(editor.selectionEnd);
        if (next.length > templateLimit) return;
        onChange(next);
        requestAnimationFrame(() => {
            if (!editor.isConnected) return;
            editor.focus();
            editor.setSelectionRange(start + token.length, start + token.length);
        });
    }
    return <section className="reminder-section">
        <div className="reminder-section-heading">
            <h3>In-App Notification Message Template</h3>
            <button className="btn outline" type="button" onClick={() => setPreview(!preview)}>{preview ? 'Hide Preview' : 'Show Preview'}</button>
        </div>
        <div className="reminder-composer">
            <div className="reminder-envelope"><span>To</span><span>{values?.patient_name || (general ? 'Patients with eligible appointments' : 'Selected patient’s dashboard')}</span></div>
            <label className="field">Notification Message
                <textarea ref={input} rows={6} maxLength={templateLimit} value={text}
                    onChange={event => onChange(event.target.value)} required readOnly={readOnly}/>
            </label>
        </div>
        {!readOnly && <div className="reminder-variables">
            <p>Insert appointment information</p>
            <div>{variables.filter(([field]) => field !== 'clinic_contact' || contact).map(([field, label]) =>
                <button type="button" className="btn outline" onClick={() => insert(field)} key={field}>+ {label}</button>)}</div>
            <small>Placeholders are filled from the appointment when the notification is posted.</small>
        </div>}
        {preview && <div className="reminder-preview">
            <h3>Patient Notification Preview</h3>
            <div className="reminder-preview-message">
                <div className="reminder-preview-content">
                    {values ? <>
                        <strong>Upcoming Appointment Reminder</strong>
                        <ReminderText message={renderNotification(text, values)}/>
                    </> : <p className="muted">{general ? 'This rule uses the current appointment details when a notification is posted.' :
                        'Select a patient and appointment to preview the notification.'}</p>}
                </div>
            </div>
        </div>}
    </section>;
}

function RuleDialog({ row, readOnly, defaults, close, saved }) {
    const [draft, setDraft] = useState({
        timing: row && !timingOptions.includes(Number(row.minutes_before)) ? 'custom' : String(Number(row?.minutes_before ?? 1440)),
        custom: String(row?.minutes_before ?? ''),
        active: row?.active ?? true,
        template: row?.template ?? defaults.in_app,
    });
    const [error, setError] = useState('');
    const [busy, setBusy] = useState(false);
    const [general, setGeneral] = useState(!!row && !row.appointment_specific);
    const [patient, setPatient] = useState(String(row?.target_patient_id ?? ''));
    const [appointment, setAppointment] = useState(String(row?.target_appointment_id ?? ''));
    const peoplePath = '/reminders/patients';
    const people = useData(!general && !readOnly ? [peoplePath] : []);
    const appointmentPath = !general && patient
        ? `${peoplePath}/${encodeURIComponent(patient)}/appointments${readOnly ? '?rule=' + row.id : ''}`
        : '';
    const lookup = useData(appointmentPath ? [appointmentPath] : []);
    const related = lookup.data[appointmentPath];
    const choices = related?.appointments ?? [];
    const selected = choices.find(item => String(item.id) === appointment) || (!appointment && choices.length === 1 ? choices[0] : null);
    const minutes = Number(draft.timing === 'custom' ? draft.custom : draft.timing);
    const validMinutes = Number.isInteger(minutes) && minutes >= 1 && minutes <= 10080;
    const scheduledAt = selected && validMinutes ? selected.starts_at_ms - minutes * 60_000 : null;
    const outsideWindow = scheduledAt !== null && scheduledAt < Date.now() - 120 * 60_000;
    const lock = useRef(false);
    const set = (key, value) => setDraft(current => ({ ...current, [key]: value }));

    async function save(event) {
        event.preventDefault();
        if (readOnly || lock.current) return;
        if (!validMinutes) {
            setError('Enter a whole number from 1 to 10,080 minutes.');
            return;
        }
        if (!general && (!selected || outsideWindow || lookup.loading || lookup.error)) return;
        const body = { minutes_before: minutes, active: draft.active, template: draft.template };
        if (!general) {
            body.target_patient_id = patient;
            body.target_appointment_id = String(selected.id);
        }
        lock.current = true;
        setBusy(true);
        setError('');
        try {
            await api(row ? '/records/reminders/' + row.id : '/records/reminders',
                { method: row ? 'PUT' : 'POST', body: JSON.stringify(body) });
            saved(row ? 'Reminder updated.' : 'Reminder saved.');
        } catch (failure) {
            setError(failure.message);
        } finally {
            lock.current = false;
            setBusy(false);
        }
    }

    return <Modal title={readOnly ? 'View Reminder' : row ? 'Edit Reminder' : 'Create Reminder'}
        className="reminder-modal" close={() => { if (!lock.current) close(); }}>
        <p className="muted">Configure when patients receive automatic appointment reminders in their dashboard.</p>
        <form id="reminder-rule-form" onSubmit={save}>
            {!row && <label className="field">Reminder scope
                <select value={general ? 'general' : 'appointment'} disabled={busy} onChange={event => {
                    setGeneral(event.target.value === 'general');
                    setPatient('');
                    setAppointment('');
                    setError('');
                }}>
                    <option value="appointment">Selected appointment</option>
                    <option value="general">Clinic-wide rule</option>
                </select>
            </label>}
            {!general && <fieldset disabled={readOnly || busy} className="reminder-section reminder-target">
                <legend>Patient and Appointment Information</legend>
                <PatientPicker className="reminder-patient-picker" patients={people.data[peoplePath] ?? []}
                    value={patient} selectedLabel={related?.patient.name ?? row?.patient_name}
                    placeholder="Search patient name..." loading={people.loading} error={people.error}
                    required readOnly={readOnly} onSelect={id => { setAppointment(''); setPatient(id); setError(''); }}/>
                {!readOnly && people.error && <button type="button" className="btn outline" onClick={people.refresh}>Retry patient search</button>}
                {!readOnly && patient && <button type="button" className="btn outline reminder-clear"
                    onClick={() => { setAppointment(''); setPatient(''); setError(''); }}>Clear selection</button>}
                <label className="field">Select Appointment *
                    <select value={selected ? String(selected.id) : ''} disabled={!patient || !choices.length || lookup.loading}
                        onChange={event => { setAppointment(event.target.value); setError(''); }} required>
                        <option value="">{patient ? (lookup.loading ? 'Loading appointments...' : lookup.error ? 'Unable to retrieve appointments. Please try again.' : choices.length ? 'Select appointment.' : 'No eligible appointments found for this patient.') : 'Select a patient first.'}</option>
                        {choices.map(item => <option value={String(item.id)} key={item.id}>{appointmentLabel(item)}</option>)}
                    </select>
                </label>
                {patient && lookup.loading && <p className="muted" role="status">Loading appointments...</p>}
                {patient && !lookup.loading && lookup.error && <p className="error" role="alert">{lookup.error}
                    {!readOnly && <button type="button" className="btn outline" onClick={lookup.refresh}>Retry appointments</button>}</p>}
                {related && (related.patient.has_recipient ? !choices.length &&
                    <p className="muted">No eligible appointments found for this patient.</p> :
                    <p className="muted">This patient cannot receive In-App Notifications without an active linked Patient account.</p>)}
                {selected && <p className="reminder-appointment-summary"><strong>{selected.values.patient_name}</strong><br/>
                    {appointmentLabel(selected)}</p>}
                {readOnly && !patient && <p className="muted">The original patient or appointment is unavailable.</p>}
            </fieldset>}
            <fieldset disabled={readOnly || busy} className="reminder-section reminder-fields">
                <legend>Reminder Settings</legend>
                <label className="field">Send reminder before visit
                    <select value={draft.timing} onChange={event => set('timing', event.target.value)}>
                        {timingOptions.map(minutes => <option value={minutes} key={minutes}>{reminderTiming(minutes)}</option>)}
                        <option value="custom">Custom interval</option>
                    </select>
                </label>
                <label className="reminder-check"><input type="checkbox" checked={draft.active}
                    onChange={event => set('active', event.target.checked)}/> Active Reminder</label>
                {draft.timing === 'custom' && <label className="field">Minutes before visit
                    <input type="number" min="1" max="10080" step="1" value={draft.custom} required
                        onChange={event => set('custom', event.target.value)}/>
                </label>}
            </fieldset>
            {scheduledAt !== null && <p className={outsideWindow ? 'error' : 'muted'} role={outsideWindow ? 'alert' : undefined}>
                Scheduled notification {manilaDateTime.format(scheduledAt)} (Philippine time).
                {outsideWindow ? ' Choose a shorter interval. This time is outside the two-hour catch-up window.' :
                    scheduledAt < Date.now() && ' This time has passed. An active reminder will be posted on the next scheduler run.'}
            </p>}
            <Composer text={draft.template} onChange={value => set('template', value)}
                readOnly={readOnly || busy} values={selected?.values} contact={defaults.clinic_contact} general={general}/>
        </form>
        {error && <p role="alert" className="error">{error}</p>}
        <div className="reminder-actions">
            <button type="button" className="btn outline" disabled={busy} onClick={close}>{readOnly ? 'Close' : 'Cancel'}</button>
            {!readOnly && <button className="btn" form="reminder-rule-form"
                disabled={busy || (!general && (!selected || outsideWindow || lookup.loading || !!lookup.error))}>
                {busy ? 'Saving…' : 'Save Reminder'}</button>}
        </div>
    </Modal>;
}


export default function Reminders({ user }) {
    const writable = canWrite(user, 'reminders');
    const [search, setSearch] = useState('');
    const [filters, setFilters] = useState({ status: '', from: '', to: '' });
    const [overlay, setOverlay] = useState(null);
    const [notice, setNotice] = useState('');
    const [error, setError] = useState('');
    const [busy, setBusy] = useState(false);
    const workspace = useData(['/reminders/workspace']);
    const invalidRange = filters.from && filters.to && filters.from > filters.to;
    const query = new URLSearchParams(Object.entries(filters).filter(([, value]) => value));
    const deliveryPath = '/reminders/deliveries' + (query.size ? '?' + query.toString() : '');
    const history = useData(invalidRange ? [] : [deliveryPath]);
    const data = workspace.data['/reminders/workspace'];
    const deliveries = history.data[deliveryPath] || [];
    const rules = (data?.rules || []).filter(row => [
        row.id, reminderTiming(row.minutes_before), row.template, row.patient_name, row.active ? 'Active' : 'Inactive',
    ].some(value => String(value ?? '').toLowerCase().includes(search.trim().toLowerCase())));
    function refreshed(message) {
        setOverlay(null);
        setNotice(message);
        workspace.refresh();
        history.refresh();
    }
    async function change(task, message) {
        if (busy) return;
        setBusy(true);
        setError('');
        setNotice('');
        try { await task(); refreshed(message); }
        catch (failure) { setError(failure.message); }
        finally { setBusy(false); }
    }
    const open = (kind, row) => { setError(''); setNotice(''); setOverlay({ kind, row }); };
    const close = () => { if (!busy) { setError(''); setOverlay(null); } };
    const dateFilter = (key, label) => <label className="field">{label}
        <input type="date" value={filters[key]} onChange={event => setFilters({ ...filters, [key]: event.target.value })}/>
    </label>;
    return <div className="reminder-workspace">
        <Heading title="Reminder Settings" description="Manage automatic in-app appointment reminders for patients.">
            {writable && data && <button className="btn" onClick={() => open('create')}>+ Create Reminder</button>}
        </Heading>
        {(error && !overlay || workspace.error) && <p className="error" role="alert">{error || workspace.error}</p>}
        {notice && <p className="notice" role="status">{notice}</p>}
        <div className="reminder-overview">
            <Stat label="Active Reminders" value={data?.totals.active ?? dash} note="Rules"/>
            <Stat label="Notifications Today" value={data?.totals.notifications_today ?? dash} note="Published in app"/>
            <Stat label="Failed Notifications" value={data?.totals.failed ?? dash} note="Delivery history"/>
        </div>
        <section className="reminder-info">
            <h2>In-App Notifications</h2>
            <p>Appointment reminders are automatically delivered to the patient’s dashboard.</p>
        </section>
        <section className="card reminder-card">
            <div className="reminder-section-heading"><h2>Reminder Rules</h2>
                <input type="search" aria-label="Search reminder rules" placeholder="Search reminder rules" value={search} onChange={event => setSearch(event.target.value)}/>
            </div>
            <div className="reminder-table"><table>
                <thead><tr><th>ID</th><th>Reminder timing</th><th>Message template</th><th>Status</th><th>Actions</th></tr></thead>
                <tbody>{rules.map(row => <tr key={row.id}>
                    <td>#{row.id}</td><td>{reminderTiming(row.minutes_before)}<small className="reminder-rule-scope">
                        {row.appointment_specific ? [row.patient_name, row.target_appointment_id && '#' + row.target_appointment_id].filter(Boolean).join(' · ')
                            || 'Appointment unavailable' : 'Clinic-wide'}</small></td>
                    <td className="reminder-excerpt">{row.template}</td>
                    <td><Status value={row.active ? 'Active' : 'Inactive'}/></td>
                    <td><div className="reminder-row-actions">
                        <button className="btn outline" onClick={() => open('view', row)}>View</button>
                        {writable && <>
                            <button className="btn outline" onClick={() => open('edit', row)}>Edit</button>
                            <button className="btn outline" disabled={busy} onClick={() => change(
                                () => api('/records/reminders/' + row.id, { method: 'PUT', body: JSON.stringify({ active: !row.active }) }),
                                row.active ? 'Reminder deactivated.' : 'Reminder activated.')}>{row.active ? 'Deactivate' : 'Activate'}</button>
                            {user.role === 'OWNER' && <button className="btn outline record-delete" onClick={() => open('delete', row)}>Delete</button>}
                        </>}
                    </div></td>
                </tr>)}</tbody>
            </table></div>
            {!rules.length && !workspace.error && <p className="empty">{workspace.loading ? 'Loading reminders…' : search ? 'No matching reminders.' : 'No reminder rules yet.'}</p>}
        </section>
        <section className="card reminder-card">
            <div className="reminder-section-heading"><h2>Reminder Delivery History</h2>
                <button className="btn outline" disabled={history.loading || !!invalidRange} onClick={() => {
                    history.refresh(); workspace.refresh();
                }}>Refresh Deliveries</button>
            </div>
            <div className="reminder-history-filters">
                <label className="field">Status<select value={filters.status} onChange={event => setFilters({ ...filters, status: event.target.value })}>
                    <option value="">All statuses</option>{statuses.map(status => <option key={status} value={status}>{statusLabel(status)}</option>)}</select></label>
                {dateFilter('from', 'From date')}{dateFilter('to', 'To date')}
            </div>
            {(invalidRange || history.error) && <p className="error" role="alert">{invalidRange ? 'Choose an end date on or after the start date.' : history.error}</p>}
            {!invalidRange && <div className="reminder-table"><table>
                <thead><tr><th>Patient</th><th>Appointment</th><th>Reminder rule</th><th>Scheduled</th><th>Available</th><th>Status</th><th>Details</th><th>Actions</th></tr></thead>
                <tbody>{deliveries.map(row => <tr key={row.id}>
                    <td>{row.patient_name || dash}</td><td>#{row.appointment_id}</td><td>#{row.reminder_id}</td>
                    <td>{formatAppointmentInstant(row.scheduled_for)}</td><td>{formatAppointmentInstant(row.available_at)}</td>
                    <td><Status value={statusLabel(row.status)}/></td><td>{row.detail || dash}</td>
                    <td><button className="btn outline" onClick={() => open('delivery', row)}>View Details</button></td>
                </tr>)}</tbody>
            </table></div>}
            {!invalidRange && !deliveries.length && !history.error && <p className="empty">{history.loading ? 'Loading deliveries…' : 'No matching deliveries.'}</p>}
        </section>
        {data && ['create', 'edit', 'view'].includes(overlay?.kind) && <RuleDialog row={overlay.row}
            readOnly={overlay.kind === 'view'} defaults={data.defaults} close={close} saved={refreshed}/>}
        {overlay?.kind === 'delete' && <Modal title="Delete reminder rule?" className="reminder-modal" close={close}>
            <p>Rules with delivery history can be deactivated to preserve existing records.</p>
            {error && <p className="error" role="alert">{error}</p>}
            <div className="reminder-actions"><button className="btn outline" disabled={busy} onClick={close}>Cancel</button>
                <button className="btn danger" disabled={busy} onClick={() => change(
                    () => api('/records/reminders/' + overlay.row.id, { method: 'DELETE' }), 'Reminder deleted.')}>Delete</button></div>
        </Modal>}
        {overlay?.kind === 'delivery' && <Modal title="Reminder delivery details" className="reminder-modal" close={close}>
            <dl className="reminder-detail">
                <dt>Patient</dt><dd>{overlay.row.patient_name || dash}</dd>
                <dt>Appointment</dt><dd>#{overlay.row.appointment_id} · {formatAppointmentInstant(overlay.row.visit_start)}</dd>
                <dt>Reminder rule</dt><dd>#{overlay.row.reminder_id}</dd>
                <dt>Status</dt><dd><Status value={statusLabel(overlay.row.status)}/></dd>
                <dt>Scheduled</dt><dd>{formatAppointmentInstant(overlay.row.scheduled_for)}</dd>
                <dt>Available in Patient Dashboard</dt><dd>{formatAppointmentInstant(overlay.row.available_at)}</dd>
                <dt>Read</dt><dd>{formatAppointmentInstant(overlay.row.read_at)}</dd>
                <dt>Details</dt><dd>{overlay.row.detail || dash}</dd>
            </dl>
        </Modal>}
    </div>;
}
