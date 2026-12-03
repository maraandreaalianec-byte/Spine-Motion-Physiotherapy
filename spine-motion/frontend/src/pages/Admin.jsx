import React, { useState } from 'react';
import { Heading, useData } from '../components/Common';
import { api } from '../services/api';
import modules from '../services/modules.json';
import { formatDateTime, formatDateTimeField, formatTimestampDate } from '../services/dateTimeFormatting';

function formatAuditSnapshot(value) {
    if (!value) return '—';
    try {
        const format = item => {
            if (Array.isArray(item)) return item.map(format);
            if (!item || typeof item !== 'object') return item;
            return Object.fromEntries(Object.entries(item).map(([key, child]) => {
                if (typeof child !== 'string') return [key, format(child)];
                if (key === 'consent_date') return [key, formatTimestampDate(child)];
                const formatted = formatDateTimeField(child, { key });
                return [key, formatted ?? child];
            }));
        };
        return JSON.stringify(format(JSON.parse(value)), null, 2);
    } catch {
        return value;
    }
}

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
                <summary>{formatDateTime(r.created_at)} · {r.actor} · {r.action} · {r.record_type} #{r.record_id || ''}</summary>
                <pre style={{ whiteSpace: 'pre-wrap', overflowWrap: 'anywhere' }}>Before: {formatAuditSnapshot(r.old_value)}{'\n'}After: {formatAuditSnapshot(r.new_value)}</pre>
            </details>)}
        </section>
    </>;
}
export { default as Imports } from './PreviousRecordsImport';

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
            <p className="muted">Staff with View only or View &amp; edit access to Patient records or Appointments can delete eligible records in that module. No access prevents deletion. Draft notes can be deleted by Staff with View &amp; edit for Treatment session notes and an individual clinical documentation grant in User management. Other record deletion, account management, imports and audit history remain owner-only. Protected billing and payment records cannot be edited directly.</p>
            <p className="muted">To let a Staff member assign exercises, set Home exercise programs to View &amp; edit and enable Authorize clinical documentation on their account in User management.</p>
            {error && <p className="error">{error}</p>}
            {failure && <p className="error" role="alert">{failure}</p>}
            {message && <p className="notice" role="status">{message}</p>}
            {loading ? <p>Loading permissions…</p> : !error && <form className="stack" onSubmit={save}>
                <div className="tablewrap">
                    <table>
                        <thead><tr><th>Module</th><th>Staff access</th><th>Required reference access</th></tr></thead>
                        <tbody>
                            {Object.entries(permissions).map(([module, level]) => <tr key={module}>
                                <td>{modules[module]?.title || module}</td>
                                <td><select aria-label={`${modules[module]?.title || module} staff access`} value={level}
                                    disabled={saving} onChange={event => {
                                        setDraft({ ...permissions, [module]: event.target.value });
                                        setMessage('');
                                    }}>
                                    <option value="none">No access</option>
                                    <option value="view">View only</option>
                                    <option value="edit">View &amp; edit</option>
                                </select></td>
                                <td className="muted">{[...new Set((modules[module]?.fields || []).filter(field => field.type === 'ref').map(field => modules[field.ref]?.title || field.ref))].join(', ') || '—'}</td>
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
