import React, { useState } from 'react';
import { Heading, useData } from '../components/Common';
import { api } from '../services/api';
import modules from '../services/modules.json';
export function Audit() {
    const { data, error, loading } = useData(['/audit']);
    const [q, setQ] = useState('');
    const rows = (data['/audit'] || []).filter(r => JSON.stringify(r).toLowerCase().includes(q.toLowerCase()));
    return <>
        <Heading title="Security and audit log" description="Recorded access and changes."/>
        <section className="card">
            <div className="toolbar">
                <input
                    placeholder="Filter by actor, action or record…"
                    value={q}
                    onChange={e => setQ(e.target.value)}
                />
            </div>
            {error && <p className="error">{error}</p>}
            {loading ? <p>Loading…</p> : rows.map(r => <details key={r.id} style={{ padding: '12px 0', borderBottom: '1px solid var(--border)' }}>
                <summary>{r.created_at} · {r.actor} · {r.action} · {r.record_type} #{r.record_id || ''}</summary>
                <pre style={{ whiteSpace: 'pre-wrap', overflowWrap: 'anywhere' }}>Before: {r.old_value || '—'}{'\n'}After: {r.new_value || '—'}</pre>
            </details>)}
        </section>
    </>;
}
export function Password() {
    const [msg, setMsg] = useState(''), [error, setError] = useState('');
    return <>
        <Heading title="Change password"/>
        <form
                className="card stack"
                style={{ maxWidth: 560 }}
                onSubmit={async (e) => {
        e.preventDefault();
        const f = e.target;
        try {
            await api('/password', { method: 'POST', body: JSON.stringify(Object.fromEntries(new FormData(f))) });
            setMsg('Password updated.');
            setError('');
            f.reset();
        }
        catch (e) {
            setError(e.message);
            setMsg('');
        }
    }}
            >
            {error && <p className="error">{error}</p>}
            {msg && <p className="notice">{msg}</p>}
            <label>Current password<input name="current" type="password" required/></label>
            <label>New password<input name="password" type="password" minLength={12} required/></label>
            <button className="btn">Update password</button>
        </form>
    </>;
}
export function Imports() {
    const [type, setType] = useState('patients'), [rows, setRows] = useState([]), [errors, setErrors] = useState([]), [msg, setMsg] = useState(''), [busy, setBusy] = useState(false);
    function parseCSV(text) {
        let row = [], val = '', quoted = false, all = [];
        for (let i = 0; i < text.length; i++) {
            const c = text[i];
            if (c === '"') {
                if (quoted && text[i + 1] === '"') {
                    val += '"';
                    i++;
                }
                else
                    quoted = !quoted;
            }
            else if (c === ',' && !quoted) {
                row.push(val);
                val = '';
            }
            else if (c === '\n' && !quoted) {
                row.push(val.replace(/\r$/, ''));
                all.push(row);
                row = [];
                val = '';
            }
            else
                val += c;
        }
        if (quoted)
            throw Error('Unclosed CSV quote');
        if (val || row.length) {
            row.push(val.replace(/\r$/, ''));
            all.push(row);
        }
        const head = all.shift().map(x => x.replace(/^\uFEFF/, '').trim());
        return all.filter(r => r.some(Boolean)).map(r => Object.fromEntries(head.map((k, i) => [k, r[i] || ''])));
    }
    async function read(file) {
        setMsg('');
        setRows([]);
        setErrors([]);
        try {
            const r = parseCSV(await file.text()), old = await api('/records/' + type), m = modules[type];
            const seen = new Set();
            let good = [], bad = [];
            r.forEach((v, i) => {
                const missing = m.fields.filter(f => f.required && !v[f.key]);
                const key = JSON.stringify(m.fields.map(f => String(v[f.key] || '')));
                const duplicate = seen.has(key) || old.some(x => m.fields.every(f => String(x[f.key] ?? '') === String(v[f.key] ?? '')));
                seen.add(key);
                if (missing.length || duplicate)
                    bad.push(`Row ${i + 2}: ${duplicate ? 'possible duplicate' : missing.map(f => f.label).join(', ') + ' required'}`);
                else
                    good.push(v);
            });
            setRows(good);
            setErrors(bad);
        }
        catch (e) {
            setErrors([e.message]);
        }
    }
    async function commit() {
        if (!confirm(`Import ${rows.length} validated candidates? Rows may still fail server validation.`))
            return;
        setBusy(true);
        let count = 0, failed = [];
        for (const [i, r] of rows.entries()) {
            try {
                await api('/records/' + type, { method: 'POST', body: JSON.stringify(r) });
                count++;
            }
            catch (e) {
                failed.push(`Candidate ${i + 1}: ${e.message}`);
            }
        }
        setMsg(`${count} records saved; ${failed.length} rejected by server.`);
        setErrors(e => [...e, ...failed]);
        setRows([]);
        setBusy(false);
    }
    return <>
        <Heading title="Previous records import" description="Export Google Sheets as CSV, then review before importing."/>
        <section className="card stack">
            <label>Record type<select value={type} onChange={e => {
        setType(e.target.value);
        setRows([]);
        setErrors([]);
        setMsg('');
    }}>
                {[
        'patients', 'services', 'appointments', 'expenses', 'income', 'categories', 'notes', 'bills', 'payments'
    ].map(t => <option key={t} value={t}>{modules[t].title}</option>)}
            </select></label>
            <p className="muted">CSV column headers: {modules[type].fields.map(f => f.key).join(', ')}. Reference fields use database IDs; dates use YYYY-MM-DD. Original dates are retained.</p>
            <input type="file" accept=".csv" onChange={e => e.target.files[0] && read(e.target.files[0])}/>
            <div className="notice">{rows.length} candidates ready for server validation · {errors.length} warnings</div>
            {errors.map((e, i) => <div className="error" key={i}>{e}</div>)}
            {rows.length > 0 && <div className="tablewrap">
                <table>
                    <thead>
                        <tr>{Object.keys(rows[0]).map(k => <th key={k}>{k}</th>)}</tr>
                    </thead>
                    <tbody>
                        {rows.slice(0, 20).map((r, i) => <tr key={i}>{Object.values(r).map((v, j) => <td key={j}>{v}</td>)}</tr>)}
                    </tbody>
                </table>
            </div>}
            <button className="btn" disabled={!rows.length || busy} onClick={commit}>{busy ? 'Importing…' : 'Confirm import'}</button>
            {msg && <p className="notice">{msg}</p>}
        </section>
    </>;
}

// The owner manages one access policy for the Staff role, not a separate dashboard.
export function StaffPermissions() {
    const { data, error, loading, refresh } = useData(['/permissions/staff']);
    const [draft, setDraft] = useState(null);
    const [message, setMessage] = useState('');
    const [failure, setFailure] = useState('');
    const [saving, setSaving] = useState(false);
    const permissions = draft || data['/permissions/staff'] || {};

    async function save(event) {
        event.preventDefault();
        setSaving(true);
        setMessage('');
        setFailure('');
        try {
            await api('/permissions/staff', { method: 'PUT', body: JSON.stringify(permissions) });
            setDraft(null);
            setMessage('Staff permissions saved. The backend applies the new rules immediately.');
            refresh();
        } catch (err) {
            setFailure(err.message);
        } finally {
            setSaving(false);
        }
    }

    return <>
        <Heading title="Staff permissions" description="Manage access to the shared Clinic Dashboard."/>
        <section className="card stack">
            <p>Owner accounts retain full access. Patient accounts retain access only to their own permitted records. These settings apply to all Staff accounts.</p>
            <p className="muted">Patient deletion requires its separate explicit delete access and Patients view &amp; edit permission. Other record deletion, account management, imports and audit history remain owner-only. Protected billing and payment records cannot be edited directly.</p>
            {error && <p className="error">{error}</p>}
            {failure && <p className="error" role="alert">{failure}</p>}
            {message && <p className="notice" role="status">{message}</p>}
            {loading ? <p>Loading permissions…</p> : !error && <form className="stack" onSubmit={save}>
                <div className="tablewrap">
                    <table>
                        <thead><tr><th>Module</th><th>Staff access</th><th>Required reference access</th></tr></thead>
                        <tbody>
                            {Object.entries(permissions).map(([module, level]) => <tr key={module}>
                                <td>{module === 'patient_delete' ? 'Patient record deletion' : modules[module]?.title || module}</td>
                                <td><select aria-label={`${module === 'patient_delete' ? 'Patient record deletion' : modules[module]?.title || module} staff access`} value={level}
                                    disabled={saving} onChange={event => {
                                        setDraft({ ...permissions, [module]: event.target.value });
                                        setMessage('');
                                    }}>
                                    {module === 'patient_delete' ? <>
                                        <option value="none">No access</option>
                                        <option value="edit">Delete patients</option>
                                    </> : <>
                                        <option value="none">No access</option>
                                        <option value="view">View only</option>
                                        <option value="edit">View &amp; edit</option>
                                    </>}
                                </select></td>
                                <td className="muted">{module === 'patient_delete'
                                    ? 'Requires Patients view & edit permission'
                                    : [...new Set((modules[module]?.fields || []).filter(field => field.type === 'ref').map(field => modules[field.ref]?.title || field.ref))].join(', ') || '—'}</td>
                            </tr>)}
                        </tbody>
                    </table>
                </div>
                <div className="formactions">
                    <button type="button" className="btn outline" disabled={!draft || saving} onClick={() => setDraft(null)}>Discard changes</button>
                    <button className="btn" disabled={!draft || saving}>{saving ? 'Saving…' : 'Save permissions'}</button>
                </div>
            </form>}
        </section>
    </>;
}
