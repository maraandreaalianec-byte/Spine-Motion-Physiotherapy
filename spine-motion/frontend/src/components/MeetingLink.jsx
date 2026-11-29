import React, { useState } from 'react';
import { safeMeetingLink } from '../services/appointmentDisplay';

export default function MeetingLink({ appointment }) {
    const [copyStatus, setCopyStatus] = useState(null);
    if (appointment.visit_type !== 'Online') return null;

    const url = safeMeetingLink(appointment.meeting_link);
    const closed = ['Cancelled', 'Declined', 'No-show', 'Completed'].includes(appointment.status);
    async function copyLink() {
        try {
            await navigator.clipboard.writeText(url);
            setCopyStatus({ url, message: 'Link copied.' });
        } catch {
            setCopyStatus({ url, message: 'Select the URL to copy it.' });
        }
    }

    return <section className="notice appointment-meeting">
        <div className="appointment-meeting-heading">
            <svg aria-hidden="true" viewBox="0 0 24 24" focusable="false">
                <rect x="3" y="6" width="13" height="12" rx="2"/>
                <path d="m16 10 5-3v10l-5-3"/>
            </svg>
            <h3>Meeting Link</h3>
        </div>
        <p>{closed
            ? 'This appointment is closed. Joining is unavailable.'
            : url
                ? 'Your online consultation meeting link is now available.'
                : 'Meeting link will show here, wait a couple of minutes.'}</p>
        {url && !closed && <>
            <p className="appointment-meeting-url">{url}</p>
            <div className="actions">
                <a className="btn" href={url} target="_blank" rel="noopener noreferrer">Join Meeting</a>
                <button type="button" className="btn outline" onClick={copyLink}>Copy link</button>
            </div>
            {copyStatus?.url === url && <small role="status">{copyStatus.message}</small>}
        </>}
    </section>;
}
