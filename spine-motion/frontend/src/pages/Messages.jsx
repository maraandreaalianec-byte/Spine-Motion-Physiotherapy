import React, { useState, useEffect, useRef } from 'react';
import { api } from '../services/api';
import { canWrite } from '../services/permissions';
import { formatMessageTimestamp } from '../services/messageTimestamp';
import { isIncomingMessage, mergeMessageUpdates, messageStatus } from '../services/messageStatus';
import { Heading, useData } from '../components/Common';

async function acknowledgeMessages(endpoint, ids) {
    for (let index = 0; index < ids.length; index += 100) {
        await api(endpoint, {
            method: 'POST',
            body: JSON.stringify({ message_ids: ids.slice(index, index + 100) }),
        });
    }
}

export default function Messages({ user }) {
    const writable = canWrite(user, 'messages');
    const patient = user.role === 'PATIENT';
    const paths = ['/records/patients', '/records/messages'];
    if (!patient) paths.push('/records/patients/archived-references');
    const { data, error, loading, refresh } = useData(paths);
    const [syncedMessages, setSyncedMessages] = useState([]);
    const messages = mergeMessageUpdates(data['/records/messages'] || [], syncedMessages);
    const messagePatientIds = new Set(messages.map(message => String(message.patient_id)));
    const archivedThreads = (data['/records/patients/archived-references'] || [])
        .filter(row => messagePatientIds.has(String(row.id)));
    const patientRecords = [...(data['/records/patients'] || []), ...archivedThreads];
    const patients = [...new Map(patientRecords.map(row => [String(row.id), row])).values()];
    const [selected, setSelected] = useState(''), [query, setQuery] = useState(''), [text, setText] = useState(''), [err, setErr] = useState(''), [syncErr, setSyncErr] = useState(''), [busy, setBusy] = useState(false), [foreground, setForeground] = useState(document.visibilityState === 'visible' && document.hasFocus());
    const threadRef = useRef(null), deliveredAckRef = useRef(new Set()), seenAckRef = useRef(new Set());
    const pid = patient ? user.patient_id : selected || patients[0]?.id;
    const selectedPatient = patients.find(row => String(row.id) === String(pid));
    const archived = Boolean(selectedPatient?.archived_at);
    const thread = messages.filter(m => String(m.patient_id) === String(pid)).sort((a, b) => a.id - b.id);
    useEffect(() => {
        if (!pid) return undefined;
        let timer = null;
        let active = true;
        let syncing = false;
        const synchronize = async () => {
            if (!active || syncing || document.visibilityState !== 'visible') return;
            const path = patient
                ? '/messages/sync'
                : `/messages/sync?patient_id=${encodeURIComponent(pid)}`;
            syncing = true;
            try {
                const latest = await api(path);
                if (active) {
                    setSyncedMessages(current => mergeMessageUpdates(current, latest));
                    setSyncErr('');
                }
            } catch (e) {
                if (active) setSyncErr(e.message);
            } finally {
                syncing = false;
            }
        };
        const startPolling = () => {
            if (!timer && document.visibilityState === 'visible') {
                synchronize();
                timer = window.setInterval(synchronize, 3000);
            }
        };
        const stopPolling = () => {
            if (timer) window.clearInterval(timer);
            timer = null;
        };
        const handleVisibility = () => {
            const visible = document.visibilityState === 'visible';
            setForeground(visible && document.hasFocus());
            if (visible) {
                refresh();
                startPolling();
            } else {
                stopPolling();
            }
        };
        const handleFocus = () => {
            setForeground(document.visibilityState === 'visible');
            refresh();
            startPolling();
        };
        const handleBlur = () => setForeground(false);
        document.addEventListener('visibilitychange', handleVisibility);
        window.addEventListener('focus', handleFocus);
        window.addEventListener('blur', handleBlur);
        startPolling();
        return () => {
            active = false;
            stopPolling();
            document.removeEventListener('visibilitychange', handleVisibility);
            window.removeEventListener('focus', handleFocus);
            window.removeEventListener('blur', handleBlur);
        };
    }, [pid, patient, refresh]);
    useEffect(() => {
        const pending = messages
            .filter(message => isIncomingMessage(message, user.role)
                && !message.delivered_at
                && !deliveredAckRef.current.has(String(message.id)))
            .map(message => String(message.id));
        if (!pending.length) return;
        pending.forEach(id => deliveredAckRef.current.add(id));
        acknowledgeMessages('/messages/delivered', pending).catch(e => {
            pending.forEach(id => deliveredAckRef.current.delete(id));
            setSyncErr(e.message);
        });
    }, [messages, user.role]);
    useEffect(() => {
        if (!foreground || !threadRef.current || typeof IntersectionObserver === 'undefined') return undefined;
        const incomingUnseen = new Set(thread
            .filter(message => isIncomingMessage(message, user.role) && !message.seen_at)
            .map(message => String(message.id)));
        const observer = new IntersectionObserver(entries => {
            if (document.visibilityState !== 'visible' || !document.hasFocus()) return;
            const visibleIds = entries
                .filter(entry => entry.isIntersecting && entry.intersectionRatio >= 0.5)
                .map(entry => String(entry.target.dataset.messageId))
                .filter(id => incomingUnseen.has(id) && !seenAckRef.current.has(id));
            if (!visibleIds.length) return;
            visibleIds.forEach(id => seenAckRef.current.add(id));
            acknowledgeMessages('/messages/seen', visibleIds).catch(e => {
                visibleIds.forEach(id => seenAckRef.current.delete(id));
                setSyncErr(e.message);
            });
        }, { threshold: 0.5 });
        for (const element of threadRef.current.querySelectorAll('[data-message-id]')) {
            if (incomingUnseen.has(String(element.dataset.messageId))) observer.observe(element);
        }
        return () => observer.disconnect();
    }, [foreground, pid, thread, user.role]);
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
        {(error || err || syncErr) && <p className="error">{error || err || syncErr}</p>}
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
                <div className="thread" ref={threadRef}>
                    {loading && !thread.length ? <p className="empty">Loading…</p> : thread.map(m => <div
                        className={'message-group ' + (m.sender === user.username ? 'mine' : '')}
                        data-message-id={m.id}
                        key={m.id}>
                        <div className="bubble">
                            {m.message}
                            <small>{m.sender}</small>
                        </div>
                        <small className="message-timestamp">{formatMessageTimestamp(m.created_at)}</small>
                        {m.sender === user.username && <small className={'message-status ' + (m.seen_at ? 'seen' : '')}>
                            {messageStatus(m)}
                        </small>}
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
