import React, { useEffect, useRef, useState } from 'react';
import { Link } from 'react-router-dom';
import { Heading, Modal, useData } from '../components/Common';
import PatientPicker from '../components/PatientPicker';
import UserAvatar from '../components/UserAvatar';
import { api, today } from '../services/api';
import { formatConsentDate, formatDateOfBirth } from '../services/dateFormatting';
import { dateOnlyValue, formatDateTime } from '../services/dateTimeFormatting';
import { formatAccountRole } from '../services/profile';
import modules from '../services/modules.json';

const accountsPath = '/records/users';
const patientsPath = '/records/patients';
const staffPermissionsPath = '/permissions/staff';
const permissionLabels = { none: 'No access', view: 'View only', edit: 'View & edit' };
const roles = ['OWNER', 'STAFF', 'PATIENT'];
const profileFields = [
    ['name', 'Full Name'],
    ['birth_date', 'Date of Birth', 'date'],
    ['sex', 'Sex'],
    ['mobile', 'Mobile Number', 'tel'],
    ['email', 'Email', 'email'],
    ['address', 'Address'],
];

function draftFor(account) {
    return {
        role: 'STAFF', active: true, consent: false, ...account,
        birth_date: dateOnlyValue(account?.birth_date), consent_date: dateOnlyValue(account?.consent_date),
        patient_id: String(account?.patient_id ?? ''), create_patient: false, password: '',
    };
}

function passwordIssue(password) {
    if (!password) return '';
    if (password.length < 12 || new TextEncoder().encode(password).length > 72) {
        return 'Use at least 12 characters and at most 72 UTF-8 bytes for the password.';
    }
    return '';
}

function accountPayload(form, account) {
    const patient = form.role === 'PATIENT';
    const newPatient = patient && form.create_patient;
    const linkedPatient = patient && !newPatient;
    const current = draftFor(account);
    if (linkedPatient && !form.patient_id) throw new Error('Select a patient from the search results.');
    if (patient && !form.patient_archived_at && (!form.consent || !form.consent_date)) {
        throw new Error('Record the patient’s privacy consent and consent date.');
    }
    const payload = {};
    const keys = ['username', 'name', 'role', 'active', ...profileFields.slice(1).map(([key]) => key)];
    if (patient) keys.push('patient_id', 'create_patient', 'consent', 'consent_date');
    if (form.role === 'STAFF') keys.push('clinical_notes_access');
    for (const key of keys) {
        if (form.patient_archived_at && ['consent', 'consent_date', ...profileFields.map(([field]) => field)].includes(key)) continue;
        if (form[key] !== undefined && (!account || form[key] !== current[key])) payload[key] = form[key];
    }
    if (payload.mobile && !/^(?:\+63|0)9[0-9]{9}$/.test(payload.mobile.replace(/[ -]/g, ''))) {
        throw new Error('Enter a valid Philippine mobile number, such as 09171234567.');
    }
    if ((payload.birth_date && payload.birth_date > today()) || (payload.consent_date && payload.consent_date > today())) {
        throw new Error('Dates must be today or earlier.');
    }
    const invalidPassword = passwordIssue(form.password);
    if (invalidPassword) throw new Error(invalidPassword);
    if (form.password) {
        payload.password = form.password;
    }
    return payload;
}

function VisibilityIcon({ visible }) {
    return <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8"
        strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
        <path d="M2 12s3.6-7 10-7 10 7 10 7-3.6 7-10 7S2 12 2 12Z"/>
        <circle cx="12" cy="12" r="3"/>
        {visible && <path d="m4 4 16 16"/>}
    </svg>;
}

function PermissionItems({ permissions }) {
    return Object.entries(permissions || {}).map(([key, value]) => <div key={key}>
        <dt>{modules[key]?.title || key}</dt><dd>{permissionLabels[value]}</dd>
    </div>);
}

function Details({ account, close }) {
    return <Modal title="View Account" close={close} className="account-modal">
        <div className="account-identity">
            <UserAvatar user={account} accountId={account.id}/>
            <div><strong>{account.name}</strong><div className="muted">@{account.username}</div></div>
        </div>
        <section>
            <h3>Personal Information</h3>
            <dl className="formgrid account-details">
                {profileFields.map(([key, label]) => <div key={key} className={key === 'address' ? 'wide' : undefined}>
                    <dt>{label}</dt><dd>{key === 'birth_date' ? formatDateOfBirth(account[key]) : account[key] || '—'}</dd>
                </div>)}
            </dl>
        </section>
        <section>
            <h3>Account Information</h3>
            <dl className="formgrid account-details">
                <div><dt>Account Role</dt><dd>{formatAccountRole(account.role)}</dd></div>
                <div><dt>Account Status</dt><dd>{account.active ? 'Active' : 'Inactive'}</dd></div>
                <div><dt>Created</dt><dd>{formatDateTime(account.created_at)}</dd></div>
                {account.must_change_password && <div><dt>Password Setup</dt><dd>Pending</dd></div>}
                {account.patient_id && <div className="wide">
                    <dt>Linked Patient</dt>
                    <dd>#{account.patient_id} · {account.patient_name}{account.patient_archived_at ? ' (Archived)' : ''}</dd>
                </div>}
            </dl>
        </section>
        {account.role === 'PATIENT' && <section>
            <h3>Consent Information</h3>
            <dl className="formgrid account-details">
                <div><dt>Privacy Consent</dt><dd>{account.consent ? 'Recorded' : 'Pending'}</dd></div>
                <div><dt>Consent Date</dt><dd>{formatConsentDate(account.consent_date)}</dd></div>
            </dl>
        </section>}
        {account.role === 'STAFF' && <section>
            <h3>Staff Permissions</h3>
            <dl className="formgrid account-details">
                <div className="wide"><dt>Authorize Clinical Documentation</dt>
                    <dd>{account.clinical_notes_access ? 'Authorized' : 'Not authorized'}</dd></div>
                <PermissionItems permissions={account.permissions}/>
            </dl>
        </section>}
        <div className="formactions"><button type="button" className="btn outline" onClick={close}>Close</button></div>
    </Modal>;
}

function AccountForm({ account, user, patients, accounts, staffPermissions, close, saved }) {
    const [form, setForm] = useState(() => draftFor(account));
    const [passwordVisible, setPasswordVisible] = useState(false);
    const [busy, setBusy] = useState(false);
    const [error, setError] = useState('');
    const inFlight = useRef(false);
    const passwordInput = useRef(null);
    const self = String(account?.id) === String(user.id);
    const patient = form.role === 'PATIENT';
    const archived = patient && Boolean(form.patient_archived_at);
    const readonlyRole = self || account?.legacy_activation_pending;
    const passwordLocked = Boolean(account && (self || account.legacy_activation_pending));
    const invalidPassword = passwordIssue(form.password);
    const occupied = new Set(accounts.filter(row => row.patient_id != null && row.id !== account?.id)
        .map(row => String(row.patient_id)));
    const eligible = patients.filter(row => !occupied.has(String(row.id)));
    const set = (key, value) => setForm(current => ({ ...current, [key]: value }));

    function choosePatient(value) {
        const linked = eligible.find(row => String(row.id) === String(value));
        if (!linked) {
            set('patient_id', '');
            return;
        }
        const profile = Object.fromEntries(profileFields.map(([key, , type]) =>
            [key, type === 'date' ? dateOnlyValue(linked[key]) : linked[key] ?? '']));
        setForm(current => ({ ...current, ...profile, patient_id: String(linked.id),
            consent: linked.consent, consent_date: dateOnlyValue(linked.consent_date), patient_archived_at: null,
        }));
    }

    function choosePatientMode(create) {
        setForm(current => ({ ...current, create_patient: create, patient_id: '', patient_archived_at: null,
            ...(create ? { consent: false, consent_date: '' } : {}),
        }));
    }

    function generate() {
        const bytes = window.crypto.getRandomValues(new Uint8Array(24));
        set('password', Array.from(bytes, byte => byte.toString(16).padStart(2, '0')).join(''));
    }

    function togglePasswordVisibility() {
        const input = passwordInput.current;
        const start = input?.selectionStart ?? null;
        const end = input?.selectionEnd ?? null;
        setPasswordVisible(current => !current);
        window.requestAnimationFrame(() => {
            const current = passwordInput.current;
            if (!current) return;
            current.focus({ preventScroll: true });
            if (start !== null && end !== null) current.setSelectionRange(start, end);
        });
    }

    async function submit(event) {
        event.preventDefault();
        if (inFlight.current) return;
        inFlight.current = true;
        setBusy(true);
        setError('');
        try {
            const payload = accountPayload(form, account);
            const result = await api(account ? accountsPath + '/' + account.id : accountsPath, {
                method: account ? 'PUT' : 'POST', body: JSON.stringify(payload),
            });
            saved(account, form.username.trim(), account ? '' : result.temporaryPassword || payload.password);
        } catch (failure) {
            setError(failure.message);
        } finally {
            inFlight.current = false;
            setBusy(false);
        }
    }

    return <Modal title={account ? 'Edit Account' : 'Create Account'} className="account-modal"
        close={() => { if (!inFlight.current) close(); }}>
        <form onSubmit={submit}>
            <div className="account-feedback" aria-live="polite">{error && <p className="error" role="alert">{error}</p>}</div>
            <fieldset disabled={busy} className="account-form-fields">
                <section>
                    <h3>Account Information</h3>
                    <div className="formgrid">
                        <label className="field">Account Role
                            <select value={form.role} disabled={readonlyRole} onChange={e => {
                                const role = e.target.value;
                                setForm(current => ({ ...current, role, patient_archived_at: role === 'PATIENT' ? account?.patient_archived_at : null }));
                            }}>
                                {roles.map(role => <option key={role} value={role}>{formatAccountRole(role)}</option>)}
                            </select>
                        </label>
                        <label className="field">Username
                            <input required maxLength={255} autoComplete="off" value={form.username ?? ''}
                                onChange={e => set('username', e.target.value)}/>
                        </label>
                        <label className="account-check wide">
                            <input type="checkbox" checked={Boolean(form.active)} disabled={self}
                                onChange={e => set('active', e.target.checked)}/> Active Account
                        </label>
                        <div className="wide">
                            <div className="field">
                                <label htmlFor={account ? 'account-add-password' : 'account-temporary-password'}>
                                    {account ? 'Add Password' : 'Temporary Password'}
                                </label>
                                {account ? <span className="account-password-control">
                                    <input ref={passwordInput} id="account-add-password" type={passwordVisible ? 'text' : 'password'}
                                        autoComplete="new-password" maxLength={72} placeholder="Enter new password"
                                        value={form.password} disabled={passwordLocked}
                                        aria-invalid={Boolean(invalidPassword)}
                                        aria-describedby="account-password-help account-password-validation"
                                        onChange={e => set('password', e.target.value)}/>
                                    <button type="button" className="account-password-toggle"
                                        aria-label={passwordVisible ? 'Hide Password' : 'Show Password'}
                                        aria-pressed={passwordVisible} disabled={passwordLocked}
                                        onMouseDown={e => e.preventDefault()}
                                        onClick={togglePasswordVisibility}>
                                        <VisibilityIcon visible={passwordVisible}/>
                                    </button>
                                </span> : <input id="account-temporary-password" type="password" autoComplete="new-password" maxLength={72}
                                    value={form.password} aria-invalid={Boolean(invalidPassword)}
                                    aria-describedby="account-password-validation"
                                    onChange={e => set('password', e.target.value)}/>}
                            </div>
                            <div className={`account-password-help${account ? '' : ' account-password-help-create'}`}>
                                <small className="muted" id={account ? 'account-password-help' : undefined}>
                                    {account ? 'Leave blank to keep the existing password.'
                                        : 'Leave blank to generate a unique password. The user must change it at first sign-in.'}
                                </small>
                                {!account && <button type="button" className="btn outline" onClick={generate}>Generate</button>}
                            </div>
                            <div id="account-password-validation" className={account ? 'account-password-validation' : undefined} aria-live="polite">
                                {account && invalidPassword && <small className="error">{invalidPassword}</small>}
                            </div>
                            {passwordLocked && <small className="muted">{self
                                ? 'Use Account Profile to change your own password.'
                                : 'Complete this account’s pending password setup before editing its password.'}</small>}
                        </div>
                        {patient && <div className="wide formgrid">
                            {(!account?.patient_id || form.role !== account.role) && <div className="field wide">
                                <label htmlFor="account-patient-mode">Patient Record</label>
                                <select id="account-patient-mode" value={form.create_patient ? 'new' : 'existing'}
                                    onChange={e => choosePatientMode(e.target.value === 'new')}>
                                    <option value="existing">Link an existing patient record</option>
                                    <option value="new">Create a new patient record</option>
                                </select>
                            </div>}
                            {!form.create_patient && <div className="wide">
                                <PatientPicker label="Linked Patient" patients={eligible} value={form.patient_id}
                                    selectedLabel={account?.patient_name} onSelect={choosePatient}
                                    disabled={busy || account?.legacy_activation_pending}
                                    empty="No unlinked active patient records available."/>
                                {archived && <small className="muted">The linked record is archived. Its personal and consent information is read-only.</small>}
                            </div>}
                        </div>}
                    </div>
                </section>
                <section>
                    <h3>Personal Information</h3>
                    <div className="formgrid">
                        {profileFields.map(([key, label, type]) => <label className={key === 'address' ? 'field wide' : 'field'} key={key}>{label}
                            {key === 'sex' ? <select value={form[key] ?? ''} disabled={archived} onChange={e => set(key, e.target.value)}>
                                <option value="">Select sex</option>
                                {[...new Set(['Female', 'Male', 'Other', ...(form[key] ? [form[key]] : [])])]
                                    .map(value => <option key={value}>{value}</option>)}
                            </select> : key === 'address' ? <textarea value={form[key] ?? ''} disabled={archived}
                                onChange={e => set(key, e.target.value)}/> : <input
                                type={type || 'text'} value={form[key] ?? ''} disabled={archived}
                                required={key === 'name' || (patient && ['birth_date', 'mobile'].includes(key))}
                                max={type === 'date' ? today() : undefined} maxLength={type !== 'date' ? 255 : undefined}
                                onChange={e => set(key, e.target.value)}/>}
                        </label>)}
                    </div>
                </section>
                {patient && <section>
                    <h3>Consent Information</h3>
                    <div className="formgrid">
                        <label className="account-check"><input type="checkbox" required={!archived}
                            checked={Boolean(form.consent)} disabled={archived}
                            onChange={e => set('consent', e.target.checked)}/> Privacy Consent</label>
                        <label className="field">Consent Date<input type="date" min={form.birth_date || undefined} max={today()} required={!archived} disabled={archived}
                            value={form.consent_date ?? ''} onChange={e => set('consent_date', e.target.value)}/></label>
                    </div>
                </section>}
                {form.role === 'STAFF' && <section>
                    <h3>Staff Permissions</h3>
                    <label className="account-check"><input type="checkbox" checked={Boolean(form.clinical_notes_access)}
                        onChange={e => set('clinical_notes_access', e.target.checked)}/> Authorize Clinical Documentation</label>
                    <details className="account-module-access">
                        <summary>Shared module access</summary>
                        <dl className="formgrid account-details"><PermissionItems permissions={staffPermissions}/></dl>
                        <p className="muted">Change shared access in <Link to="/permissions">Staff Permissions</Link>.</p>
                    </details>
                </section>}
            </fieldset>
            <div className="formactions">
                <button type="button" className="btn outline" disabled={busy} onClick={close}>Cancel</button>
                <button className="btn" disabled={busy}>{busy ? 'Saving…' : account ? 'Save Changes' : 'Create Account'}</button>
            </div>
        </form>
    </Modal>;
}

function DeleteAccount({ account, close, deleted }) {
    const [step, setStep] = useState(1);
    const [removePatient, setRemovePatient] = useState(false);
    const [busy, setBusy] = useState(false);
    const [error, setError] = useState('');
    const inFlight = useRef(false);
    async function remove() {
        if (inFlight.current) return;
        inFlight.current = true;
        setBusy(true);
        setError('');
        try {
            const query = removePatient ? '?' + new URLSearchParams({ patientId: account.patient_id }) : '';
            await api(accountsPath + '/' + account.id + query, { method: 'DELETE' });
            deleted(removePatient);
        } catch (failure) {
            setError(failure.message);
        } finally {
            inFlight.current = false;
            setBusy(false);
        }
    }
    return <Modal title={step === 1 ? 'Delete User Account' : 'Confirm Permanent Deletion'} className="account-modal"
        close={() => { if (!inFlight.current) close(); }}>
        {step === 1 ? <>
            <p>Are you sure you want to delete the selected user account? The user will no longer be able to access the system.</p>
            <dl className="formgrid account-details">
                <div><dt>Full Name</dt><dd>{account.name}</dd></div>
                <div><dt>Username</dt><dd>{account.username}</dd></div>
                <div><dt>Account Role</dt><dd>{formatAccountRole(account.role)}</dd></div>
            </dl>
            {account.patient_removable && <label className="account-check"><input type="checkbox" checked={removePatient}
                onChange={e => setRemovePatient(e.target.checked)}/> Also delete the linked patient record for {account.patient_name}.</label>}
        </> : <p>This action will permanently delete the user account from Spine &amp; Motion Physiotherapy and its database. This action cannot be undone.</p>}
        {account.patient_id && <p className="notice">
            {removePatient ? 'The linked patient record is included in this deletion.'
                : account.patient_removable ? 'The linked patient record will be kept.'
                    : 'The linked patient record must be retained and will be detached from this account.'}
        </p>}
        <p className="muted">Existing clinical, financial, messaging, and audit history is retained.</p>
        {error && <p className="error" role="alert">{error}</p>}
        <div className="formactions">
            <button type="button" className="btn outline" disabled={busy} onClick={close}>Cancel</button>
            {step === 1 ? <button type="button" className="btn record-delete" onClick={() => setStep(2)}>Continue</button>
                : <button type="button" className="btn record-delete" disabled={busy} onClick={remove}>
                    {busy ? 'Deleting…' : 'Permanently Delete'}
                </button>}
        </div>
    </Modal>;
}

export default function UserManagement({ user, refreshAccount }) {
    const owner = user.role === 'OWNER';
    const { data, loading, error, refresh } = useData(owner ? [accountsPath, patientsPath, staffPermissionsPath] : []);
    const accounts = data[accountsPath] || [];
    const [query, setQuery] = useState('');
    const [dialog, setDialog] = useState(null);
    const [actionError, setActionError] = useState('');
    const [notice, setNotice] = useState('');
    const [opening, setOpening] = useState(false);

    useEffect(() => {
        window.addEventListener('focus', refresh);
        return () => window.removeEventListener('focus', refresh);
    }, [refresh]);

    function finished(message) {
        setNotice(message);
        setDialog(null);
        refresh();
    }

    function saved(account, username, password) {
        finished(account ? 'Account updated.' : 'Account created.');
        if (account?.id === user.id) refreshAccount().catch(failure => setActionError(failure.message));
        if (password) setDialog({ kind: 'credentials', username, password });
    }

    async function open(kind, id) {
        setOpening(true);
        setActionError('');
        setNotice('');
        try {
            const route = accountsPath + '/' + id + (kind === 'delete' ? '/removal-preview' : '');
            setDialog({ kind, account: await api(route) });
        } catch (failure) {
            setActionError(failure.message);
        } finally {
            setOpening(false);
        }
    }

    if (!owner) return null;
    const visible = accounts.filter(account => [account.name, account.username, formatAccountRole(account.role)]
        .some(value => value.toLowerCase().includes(query.trim().toLowerCase())));
    const close = () => setDialog(null);
    return <>
        <Heading title="User management" description={loading && !accounts.length ? 'Loading accounts…' : `${accounts.length} records · Clinic workspace`}>
            <button type="button" className="btn" disabled={loading || Boolean(error) || opening} onClick={() => {
                setNotice('');
                setActionError('');
                setDialog({ kind: 'create' });
            }}>＋ Create Account</button>
        </Heading>
        {notice && <p className="notice" role="status">{notice}</p>}
        {error && <p className="error" role="alert">{error} <button type="button" className="btn outline" onClick={refresh}>Retry</button></p>}
        {actionError && <p className="error" role="alert">{actionError}</p>}
        <section className="card">
            <div className="toolbar"><input aria-label="Search records" placeholder="Search records…" value={query}
                onChange={e => setQuery(e.target.value)}/></div>
            <div className="tablewrap"><table>
                <thead><tr><th>#</th><th>Username</th><th>Full name</th><th>Role</th><th>Linked patient</th><th>Active</th><th>Actions</th></tr></thead>
                <tbody>{visible.map(row => {
                    const blocked = row.id === user.id ? 'You cannot delete your own account.'
                        : row.role === 'OWNER' && !accounts.some(other => other.id !== row.id && other.role === 'OWNER'
                            && other.active && !other.must_change_password) ? 'An active Owner with a completed password setup is required.' : '';
                    const linked = data[patientsPath]?.find(patient => patient.id === row.patient_id);
                    return <tr key={row.id}><td>#{row.id}</td><td>{row.username}</td>
                        <td><span className="avatar-name"><UserAvatar user={row} accountId={row.id} size="message"/>{row.name}</span></td>
                        <td>{formatAccountRole(row.role)}</td><td>{linked?.name || (row.patient_id ? '#' + row.patient_id : '—')}</td>
                        <td>{row.active ? 'Active' : 'Inactive'}</td>
                        <td><div className="actions account-actions">
                            <button type="button" className="btn outline" disabled={opening} onClick={() => open('view', row.id)}>View</button>
                            <button type="button" className="btn outline" disabled={opening} onClick={() => open('edit', row.id)}>Edit</button>
                            <button type="button" className="btn record-delete" disabled={opening || Boolean(blocked)}
                                title={blocked || undefined} onClick={() => open('delete', row.id)}>Delete</button>
                        </div></td>
                    </tr>;
                })}</tbody>
            </table>{!loading && !visible.length && <p className="empty">No matching accounts.</p>}</div>
        </section>
        {dialog?.kind === 'view' && <Details account={dialog.account} close={close}/>}
        {['create', 'edit'].includes(dialog?.kind) && <AccountForm account={dialog.account} user={user}
            patients={data[patientsPath] || []} accounts={accounts} staffPermissions={data[staffPermissionsPath]}
            close={close} saved={saved}/>}
        {dialog?.kind === 'delete' && <DeleteAccount account={dialog.account} close={close}
            deleted={removedPatient => finished(removedPatient ? 'User account and linked patient record permanently deleted.'
                : 'User account permanently deleted.')}/>}
        {dialog?.kind === 'credentials' && <Modal title="Temporary Password" close={close} className="account-modal">
            <p>Share these credentials securely with the account holder. The temporary password is shown only here.</p>
            <dl className="account-details"><div><dt>Username</dt><dd>{dialog.username}</dd></div>
                <div><dt>Temporary Password</dt><dd><code>{dialog.password}</code></dd></div></dl>
            <div className="formactions"><button type="button" className="btn" onClick={close}>Done</button></div>
        </Modal>}
    </>;
}
