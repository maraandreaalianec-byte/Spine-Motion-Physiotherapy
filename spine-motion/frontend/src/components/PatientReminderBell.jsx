import React, { useRef, useState } from 'react';
import { Modal, useData } from './Common';
import { api } from '../services/api';
import { formatAppointmentInstant } from '../services/appointmentDisplay';
import '../styles/patient-reminders.css';
import ReminderText from './ReminderText';

const endpoint = '/reminders/notifications';

export default function PatientReminderBell({ viewAppointment }) {
    const [open, setOpen] = useState(false);
    const [working, setWorking] = useState(false);
    const [actionError, setActionError] = useState('');
    const bell = useRef(null);
    const request = useRef(false);
    const { data, error, loading, refresh, syncError } = useData([endpoint], { key: endpoint, endpoint });
    const feed = data[endpoint];
    const unread = feed?.unread_count || 0;

    function close() {
        if (request.current) return;
        setOpen(false);
        bell.current?.focus();
    }

    async function act(task) {
        if (request.current) return;
        request.current = true;
        setWorking(true);
        setActionError('');
        try {
            await task();
        } catch (failure) {
            setActionError(failure.message);
            refresh();
        } finally {
            request.current = false;
            setWorking(false);
        }
    }

    return <>
        <button ref={bell} className="btn outline patient-reminder-bell" type="button"
            aria-label={unread ? `Notifications, ${unread} unread` : 'Notifications'}
            aria-haspopup="dialog" aria-expanded={open}
            onClick={() => { setActionError(''); setOpen(true); refresh(); }}>
            <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.7" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
                <path d="M18 8a6 6 0 0 0-12 0c0 6-2 7-2 8h16c0-1-2-2-2-8M10 20a2 2 0 0 0 4 0"/>
            </svg>
            {unread > 0 && <span className="patient-reminder-count" aria-hidden="true">{unread > 99 ? '99+' : unread}</span>}
        </button>
        {open && <Modal title="Notifications" className="patient-reminder-dialog" close={close}>
            {(actionError || error || syncError) && <p className="error" role="alert">{actionError || error || syncError}</p>}
            {error && <button type="button" className="btn outline" onClick={refresh}>Refresh notifications</button>}
            {loading && !feed && <p role="status">Loading notifications…</p>}
            {!loading && !error && !feed?.notifications.length && <p className="empty">No upcoming appointment reminders.</p>}
            <div className="patient-reminder-list">
                {feed?.notifications.map(notice => <article className="patient-reminder-card" key={notice.id}>
                    <header>
                        <div><h3>Upcoming Appointment Reminder</h3><p className="muted">Spine &amp; Motion Physiotherapy</p></div>
                        {!notice.read_at && <button className="btn outline" type="button" disabled={working} onClick={() => act(async () => {
                            await api(`${endpoint}/${notice.id}/read`, { method: 'PUT' });
                            refresh();
                        })}>Mark as Read</button>}
                    </header>
                    <ReminderText className="patient-reminder-message" message={notice.message}/>
                    <dl>
                        {notice.service_name && <div><dt>Service</dt><dd>{notice.service_name}</dd></div>}
                        <div><dt>Appointment date</dt><dd>{notice.formatted_date}</dd></div>
                        <div><dt>Time</dt><dd>{notice.formatted_time}</dd></div>
                        <div><dt>Appointment type</dt><dd>{notice.visit_type}</dd></div>
                    </dl>
                    <button className="btn patient-reminder-view" type="button" disabled={working} onClick={() => act(async () => {
                        await viewAppointment(notice.appointment_id);
                        setOpen(false);
                    })}>View Appointment</button>
                    <p className="muted">{notice.read_at ? 'Read' : 'Unread'} · {formatAppointmentInstant(notice.available_at)}</p>
                </article>)}
            </div>
        </Modal>}
    </>;
}
