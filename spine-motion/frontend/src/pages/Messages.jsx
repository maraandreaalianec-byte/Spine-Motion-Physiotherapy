import React, { useState, useEffect, useLayoutEffect, useRef } from 'react';
import { api } from '../services/api';
import { canWrite } from '../services/permissions';
import { formatMessageTimestamp } from '../services/messageTimestamp';
import { isIncomingMessage, messageSenderRole, messageStatus } from '../services/messageStatus';
import { Heading, Modal } from '../components/Common';
import PatientPicker from '../components/PatientPicker';
import UserAvatar from '../components/UserAvatar';
import { filterPatients } from '../services/patientSearch';

const emptyWorkspace = { patients: [], messages: [], pending_delivery_ids: [] };
const deletedPlaceholder = 'This message was deleted.';

async function acknowledgeMessages(endpoint, ids) {
    for (let index = 0; index < ids.length; index += 100) {
        await api(endpoint, {
            method: 'POST',
            body: JSON.stringify({ message_ids: ids.slice(index, index + 100) }),
        });
    }
}

function Actions({ label, open, toggle, close, children }) {
    const button = useRef(null);
    const options = useRef(null);
    useLayoutEffect(() => {
        if (!open) return undefined;
        const anchor = button.current;
        const popup = options.current;
        const position = () => {
            const rect = anchor.getBoundingClientRect();
            const { width, height } = popup.getBoundingClientRect();
            const below = rect.bottom + 4;
            popup.style.left = `${Math.max(4, Math.min(rect.right - width, window.innerWidth - width - 4))}px`;
            popup.style.top = `${Math.max(4, below + height <= window.innerHeight ? below : rect.top - height - 4)}px`;
        };
        position();
        window.addEventListener('resize', position);
        window.addEventListener('scroll', position, true);
        return () => {
            window.removeEventListener('resize', position);
            window.removeEventListener('scroll', position, true);
        };
    }, [open]);
    return <div className="message-actions"
        onBlur={event => { if (!event.currentTarget.contains(event.relatedTarget)) close(); }}
        onKeyDown={event => {
            if (open && event.key === 'Escape') {
                event.stopPropagation();
                close();
                button.current?.focus();
            }
        }}>
        <button type="button" className="btn outline message-actions-toggle" aria-label={label}
            aria-expanded={open} onClick={toggle} ref={button}>⋯</button>
        {open && <div ref={options} className="message-actions-options" role="group" aria-label={label}>{children}</div>}
    </div>;
}

function TrashIcon() {
    return <svg viewBox="0 0 20 20" width="16" height="16" fill="none" stroke="currentColor"
        strokeWidth="1.5" strokeLinecap="round" aria-hidden="true">
        <path d="M3.5 5.5h13m-9-2h5m-7.5 2 1 11h8l1-11M8 8.5v5m4-5v5"/>
    </svg>;
}

function DeletionDialog({ operation, change, close, submit, busy, error }) {
    const conversation = operation.kind === 'conversation';
    const final = operation.step === 2;
    const title = conversation
        ? (final ? 'Confirm Conversation Deletion' : 'Delete Conversation?')
        : (final ? 'Confirm Message Deletion' : 'Delete Message?');
    const description = conversation
        ? (final ? 'This conversation will be removed from your messages. Are you sure you want to proceed?'
            : 'Are you sure you want to delete this conversation?')
        : (final ? (operation.scope === 'everyone'
            ? 'This message will be replaced with a deleted message notice for everyone.'
            : 'This message will be removed from your view only.')
            : 'Are you sure you want to delete this message?');
    return <Modal title={title} close={close}>
        <p>{description}</p>
        {!final && operation.allowEveryone && <fieldset className="message-deletion-options">
            <legend>Delete message from</legend>
            <label><input type="radio" name="message-scope" checked={operation.scope === 'me'}
                onChange={() => change({ ...operation, scope: 'me' })}/> Delete for Me</label>
            <label><input type="radio" name="message-scope" checked={operation.scope === 'everyone'}
                onChange={() => change({ ...operation, scope: 'everyone' })}/> Delete for Everyone</label>
        </fieldset>}
        {error && <p className="error" role="alert">{error}</p>}
        <div className="formactions">
            <button type="button" className="btn outline" onClick={close} disabled={busy}>Cancel</button>
            <button type="button" className="btn danger" disabled={busy}
                onClick={final ? submit : () => change({ ...operation, step: 2 })}>
                {busy ? 'Deleting…' : final ? 'Confirm Delete' : 'Delete'}
            </button>
        </div>
    </Modal>;
}

export default function Messages({ user }) {
    const writable = canWrite(user, 'messages');
    const patient = user.role === 'PATIENT';
    const [workspace, setWorkspace] = useState(emptyWorkspace);
    const [selected, setSelected] = useState('');
    const [revision, setRevision] = useState(0);
    const [loading, setLoading] = useState(true);
    const [text, setText] = useState('');
    const [err, setErr] = useState('');
    const [syncErr, setSyncErr] = useState('');
    const [notice, setNotice] = useState('');
    const [busy, setBusy] = useState(false);
    const [sending, setSending] = useState(false);
    const [foreground, setForeground] = useState(document.visibilityState === 'visible' && document.hasFocus());
    const [openMenu, setOpenMenu] = useState(null);
    const [operation, setOperation] = useState(null);
    const [operationError, setOperationError] = useState('');
    const threadRef = useRef(null);
    const scrollState = useRef({ patientId: '', lastId: null, pinned: true });
    const sentMessage = useRef(null);
    const inFlight = useRef(false);
    const refreshEpoch = useRef(0);
    const deliveredAckRef = useRef(new Set());
    const seenAckRef = useRef(new Set());
    const pid = patient ? String(user.patient_id) : selected;
    const selectedPatient = workspace.patients.find(row => String(row.id) === pid);
    const hasRecipient = Boolean(selectedPatient);
    const thread = hasRecipient && workspace.patientId === pid ? workspace.messages : emptyWorkspace.messages;
    const lastId = thread.at(-1)?.id;
    const conversations = filterPatients(workspace.patients.filter(row => row.last_message_id), '');

    function refresh() {
        refreshEpoch.current++;
        setRevision(value => value + 1);
    }

    function selectPatient(patientId) {
        if (String(patientId) === pid) return;
        refreshEpoch.current++;
        scrollState.current = { patientId: '', lastId: null, pinned: true };
        setSelected(String(patientId));
        setText('');
        setErr('');
        setNotice('');
        setOpenMenu(null);
    }

    useLayoutEffect(() => {
        if (!hasRecipient || workspace.patientId !== pid) return;
        const viewport = threadRef.current;
        const previous = scrollState.current;
        const sent = sentMessage.current;
        const justSent = sent?.patientId === pid && thread.some(row => String(row.id) === String(sent.id));
        if (justSent) sentMessage.current = null;
        if (previous.patientId !== pid || justSent || (previous.pinned && lastId !== previous.lastId)) {
            viewport.scrollTop = viewport.scrollHeight;
        }
        scrollState.current = { patientId: pid, lastId,
            pinned: viewport.scrollHeight - viewport.scrollTop - viewport.clientHeight <= 32 };
    }, [pid, lastId, hasRecipient, workspace.patientId, thread]);

    useEffect(() => {
        let timer = null;
        let active = true;
        let syncing = false;
        const controller = new AbortController();
        const epoch = refreshEpoch.current;
        const path = !patient && pid ? '/messages/workspace?patient_id=' + encodeURIComponent(pid) : '/messages/workspace';
        setLoading(true);

        async function synchronize() {
            if (!active || syncing || document.visibilityState !== 'visible') return;
            syncing = true;
            try {
                const latest = await api(path, { signal: controller.signal });
                if (!active || epoch !== refreshEpoch.current) return;
                const available = latest.patients.some(row => String(row.id) === pid);
                setWorkspace({ ...latest, patientId: pid });
                setSyncErr('');
                if (pid && !available) {
                    if (!patient) setSelected('');
                    setText('');
                    setOpenMenu(null);
                    setOperation(null);
                }
            } catch (error) {
                if (!active || epoch !== refreshEpoch.current) return;
                if (error.status === 401 || error.status === 403) {
                    setWorkspace(emptyWorkspace);
                    setOpenMenu(null);
                    setOperation(null);
                    if (error.status === 403) window.dispatchEvent(new Event('clinic-permissions-changed'));
                }
                setSyncErr(error.message);
            } finally {
                syncing = false;
                if (active && epoch === refreshEpoch.current) setLoading(false);
            }
        }
        const startPolling = () => {
            if (document.visibilityState !== 'visible') return;
            synchronize();
            if (timer === null) timer = window.setInterval(synchronize, 3000);
        };
        const stopPolling = () => {
            if (timer !== null) window.clearInterval(timer);
            timer = null;
        };
        const handleVisibility = () => {
            const visible = document.visibilityState === 'visible';
            setForeground(visible && document.hasFocus());
            if (visible) startPolling();
            else stopPolling();
        };
        const handleFocus = () => {
            setForeground(document.visibilityState === 'visible');
            startPolling();
        };
        const handleBlur = () => setForeground(false);
        document.addEventListener('visibilitychange', handleVisibility);
        window.addEventListener('focus', handleFocus);
        window.addEventListener('blur', handleBlur);
        startPolling();
        return () => {
            active = false;
            controller.abort();
            stopPolling();
            document.removeEventListener('visibilitychange', handleVisibility);
            window.removeEventListener('focus', handleFocus);
            window.removeEventListener('blur', handleBlur);
        };
    }, [pid, patient, revision]);

    useEffect(() => {
        const pending = workspace.pending_delivery_ids.map(String).filter(id => !deliveredAckRef.current.has(id));
        if (!pending.length) return;
        pending.forEach(id => deliveredAckRef.current.add(id));
        acknowledgeMessages('/messages/delivered', pending).catch(error => {
            pending.forEach(id => deliveredAckRef.current.delete(id));
            setSyncErr(error.message);
        });
    }, [workspace.pending_delivery_ids]);

    useEffect(() => {
        if (!foreground || !threadRef.current || typeof IntersectionObserver === 'undefined') return undefined;
        const incomingUnseen = new Set(thread
            .filter(message => !message.deleted_at && isIncomingMessage(message, user.role) && !message.seen_at)
            .map(message => String(message.id)));
        const observer = new IntersectionObserver(entries => {
            if (document.visibilityState !== 'visible' || !document.hasFocus()) return;
            const visibleIds = entries
                .filter(entry => entry.isIntersecting && entry.intersectionRatio >= 0.5)
                .map(entry => String(entry.target.dataset.messageId))
                .filter(id => incomingUnseen.has(id) && !seenAckRef.current.has(id));
            if (!visibleIds.length) return;
            visibleIds.forEach(id => seenAckRef.current.add(id));
            acknowledgeMessages('/messages/seen', visibleIds).catch(error => {
                visibleIds.forEach(id => seenAckRef.current.delete(id));
                setSyncErr(error.message);
            });
        }, { root: threadRef.current, threshold: 0.5 });
        for (const element of threadRef.current.querySelectorAll('[data-message-id]')) {
            if (incomingUnseen.has(String(element.dataset.messageId))) observer.observe(element);
        }
        return () => observer.disconnect();
    }, [foreground, thread, user.role]);

    function openOperation(next) {
        setOpenMenu(null);
        setOperationError('');
        setNotice('');
        setOperation({ ...next, patientId: pid });
    }

    function closeOperation() {
        if (!inFlight.current) setOperation(null);
    }

    function runMutation(action) {
        if (!writable || inFlight.current) return;
        inFlight.current = true;
        setBusy(true);
        return action().finally(() => {
            inFlight.current = false;
            setBusy(false);
        });
    }

    function send(event) {
        event.preventDefault();
        if (!text.trim() || !hasRecipient) return;
        return runMutation(async () => {
            setNotice('');
            setErr('');
            setSending(true);
            try {
                const { id } = await api('/records/messages', { method: 'POST', body: JSON.stringify({ patient_id: pid, message: text.trim() }) });
                sentMessage.current = { patientId: pid, id };
                setText('');
                refresh();
            } catch (error) {
                setErr(error.message);
            } finally {
                setSending(false);
            }
        });
    }

    function updateThread(patientId, transform) {
        setWorkspace(current => {
            if (current.patientId !== patientId) return current;
            const messages = transform(current.messages);
            const last = messages.at(-1);
            const unread = messages.filter(row => !row.deleted_at && !row.seen_at && isIncomingMessage(row, user.role)).length;
            return {
                ...current,
                messages,
                patients: current.patients.map(row => String(row.id) === patientId
                    ? { ...row, last_message_id: last?.id, preview: last?.message.slice(0, 120),
                        sent_at: last?.created_at, unread_count: unread }
                    : row),
            };
        });
    }

    function executeOperation(event) {
        event?.preventDefault();
        if (!operation || operation.patientId !== pid || !hasRecipient) return;
        const { kind, id, scope, revision: messageRevision, patientId } = operation;
        const draft = operation.text?.trim();
        if (kind === 'edit' && !draft) return;
        return runMutation(async () => {
            setOperationError('');
            try {
                if (kind === 'edit') {
                    const result = await api('/messages/' + id, { method: 'PUT',
                        body: JSON.stringify({ message: draft, revision: messageRevision }) });
                    updateThread(patientId, rows => rows.map(row => row.id === id
                        ? { ...row, message: draft, revision: result.revision, edited_at: result.edited_at || row.edited_at }
                        : row));
                } else if (kind === 'conversation') {
                    await api('/messages/conversations/' + patientId, { method: 'DELETE' });
                    updateThread(patientId, () => []);
                    setSelected('');
                    setText('');
                    setNotice('Conversation deleted successfully.');
                } else {
                    await api('/messages/' + id + '?scope=' + scope, { method: 'DELETE' });
                    updateThread(patientId, rows => scope === 'me' ? rows.filter(row => row.id !== id)
                        : rows.map(row => row.id === id ? { ...row, deleted_at: true, message: deletedPlaceholder } : row));
                }
                refresh();
                setOperation(null);
            } catch (error) {
                setOperationError(error.message);
                if (error.status === 403) window.dispatchEvent(new Event('clinic-permissions-changed'));
            }
        });
    }

    const menu = (key, label, children) => <Actions label={label} open={openMenu === key}
        toggle={() => setOpenMenu(current => current === key ? null : key)}
        close={() => setOpenMenu(current => current === key ? null : current)}>{children}</Actions>;

    return <>
        <Heading title="Secure messaging" description="Private clinic and patient conversations.">
            <button className="btn outline" type="button" disabled={loading} onClick={refresh}>Refresh messages</button>
        </Heading>
        <div className={'conversation' + (patient ? ' patient-conversation' : '')}>
            {!patient && <section className="card message-sidebar" aria-label="Patient conversations">
                <h2>Patients</h2>
                <PatientPicker value={pid} patients={workspace.patients} onSelect={selectPatient}
                    label="Search patients" hideLabel placeholder="Search patients..."
                    optionAccessory={row => <UserAvatar user={row} accountId={row.profile_user_id} size="message"/>}
                    empty="No active patients available." disabled={busy}
                    loading={loading && !workspace.patients.length} error={!workspace.patients.length && syncErr}/>
                <div className="message-conversation-list">
                    {!loading && !syncErr && !conversations.length && <p className="muted">No conversations yet.</p>}
                    {conversations.map(row => <button type="button" disabled={busy} key={row.id}
                        aria-pressed={String(row.id) === pid}
                        className={'btn message-thread-select ' + (String(row.id) === pid ? '' : 'outline')}
                        onClick={() => selectPatient(row.id)}>
                        <span className="message-thread-details">
                            <span className="message-thread-name"><span title={row.name}>{row.name}</span>
                                {row.unread_count > 0 && <small className="message-unread">{row.unread_count} unread</small>}
                            </span>
                            <small className="message-preview" title={row.preview}>{row.preview}</small>
                            <small className="message-preview">{formatMessageTimestamp(row.sent_at)}</small>
                        </span>
                        <UserAvatar user={row} accountId={row.profile_user_id} size="conversation"/>
                    </button>)}
                </div>
            </section>}
            <section className="card message-panel" aria-label="Conversation">
                <div className="message-heading">
                    <h2 title={patient ? 'Spine & Motion clinic' : selectedPatient?.name}>
                        {patient ? 'Spine & Motion clinic' : selectedPatient?.name || 'Select a patient'}
                    </h2>
                    {patient ? <UserAvatar user={{ name: 'Spine Motion' }} clinic size="chat-header"/>
                        : selectedPatient && <UserAvatar user={selectedPatient} accountId={selectedPatient.profile_user_id} size="chat-header"/>}
                    {patient && selectedPatient?.unread_count > 0 &&
                        <small className="message-unread">{selectedPatient.unread_count} unread</small>}
                    <div className="message-heading-actions">
                        {writable && hasRecipient && thread.length > 0 && menu('conversation', 'Conversation actions',
                            <button type="button" className="message-destructive"
                                onClick={() => openOperation({ kind: 'conversation', step: 1 })}><TrashIcon/> Delete Conversation</button>)}
                    </div>
                </div>
                <div className="thread" ref={threadRef} role="region" aria-label="Message history" tabIndex={0} onScroll={event => {
                    const viewport = event.currentTarget;
                    scrollState.current.pinned = viewport.scrollHeight - viewport.scrollTop - viewport.clientHeight <= 32;
                }}>
                    {thread.map((m, index) => {
                        const senderRole = messageSenderRole(m, user.role);
                        const roleClass = senderRole ? senderRole.toLowerCase() : 'unknown';
                        const roleLabel = senderRole
                            ? senderRole.charAt(0) + senderRole.slice(1).toLowerCase()
                            : 'Clinic';
                        const senderName = m.sender_name || (m.owned && user.name) || m.sender || 'Unknown sender';
                        const sameSender = m.sender_id != null && m.sender_id === thread[index - 1]?.sender_id;
                        const senderAvatar = { name: senderName, profile_picture_updated_at: m.sender_profile_picture_updated_at };
                        return <div className={'message-group' + (m.owned ? ' mine' : '') + (sameSender ? ' same-sender' : '')}
                            data-message-id={m.id} key={m.id}>
                            <UserAvatar user={senderAvatar} accountId={m.sender_id} size="message"/>
                            <div className="message-content">
                                <div className="message-sender">
                                    <strong className="message-sender-name">{senderName}</strong>
                                    <span className={'message-role role-' + roleClass}>{roleLabel}</span>
                                </div>
                                <div className="message-bubble-row">
                                    <div className={'bubble role-' + roleClass + (m.deleted_at ? ' message-deleted' : '')}>
                                        {m.deleted_at ? deletedPlaceholder : m.message}
                                    </div>
                                    {writable && menu(m.id, 'Message actions', <>
                                        {m.owned && !m.deleted_at && <button type="button"
                                            onClick={() => openOperation({ kind: 'edit', id: m.id, text: m.message, revision: m.revision })}>Edit Message</button>}
                                        <button type="button" className="message-destructive"
                                            onClick={() => openOperation({ kind: 'message', id: m.id, scope: 'me',
                                                allowEveryone: m.owned && !m.deleted_at, step: 1 })}>
                                            <TrashIcon/> {m.owned && !m.deleted_at ? 'Delete Message' : 'Delete for Me'}
                                        </button>
                                    </>)}
                                </div>
                                <small className="message-timestamp">{formatMessageTimestamp(m.created_at)}</small>
                                {m.owned && !m.deleted_at && <small className={'message-status ' + (m.seen_at ? 'seen' : '')}>
                                    {messageStatus(m)}
                                </small>}
                                {m.edited_at && !m.deleted_at && <small className="message-timestamp">Edited</small>}
                            </div>
                        </div>;
                    })}
                    {!thread.length && <div className="message-empty">
                        {loading ? <p role="status">Loading messages…</p> : syncErr ? <>
                            <h3>Unable to load messages</h3>
                            <button type="button" className="btn outline" onClick={refresh}>Retry</button>
                        </> : hasRecipient ? <>
                            <h3>Start a conversation</h3>
                            <p>No messages yet. Send a message to begin the conversation.</p>
                        </> : patient ? <p>This conversation is unavailable.</p> : <>
                            <h3>Select a conversation</h3>
                            <p>Choose a patient to start or continue a conversation.</p>
                        </>}
                    </div>}
                </div>
                <footer className="message-composer">
                    <div className="message-feedback">
                        {(err || syncErr) && <p className="error" role="alert" title={err || syncErr}>{err || syncErr}</p>}
                        {notice && <p className="notice" role="status">{notice}</p>}
                    </div>
                    {writable ? <form onSubmit={send}>
                        <input aria-label="Message" placeholder="Write a message…" value={text} disabled={!hasRecipient} readOnly={busy}
                            onChange={event => setText(event.target.value)}/>
                        <button className="btn" disabled={busy || !hasRecipient || !text.trim()}>{sending ? 'Sending…' : 'Send'}</button>
                    </form> : <p className="muted">View-only access. Contact the owner to request editing permission.</p>}
                </footer>
            </section>
        </div>
        {operation?.kind === 'edit' && <Modal title="Edit Message" close={closeOperation}>
            <form className="stack" onSubmit={executeOperation}>
                <label className="field">Message
                    <textarea autoFocus value={operation.text} onChange={event => setOperation(current => ({
                        ...current, text: event.target.value,
                    }))}/>
                </label>
                {operationError && <p className="error" role="alert">{operationError}</p>}
                <div className="formactions">
                    <button type="button" className="btn outline" onClick={closeOperation} disabled={busy}>Cancel</button>
                    <button className="btn" disabled={busy || !operation.text.trim()}>{busy ? 'Saving…' : 'Save Changes'}</button>
                </div>
            </form>
        </Modal>}
        {operation && operation.kind !== 'edit' && <DeletionDialog operation={operation} change={setOperation}
            close={closeOperation} submit={executeOperation} busy={busy} error={operationError}/>}
    </>;
}
