import React, { useState } from 'react';
import { today } from '../services/api';
import { Status } from './Common';
// Convert a date to YYYY-MM-DD for comparison with appointment records.
function iso(d) {
    return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
}
export default function Calendar({ rows, patients = [], services = [], open, patient }) {
    const [day, setDay] = useState(today()), [mode, setMode] = useState('week');
    const base = new Date(day + 'T12:00:00');
    if (mode === 'week')
        base.setDate(base.getDate() - (base.getDay() + 6) % 7);
    // Build the visible calendar days for the selected day or week.
    const days = Array.from({ length: mode === 'week' ? 7 : 1 }, (_, i) => {
        const d = new Date(base);
        d.setDate(d.getDate() + i);
        return d;
    });
    // Move to the previous or next day/week.
    function move(n) {
        const d = new Date(day + 'T12:00:00');
        d.setDate(d.getDate() + n * (mode === 'week' ? 7 : 1));
        setDay(iso(d));
    }
    return <section className="card">
        <div className="pagehead" style={{ marginBottom: 16 }}>
            <h2 style={{ margin: 0 }}>Appointment schedule</h2>
            <div className="actions">
                <button className="btn outline" onClick={() => move(-1)}>‹</button>
                <button className="btn outline" onClick={() => setDay(today())}>Today</button>
                <button className="btn outline" onClick={() => move(1)}>›</button>
                <button className={'btn ' + (mode === 'day' ? '' : 'outline')} onClick={() => setMode('day')}>Day</button>
                <button className={'btn ' + (mode === 'week' ? '' : 'outline')} onClick={() => setMode('week')}>Week</button>
            </div>
        </div>
        <div className="calendar-scroll">
            <div className="calendar-grid" style={{ gridTemplateColumns: `repeat(${days.length},minmax(${mode === 'week' ? 110 : 180}px,1fr))` }}>
                {days.map(d => <div className="calendar-day" key={iso(d)}>
                    <strong>{d.toLocaleDateString('en-PH', { weekday: 'short', month: 'short', day: 'numeric' })}</strong>
                    {rows.filter(a => a.visit_date === iso(d) && !['Cancelled', 'Declined'].includes(a.status)).sort((a, b) => String(a.visit_time).localeCompare(b.visit_time)).map(a => <button className="calendar-event" key={a.id} onClick={() => open(a)}>
                        <b>{String(a.visit_time).slice(0, 5)}</b>
                        <span>
                            {patient
                                ? a.service_name || services.find(s => String(s.id) === String(a.service_id))?.name || 'Visit'
                                : `${patients.find(p => String(p.id) === String(a.patient_id))?.name || 'Patient #' + a.patient_id}${a.service_name ? ' · ' + a.service_name : ''}`}
                        </span>
                        <Status value={a.status}/>
                    </button>)}
                </div>)}
            </div>
        </div>
    </section>;
}
