import React, { useState, useEffect } from 'react';
import { api } from '../services/api';
import { canWrite } from '../services/permissions';
import { Heading, useData } from '../components/Common';
export default function Messages({ user }) {
    const writable = canWrite(user, 'messages');
    const patient = user.role === 'PATIENT';
    const paths = ['/records/patients', '/records/messages'];
    if (!patient) paths.push('/records/patients/archived-references');
    const { data, error, loading, refresh } = useData(paths);
    const messages = data['/records/messages'] || [];
    const messagePatientIds = new Set(messages.map(message => String(message.patient_id)));
    const archivedThreads = (data['/records/patients/archived-references'] || [])
        .filter(row => messagePatientIds.has(String(row.id)));
    const patientRecords = [...(data['/records/patients'] || []), ...archivedThreads];
    const patients = [...new Map(patientRecords.map(row => [String(row.id), row])).values()];
    const [selected, setSelected] = useState(''), [query, setQuery] = useState(''), [text, setText] = useState(''), [err, setErr] = useState(''), [busy, setBusy] = useState(false);
    const pid = patient ? user.patient_id : selected || patients[0]?.id;
    const selectedPatient = patients.find(row => String(row.id) === String(pid));
    const archived = Boolean(selectedPatient?.archived_at);
    const thread = messages.filter(m => String(m.patient_id) === String(pid)).sort((a, b) => a.id - b.id);
    useEffect(() => {
        window.addEventListener('focus', refresh);
        return () => window.removeEventListener('focus', refresh);
    }, [refresh]);
    async function send(e) {
        e.preventDefault();
        if (!writable || archived || !text.trim() || !pid)
            return;
        setBusy(true);
        try {
            await api('/records/messages', { method: 'POST', body: JSON.stringify({ patient_id: pid, message: text.trim() }) });
            setText('');
            setErr('');
            refresh();
        }
        catch (e) {
            setErr(e.message);
        }
        finally {
            setBusy(false);
        }
    }
    return <>
        <Heading title="Secure messaging" description="Private clinic and patient conversations.">
            <button className="btn outline" type="button" disabled={loading} onClick={refresh}>Refresh messages</button>
        </Heading>
        {(error || err) && <p className="error">{error || err}</p>}
        <div className="conversation" style={patient ? { gridTemplateColumns: '1fr' } : {}}>
            {!patient && <section className="card stack">
                <h2>Patients</h2>
                <input value={query} onChange={e => setQuery(e.target.value)} placeholder="Find a patient"/>
                {patients.filter(p => p.name.toLowerCase().includes(query.toLowerCase())).map(p => <button
                    className={'btn ' + (String(pid) === String(p.id) ? '' : 'outline')}
                    key={p.id}
                    onClick={() => setSelected(p.id)}
                >{p.name}{p.archived_at ? ' (archived)' : ''}</button>)}
            </section>}
            <section className="card stack">
                <h2>
                    {patient ? 'Spine & Motion clinic' : selectedPatient?.name || 'Select a patient'}
                </h2>
                <div className="thread">
                    {loading && !thread.length ? <p className="empty">Loading…</p> : thread.map(m => <div className={'bubble ' + (m.sender === user.username ? 'mine' : '')} key={m.id}>
                        {m.message}
                        <small>{m.sender} · {m.created_at}</small>
                    </div>)}
                    {!loading && !thread.length && <p className="empty">No messages yet.</p>}
                </div>
                {archived ? <p className="muted">This archived conversation is read-only.</p> : writable ? <form className="toolbar" onSubmit={send}>
                    <input
                        aria-label="Message"
                        placeholder="Write a message…"
                        value={text}
                        onChange={e => setText(e.target.value)}
                    />
                    <button className="btn" disabled={!pid || busy || !text.trim()}>Send</button>
                </form> : <p className="muted">View-only access. Contact the owner to request editing permission.</p>}
            </section>
        </div>
    </>;
}
