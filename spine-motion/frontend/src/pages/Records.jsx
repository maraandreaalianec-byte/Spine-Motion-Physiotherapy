import React, { useEffect, useRef, useState } from 'react';
import Calendar from '../components/Calendar';
import { canView, canWrite } from '../services/permissions';
import { Link } from 'react-router-dom';
import modules from '../services/modules.json';
import { api, today, money } from '../services/api';
import { appointmentPayload } from '../services/appointmentServices';
import { clinicScheduleForDate, isClinicAppointmentTime, isSameAppointmentTime } from '../services/appointmentSchedule';
import { filterPatients } from '../services/patientSearch';
import { formatConsentDate, formatDateOfBirth } from '../services/dateFormatting';
import { formatAppointmentDate, formatAppointmentTime } from '../services/appointmentDisplay';
import { useData, Heading, Modal, Display, Status } from '../components/Common';
const statusField = { key: 'status', label: 'Status', type: 'text' };
const titles = {
    patients: 'Register patient', appointments: 'Create appointment', bills: 'Create bill', payments: 'Record payment', notes: 'New session note', programs: 'Assign exercise', messages: 'Send message', income: 'Record income', expenses: 'Record expense', users: 'Create account'
};
export default function Records({ module, user }) {
    const m = modules[module], patient = user.role === 'PATIENT', owner = user.role === 'OWNER';
    // Load this module and the related records used by dropdown fields.
    const refsNeeded = [...new Set(m.fields.filter(f => f.type === 'ref').map(f => f.ref))];
    const paths = [...new Set([module, ...refsNeeded.filter(t => canView(user, t))])].map(x => '/records/' + x);
    if (module === 'reminders' && owner) paths.push('/reminders/deliveries');
    if (!patient && refsNeeded.includes('patients') && canView(user, 'patients')) {
        paths.push('/records/patients/archived-references');
    }
    const { data, error, loading, refresh } = useData(paths);
    const records = data['/records/' + module] || [];
    const refs = Object.fromEntries(refsNeeded.map(t => [t, data['/records/' + t] || []]));
    if (refs.patients && data['/records/patients/archived-references']?.length) {
        const patients = [...refs.patients, ...data['/records/patients/archived-references']];
        refs.patients = [...new Map(patients.map(row => [row.id, row])).values()];
    }
    const [q, setQ] = useState(''), [status, setStatus] = useState(''), [start, setStart] = useState(''), [end, setEnd] = useState(''), [form, setForm] = useState(null), [detail, setDetail] = useState(null), [err, setErr] = useState(''), [busy, setBusy] = useState(false), [patientSearch, setPatientSearch] = useState(''), [patientResultsOpen, setPatientResultsOpen] = useState(false), [activePatientIndex, setActivePatientIndex] = useState(-1);
    const [deleteTarget, setDeleteTarget] = useState(null), [deleteStep, setDeleteStep] = useState(0), [deleteBusy, setDeleteBusy] = useState(false), [deleteError, setDeleteError] = useState(''), [deleteSuccess, setDeleteSuccess] = useState('');
    const [cancelTarget, setCancelTarget] = useState(null), [cancelBusy, setCancelBusy] = useState(false), [cancelError, setCancelError] = useState(''), [cancelSuccess, setCancelSuccess] = useState('');
    const [patientAction, setPatientAction] = useState(null);
    const deleteInFlight = useRef(false);
    const [receipt, setReceipt] = useState(null);
    useEffect(() => {
        if (module !== 'appointments') return undefined;
        window.addEventListener('focus', refresh);
        return () => window.removeEventListener('focus', refresh);
    }, [module, refresh]);
    const appointmentSchedule = module === 'appointments' && form
        ? clinicScheduleForDate(form.visit_date)
        : null;
    const currentAppointment = module === 'appointments' && form?.id
        ? records.find(row => String(row.id) === String(form.id))
        : null;
    const unchangedAppointmentTime = currentAppointment && form.visit_date === currentAppointment.visit_date
        && isSameAppointmentTime(form.visit_time, currentAppointment.visit_time);
    const serviceNames = [...new Set(refs.services?.map(service => service.name).filter(Boolean))];
    const patientMatches = filterPatients((refs.patients || []).filter(row => !row.archived_at), patientSearch);
    let visible = m.fields.filter(f => ![
        'password', 'instructions', 'subjective', 'objective', 'assessment', 'plan', 'template', 'description', 'reason', 'meeting_link', 'address', 'consent_date'
    ].includes(f.key));
    if (module === 'bills')
        visible = [...visible.filter(f => f.key !== 'discount'), { key: 'paid', label: 'Paid', type: 'number' }, { key: 'balance', label: 'Balance', type: 'number' }, statusField];
    if (module === 'messages')
        visible = [{ key: 'sender', label: 'Sender', type: 'text' }, ...visible, { key: 'created_at', label: 'Sent', type: 'text' }];
    if (patient)
        visible = visible.filter(f => f.key !== 'patient_id');
    const dateField = m.fields.find(f => f.type === 'date')?.key;
    // Apply keyword, status, and date-range filters.
    const rows = records.filter(r => (!q || JSON.stringify(r).toLowerCase().includes(q.toLowerCase()) || visible.some(f => f.type === 'ref' && (refs[f.ref] || []).some(x => String(x.id) === String(r[f.key]) && String(x.name || '').toLowerCase().includes(q.toLowerCase())))) && (!status || r.status === status) && (!start || String(r[dateField]) >= start) && (!end || String(r[dateField]) <= end));
    // Control which actions appear in the UI. The API also checks permissions.
    const writable = canWrite(user, module);
    const editable = writable && !patient && !['bills', 'payments', 'messages'].includes(module);
    const confirmDeletion = module === 'patients' || module === 'appointments';
    const deletionLabel = module === 'patients' ? 'patient record' : 'appointment';
    const removingByArchive = module === 'patients' && patientAction === 'archive';
    const deletable = confirmDeletion
        ? !patient && canView(user, module)
        : owner && !['users', 'bills', 'payments', 'messages'].includes(module);
    function begin(row) {
        setErr('');
        setReceipt(null);
        if (module === 'appointments' && !patient && !row) {
            setPatientSearch('');
            setPatientResultsOpen(false);
            setActivePatientIndex(-1);
        }
        const next = row ? { ...row, password: '' } : Object.fromEntries(m.fields.map(f => [f.key, f.type === 'date' ? today() : f.type === 'checkbox' ? f.key === 'active' : f.type === 'select' ? f.ref.split(',')[0] : '']));
        if (row && module === 'appointments' && next.visit_type !== 'Online') next.meeting_link = '';
        if (row && module === 'appointments') {
            const service = refs.services.find(item => String(item.id) === String(row.service_id));
            next.service_id = row.service_name || service?.name || '';
        }
        setForm(next);
    }
    let formFields = m.fields.filter(f => !(module === 'bills' && ['patient_id', 'amount'].includes(f.key)) && !(patient && ['patient_id', 'status', 'meeting_link'].includes(f.key)));
    // Submit a new or edited record to the backend, then refresh the list.
    async function save(e) {
        e.preventDefault();
        setBusy(true);
        setErr('');
        try {
            let v = Object.fromEntries(formFields.map(f => [f.key, form[f.key]]));
            if (module === 'appointments' && !patient && !form.id && !form.patient_id) {
                throw new Error('Select a patient from the search results.');
            }
            if (module === 'appointments') {
                if (!unchangedAppointmentTime) {
                    const schedule = clinicScheduleForDate(v.visit_date);
                    if (schedule.closed) {
                        throw new Error('Clinic is closed on Sundays.');
                    }
                    if (!isClinicAppointmentTime(v.visit_date, v.visit_time)) {
                        throw new Error('Select an available appointment time during clinic hours.');
                    }
                }
                const current = currentAppointment;
                const currentServiceUnchanged = current && String(v.service_id) === String(current.service_name || '');
                if (!currentServiceUnchanged && !canView(user, 'services')) {
                    throw new Error('Your account needs View access to Services and rates before scheduling appointments.');
                }
                if (!currentServiceUnchanged && !Object.prototype.hasOwnProperty.call(data, '/records/services')) {
                    throw new Error('Services and rates data is unavailable. Refresh and try again before scheduling.');
                }
                v = appointmentPayload(v, refs.services || [], current);
            }
            if (module === 'appointments' && patient)
                v.status = 'Pending';
            if (module === 'bills' && !v.discount)
                v.discount = 0;
            const path = '/records/' + module + (form.id ? '/' + form.id : '');
            const method = form.id ? 'PUT' : 'POST';
            if (module === 'expenses' && receipt) {
                if (receipt.size === 0 || receipt.size > 5 * 1024 * 1024) throw new Error('Choose a receipt file up to 5 MB.');
                const body = new FormData();
                body.append('record', new Blob([JSON.stringify(v)], { type: 'application/json' }));
                body.append('receipt', receipt);
                await api(path, { method, body });
            } else {
                await api(path, { method, body: JSON.stringify(v) });
            }
            setForm(null);
            refresh();
        }
        catch (e) {
            setErr(e.message);
        }
        finally {
            setBusy(false);
        }
    }
    // Ask for confirmation before requesting record deletion.
    async function del(row) {
        if (confirmDeletion) {
            if (!deletable || deleteInFlight.current) return;
            if (module === 'patients') {
                deleteInFlight.current = true;
                setDeleteBusy(true);
                setErr('');
                setDeleteSuccess('');
                try {
                    const preview = await api(`/records/patients/${row.id}/removal-preview`);
                    if (!['archive', 'delete'].includes(preview?.action)) {
                        throw new Error('The server did not confirm how this patient can be removed. Refresh and try again.');
                    }
                    setPatientAction(preview.action);
                } catch (e) {
                    setErr(e.message);
                    return;
                } finally {
                    deleteInFlight.current = false;
                    setDeleteBusy(false);
                }
            }
            setDeleteTarget(row);
            setDeleteStep(1);
            setDeleteError('');
            setDeleteSuccess('');
            return;
        }
        if (!confirm(`Delete record #${row.id}? This will be recorded in the audit log.`))
            return;
        try {
            await api('/records/' + module + '/' + row.id, { method: 'DELETE' });
            refresh();
        }
        catch (e) {
            setErr(e.message);
        }
    }
    function closeDeletion() {
        if (deleteInFlight.current) return;
        setDeleteTarget(null);
        setDeleteStep(0);
        setDeleteError('');
        setPatientAction(null);
    }
    async function executeDeletion() {
        if (!deletable || !deleteTarget || deleteStep !== 2 || deleteInFlight.current) return;
        deleteInFlight.current = true;
        setDeleteBusy(true);
        setDeleteError('');
        try {
            const path = `/records/${module}/${deleteTarget.id}`;
            const result = await api(module === 'patients' ? `${path}?patientAction=${patientAction}` : path, { method: 'DELETE' });
            setDeleteTarget(null);
            setDeleteStep(0);
            setPatientAction(null);
            const patientSuccess = result?.archived
                ? 'Patient archived. Protected history was retained.'
                : 'Patient record permanently deleted.';
            setDeleteSuccess(module === 'patients' ? patientSuccess : 'Appointment deleted successfully.');
            refresh();
        }
        catch (e) {
            if (module === 'patients' && e.status === 409) {
                setDeleteTarget(null);
                setDeleteStep(0);
                setPatientAction(null);
                setErr(e.message);
                refresh();
            } else {
                setDeleteError(e.message);
            }
        }
        finally {
            deleteInFlight.current = false;
            setDeleteBusy(false);
        }
    }
    async function retryReminder(id) {
        setErr('');
        try {
            await api(`/reminders/deliveries/${id}/retry`, { method: 'POST' });
            refresh();
        } catch (e) {
            setErr(e.message);
        }
    }
    async function cancelPatientAppointment() {
        if (!patient || module !== 'appointments' || !cancelTarget
            || cancelTarget.status !== 'Pending' || cancelBusy) return;
        setCancelBusy(true);
        setCancelError('');
        try {
            await api(`/appointments/${cancelTarget.id}/cancel`, { method: 'POST' });
            setCancelTarget(null);
            setCancelSuccess('Appointment cancelled successfully.');
            refresh();
        } catch (e) {
            setCancelError(e.message);
        } finally {
            setCancelBusy(false);
        }
    }
    return <><Heading title={patient && module === 'appointments' ? 'My appointments' : m.title} description={`${records.length} records · ${patient ? 'Your clinic portal' : 'Clinic workspace'}`}>
        {writable && <button className="btn" onClick={() => begin()}>＋ {patient && module === 'appointments' ? 'Request appointment' : titles[module] || 'Add record'}</button>}
    </Heading>{deleteSuccess && <div className="notice" role="status">{deleteSuccess}</div>}{cancelSuccess && <div className="notice" role="status">{cancelSuccess}</div>}{module === 'bills' && <div className="notice">Bills are generated from completed visits. Payments update balances automatically. {patient ? '' : 'Select Payment history to record a payment.'}</div>}{module === 'appointments' && <div className="notice">
        {patient ? 'New requests are pending until the clinic approves them.' : 'Use Edit to approve, decline, reschedule or complete appointments. Time conflicts are checked by the server.'}
    </div>}{module === 'appointments' && (!loading || deleteSuccess) && <Calendar
        rows={records}
        patients={refs.patients}
        services={refs.services}
        open={setDetail}
        patient={patient}
    />} {error && <div className="error">{error}</div>}{err && !form && <div className="error">{err}</div>}<section className="card">
        <div className="toolbar">
            <input
                aria-label="Search records"
                placeholder="Search records…"
                value={q}
                onChange={e => setQ(e.target.value)}
            />
            {records.some(r => r.status) && <select
                    aria-label="Filter status"
                    style={{ width: 150 }}
                    value={status}
                    onChange={e => setStatus(e.target.value)}
                >
                <option value="">All statuses</option>
                {[...new Set(records.map(r => r.status))].map(s => <option key={s}>{s}</option>)}
            </select>}
            {dateField && <>
                <input
                    aria-label="Start date"
                    style={{ width: 150 }}
                    type="date"
                    value={start}
                    onChange={e => setStart(e.target.value)}
                />
                <input
                    aria-label="End date"
                    style={{ width: 150 }}
                    type="date"
                    value={end}
                    onChange={e => setEnd(e.target.value)}
                />
            </>}
        </div>
        {loading ? <p className="empty">Loading records…</p> : <div className="tablewrap">
            <table>
                <thead>
                    <tr>
                        <th>ID</th>
                        {visible.map(f => <th key={f.key}>{f.label}</th>)}
                        <th>Actions</th>
                    </tr>
                </thead>
                <tbody>
                    {rows.map(r => <tr key={r.id}>
                        <td>#{r.id}</td>
                        {visible.map(f => <td key={f.key}>
                            {module === 'appointments' && f.key === 'visit_date'
                                ? formatAppointmentDate(r[f.key])
                                : module === 'appointments' && f.key === 'visit_time'
                                    ? formatAppointmentTime(r[f.key])
                                    : module === 'patients' && f.key === 'birth_date'
                                        ? formatDateOfBirth(r[f.key])
                                        : <Display field={f} value={r[f.key]} refs={refs} record={r}/>}
                        </td>)}
                        <td>
                            <div className="actions">
                                {module === 'patients' && !patient ? <Link className="btn outline" to={'/patients/' + r.id}>Profile</Link> : <button className="btn outline" onClick={() => setDetail(r)}>View</button>}
                                {editable && <button className="btn outline" onClick={() => begin(r)}>Edit</button>}
                                {patient && module === 'appointments' && r.status === 'Pending' && <button
                                    type="button"
                                    className="btn danger"
                                    onClick={() => {
                                        setCancelError('');
                                        setCancelSuccess('');
                                        setCancelTarget(r);
                                    }}
                                >Cancel Appointment</button>}
                                {deletable && <button type="button" className={confirmDeletion ? 'btn record-delete' : 'btn danger'} disabled={module === 'patients' && deleteBusy} onClick={() => del(r)}>Delete</button>}
                                {module === 'payments' && <button className="btn outline" onClick={() => {
        setDetail(r);
    }}>Receipt details</button>}
                            </div>
                        </td>
                    </tr>)}
                </tbody>
            </table>
            {!rows.length && <p className="empty">No matching records. {writable ? 'Use the add button to get started.' : ''}</p>}
        </div>}
    </section>{deleteTarget && <Modal
        title={deleteStep === 1
            ? `${removingByArchive ? 'Archive' : 'Delete'} ${deletionLabel}?`
            : module === 'patients'
                ? (removingByArchive ? 'Confirm patient archival' : 'Confirm patient deletion')
                : 'Confirm appointment deletion'}
        close={closeDeletion}>
        <div className="stack">
            {deleteStep === 1 ? <>
                <p>{module === 'patients'
                    ? (removingByArchive
                        ? 'This patient has protected history or is already archived. Archiving removes the patient from active records and keeps the database record and its history.'
                        : 'Permanently delete this patient record and any linked patient login?')
                    : `Are you sure you want to delete this ${deletionLabel}?`}</p>
                {module === 'patients' ? <p>
                    <strong>Patient ID:</strong> #{deleteTarget.id}<br/>
                    <strong>Full name:</strong> {deleteTarget.name}
                </p> : <p>
                    <strong>Appointment ID:</strong> #{deleteTarget.id}<br/>
                    <strong>Patient:</strong> {refs.patients?.find(row => String(row.id) === String(deleteTarget.patient_id))?.name || `#${deleteTarget.patient_id}`}<br/>
                    <strong>Service:</strong> {deleteTarget.service_name || refs.services?.find(row => String(row.id) === String(deleteTarget.service_id))?.name || `#${deleteTarget.service_id}`}<br/>
                    <strong>Date:</strong> {deleteTarget.visit_date}<br/>
                    <strong>Time:</strong> {String(deleteTarget.visit_time).slice(0, 5)}
                </p>}
            </> : <p>{module === 'patients'
                ? (removingByArchive
                    ? 'Archive this patient and retain their protected history?'
                    : 'Are you absolutely sure you want to permanently delete this patient record?')
                : `Are you absolutely sure you want to delete this ${deletionLabel}?`}</p>}
            {deleteError && <p className="error" role="alert">{deleteError}</p>}
            <div className="formactions">
                <button type="button" className="btn outline" disabled={deleteBusy} onClick={closeDeletion}>Cancel</button>
                {deleteStep === 1 ? <button type="button" className="btn record-delete" onClick={() => setDeleteStep(2)}>Yes, continue</button> : <button
                    type="button"
                    className="btn record-delete"
                    disabled={deleteBusy}
                    onClick={executeDeletion}
                >{removingByArchive
                    ? (deleteBusy ? 'Archiving…' : 'Yes, archive')
                    : (deleteBusy ? 'Deleting…' : 'Yes, delete')}</button>}
            </div>
        </div>
    </Modal>}{cancelTarget && <Modal
        title="Cancel Appointment"
        close={() => {
            if (!cancelBusy) setCancelTarget(null);
        }}>
        <div className="stack">
            <p>Are you sure you want to cancel this appointment? Your appointment request will be withdrawn from the clinic's pending appointment queue.</p>
            {cancelError && <p className="error" role="alert">{cancelError}</p>}
            <div className="formactions">
                <button type="button" className="btn outline" disabled={cancelBusy} onClick={() => setCancelTarget(null)}>Keep Appointment</button>
                <button type="button" className="btn danger" disabled={cancelBusy} onClick={cancelPatientAppointment}>
                    {cancelBusy ? 'Cancelling…' : 'Confirm Cancellation'}
                </button>
            </div>
        </div>
    </Modal>}{form && <Modal title={form.id ? 'Edit record' : patient && module === 'appointments' ? 'Request appointment' : titles[module] || 'New record'} close={() => setForm(null)}>
        <form onSubmit={save}>
            {err && <p className="error">{err}</p>}
            {module === 'appointments' && <section className="appointment-hours-panel" aria-label="Clinic Operating Hours">
                <div className="appointment-hours-heading">
                    <svg aria-hidden="true" viewBox="0 0 24 24" focusable="false">
                        <circle cx="12" cy="12" r="9"/>
                        <path d="M12 7v5l3 2"/>
                    </svg>
                    <strong>Clinic Operating Hours</strong>
                </div>
                <div className="appointment-hours-list">
                    <div><span>Monday to Friday</span><strong>6:00 PM – 8:00 PM</strong></div>
                    <div><span>Saturday</span><strong>9:00 AM – 6:00 PM</strong></div>
                    <div className="closed-hours"><span>Sunday</span><strong>Closed</strong></div>
                </div>
            </section>}
            <div className={module === 'appointments' ? 'formgrid appointment-formgrid' : 'formgrid'}>
                {formFields.map(f => {
        if (module === 'appointments' && f.key === 'meeting_link' && form.visit_type !== 'Online') return null;
        if (module === 'expenses' && f.key === 'receipt_name') return <div key={f.key} className="field">
            <label htmlFor="expense-receipt">Receipt attachment</label>
            <input id="expense-receipt" type="file" onChange={event => setReceipt(event.target.files[0] || null)}/>
            {form.receipt_name && !receipt && <small className="muted">{form.receipt_name}</small>}
        </div>;
        let options = f.type === 'ref' ? (refs[f.ref] || []) : [];
        if (f.ref === 'patients') {
            const originalPatientId = records.find(row => row.id === form.id)?.[f.key];
            options = options.filter(row => !row.archived_at || String(row.id) === String(originalPatientId));
        }
        if (module === 'bills' && f.key === 'appointment_id')
            options = options.filter(a => a.status === 'Completed');
        if (module === 'payments' && f.key === 'bill_id')
            options = options.filter(b => Number(b.balance) > 0);
        let value = form[f.key] ?? '';
        const change = v => setForm(old => ({ ...old, [f.key]: v }));
        const searchablePatient = module === 'appointments' && !patient && !form.id && f.key === 'patient_id';
        return <div key={f.key} className={'field ' + (f.type === 'textarea' ? 'wide' : '')}>
                        <label htmlFor={f.key}>{f.label}{f.required ? ' *' : ''}</label>
                        {searchablePatient ? <div className="patient-search">
                            <input
                                id={f.key}
                                type="search"
                                role="combobox"
                                aria-autocomplete="list"
                                aria-expanded={patientResultsOpen}
                                aria-controls="appointment-patient-results"
                                aria-activedescendant={activePatientIndex >= 0 && patientMatches[activePatientIndex] ? `patient-option-${patientMatches[activePatientIndex].id}` : undefined}
                                autoComplete="off"
                                placeholder="Search patient by name..."
                                required={f.required}
                                value={patientSearch}
                                onFocus={() => setPatientResultsOpen(true)}
                                onBlur={() => {
                                    setPatientResultsOpen(false);
                                    setActivePatientIndex(-1);
                                }}
                                onKeyDown={e => {
                                    if (e.key === 'ArrowDown' && patientMatches.length) {
                                        e.preventDefault();
                                        setPatientResultsOpen(true);
                                        setActivePatientIndex(index => Math.min(index + 1, patientMatches.length - 1));
                                    } else if (e.key === 'ArrowUp' && patientMatches.length) {
                                        e.preventDefault();
                                        setActivePatientIndex(index => Math.max(index - 1, 0));
                                    } else if (e.key === 'Enter' && patientResultsOpen && patientMatches.length) {
                                        e.preventDefault();
                                        const selected = patientMatches[Math.max(activePatientIndex, 0)];
                                        change(String(selected.id));
                                        setPatientSearch(selected.name);
                                        setPatientResultsOpen(false);
                                        setActivePatientIndex(-1);
                                    } else if (e.key === 'Escape') {
                                        setPatientResultsOpen(false);
                                        setActivePatientIndex(-1);
                                    }
                                }}
                                onChange={e => {
                                    setPatientSearch(e.target.value);
                                    setPatientResultsOpen(true);
                                    setActivePatientIndex(-1);
                                    change('');
                                }}
                            />
                            {patientResultsOpen && <div id="appointment-patient-results" className="patient-search-results" role="listbox">
                                {patientMatches.length
                                    ? patientMatches.map((item, index) => <button
                                        key={item.id}
                                        type="button"
                                        id={`patient-option-${item.id}`}
                                        className={'patient-search-option' + (activePatientIndex === index ? ' active' : '')}
                                        role="option"
                                        aria-selected={String(form.patient_id) === String(item.id)}
                                        onMouseDown={e => e.preventDefault()}
                                        onClick={() => {
                                            change(String(item.id));
                                            setPatientSearch(item.name);
                                            setPatientResultsOpen(false);
                                            setActivePatientIndex(-1);
                                        }}
                                        onMouseEnter={() => setActivePatientIndex(index)}
                                    >{item.name}</button>)
                                    : <div className="patient-search-empty" role="status">No matching patients found</div>}
                            </div>}
                        </div> : module === 'appointments' && f.key === 'service_id' ? <select id={f.key} required={f.required} value={value} onChange={e => change(e.target.value)}>
                            <option value="">Select a service</option>
                            {serviceNames.map(name => <option key={name} value={name}>{name}</option>)}
                            {value && !serviceNames.includes(value) && <option value={value}>{value}</option>}
                        </select> : module === 'appointments' && f.key === 'visit_type' ? <select
                            id={f.key}
                            required={f.required}
                            value={value}
                            onChange={e => setForm(current => ({
                                ...current,
                                visit_type: e.target.value,
                                meeting_link: '',
                            }))}
                        >{f.ref.split(',').map(s => <option key={s}>{s}</option>)}</select> : module === 'appointments' && f.key === 'meeting_link' ? <input
                            id={f.key}
                            type="url"
                            required={f.required}
                            value={value}
                            onChange={e => change(e.target.value)}
                        /> : module === 'appointments' && f.key === 'visit_time' ? <>
                            <select
                                id={f.key}
                                required={f.required}
                                disabled={!form.visit_date || (appointmentSchedule.closed && !unchangedAppointmentTime)}
                                value={isClinicAppointmentTime(form.visit_date, value) ? String(value).slice(0, 5) : value}
                                onChange={e => change(e.target.value)}
                            >
                                <option value="">Select appointment time.</option>
                                {unchangedAppointmentTime && !isClinicAppointmentTime(form.visit_date, value)
                                    && <option value={value}>{value} (current appointment)</option>}
                                {appointmentSchedule.times.map(time => <option key={time.value} value={time.value}>{time.label}</option>)}
                            </select>
                            <small className="appointment-time-feedback" role={appointmentSchedule.closed ? 'status' : undefined}>
                                {appointmentSchedule.closed
                                    ? 'The clinic is closed on Sundays. Please select another appointment date.'
                                    : ''}
                            </small>
                        </> : f.type === 'ref' ? <select id={f.key} required={f.required} value={value} onChange={e => change(e.target.value)}>
                            <option value="">Select…</option>
                            {options.map(o => <option key={o.id} value={o.id}>
                                {o.name || (f.key === 'appointment_id' && o.service_name
                                    ? `${o.visit_date} · ${o.service_name} #${o.id}`
                                    : `${o.visit_date || o.bill_date || ''} #${o.id}${o.balance != null ? ' · ' + money(o.balance) + ' balance' : ''}`)}
                            </option>)}
                        </select> : f.type === 'select' ? <select
                            id={f.key}
                            value={value}
                            disabled={module === 'appointments' && f.key === 'status' && value === 'Cancelled'}
                            onChange={e => change(e.target.value)}
                        >{f.ref.split(',').map(s => <option key={s}>{s}</option>)}</select> : f.type === 'textarea' ? <textarea id={f.key} required={f.required} value={value} onChange={e => change(e.target.value)}/> : f.type === 'checkbox' ? <input
                            id={f.key}
                            type="checkbox"
                            checked={!!value}
                            required={f.required}
                            onChange={e => change(e.target.checked)}
                        /> : <input
                            id={f.key}
                            type={f.type}
                            required={f.required || f.key === 'password' && !form.id}
                            min={f.type === 'number' ? 0 : undefined}
                            step={f.type === 'number' ? '0.01' : undefined}
                            value={f.type === 'time' ? String(value).slice(0, 5) : value}
                            onChange={e => {
                                const nextValue = e.target.value;
                                if (module === 'appointments' && f.key === 'visit_date') {
                                    setForm(current => ({
                                        ...current,
                                        visit_date: nextValue,
                                        visit_time: isClinicAppointmentTime(nextValue, current.visit_time)
                                            ? current.visit_time
                                            : '',
                                    }));
                                } else {
                                    change(nextValue);
                                }
                            }}
                        />}
                    </div>;
    })}
            </div>
            {module === 'appointments' && <p className="muted">Appointments use existing service records and rates. Add or update rates in Services and rates; creating an appointment does not set a price.</p>}
            <div className="formactions">
                <button type="button" className="btn outline" onClick={() => setForm(null)}>Cancel</button>
                <button className="btn" disabled={busy}>{busy ? 'Saving…' : 'Save record'}</button>
            </div>
        </form>
    </Modal>}{detail && <Modal title={`${m.title} · #${detail.id}`} close={() => setDetail(null)}>
        {[...m.fields.filter(f => f.key !== 'password'), ...(module === 'bills' ? [{ key: 'paid', label: 'Paid', type: 'number' }, { key: 'balance', label: 'Balance', type: 'number' }, statusField] : [])].map(f => <div className="listrow" key={f.key}>
            <span className="muted">{f.label}</span>
            <span style={{ maxWidth: '65%', whiteSpace: 'pre-wrap', overflowWrap: 'anywhere' }}>
                {module === 'appointments' && f.key === 'visit_date'
                    ? formatAppointmentDate(detail.visit_date)
                    : module === 'appointments' && f.key === 'visit_time'
                        ? formatAppointmentTime(detail.visit_time)
                        : module === 'patients' && f.key === 'birth_date'
                            ? formatDateOfBirth(detail.birth_date)
                            : module === 'patients' && f.key === 'consent_date'
                                ? formatConsentDate(detail.consent_date)
                                : <Display field={f} value={detail[f.key]} refs={refs} record={detail}/>}
            </span>
        </div>)}
        {module === 'payments' && <div className="receipt-block">
            <h2>Spine &amp; Motion Physiotherapy</h2>
            <p>Payment acknowledgement #{detail.id}</p>
            <p className="muted">Internal payment acknowledgement; not a BIR tax invoice.</p>
            <button className="btn" onClick={() => window.print()}>Print / save PDF</button>
        </div>}
        {module === 'expenses' && detail.has_receipt && <a className="btn outline"
            href={`/api/records/expenses/${detail.id}/receipt`} download>Download receipt</a>}
    </Modal>}{module === 'reminders' && owner && <section className="card">
        <div className="pagehead">
            <h2>Email reminder delivery</h2>
            <button type="button" className="btn outline" onClick={refresh} disabled={loading}>Refresh deliveries</button>
        </div>
        {(data['/reminders/deliveries'] || []).map(delivery => <div className="listrow" key={delivery.id}>
            <div><b>Appointment #{delivery.appointment_id}</b>
                <p className="muted">{delivery.detail || delivery.attempted_at || delivery.scheduled_for}</p></div>
            <Status value={delivery.status}/>
            {delivery.status === 'Failed' && <button className="btn outline"
                onClick={() => retryReminder(delivery.id)}>Retry</button>}
        </div>)}
        {!loading && !error && !data['/reminders/deliveries']?.length && <p className="empty">No email deliveries yet.</p>}
    </section>}</>;
}
