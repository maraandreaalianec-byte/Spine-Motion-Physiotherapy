import React, { useState } from 'react';
import { today } from '../services/api';
import { calendarMonthCells, shiftCalendarMonth } from '../services/calendarDates';
import { appointmentDateValue, formatAppointmentTime } from '../services/appointmentDisplay';
import { Status } from './Common';
// Use UTC calendar arithmetic so date-only values are stable across device time zones.
function iso(d) {
    return `${d.getUTCFullYear()}-${String(d.getUTCMonth() + 1).padStart(2, '0')}-${String(d.getUTCDate()).padStart(2, '0')}`;
}
function parseDate(value) {
    const [year, month, day] = value.split('-').map(Number);
    return new Date(Date.UTC(year, month - 1, day));
}
export default function Calendar({ rows, patients = [], services = [], open, patient }) {
    const [day, setDay] = useState(today()), [mode, setMode] = useState('month');
    const base = parseDate(day);
    if (mode === 'week')
        base.setUTCDate(base.getUTCDate() - base.getUTCDay());
    // Build the visible calendar days for the selected day or week.
    const days = Array.from({ length: mode === 'week' ? 7 : 1 }, (_, i) => {
        const d = new Date(base);
        d.setUTCDate(d.getUTCDate() + i);
        return d;
    });
    const monthCells = mode === 'month' ? calendarMonthCells(day) : [];
    const monthLabel = new Intl.DateTimeFormat('en-PH', {
        month: 'long',
        year: 'numeric',
        timeZone: 'UTC',
    }).format(new Date(Date.UTC(base.getUTCFullYear(), base.getUTCMonth(), 1)));
    // Move between months, weeks, or days while keeping the selected date in range.
    function move(n) {
        if (mode === 'month') {
            setDay(shiftCalendarMonth(day, n));
            return;
        }
        const d = parseDate(day);
        d.setUTCDate(d.getUTCDate() + n * (mode === 'week' ? 7 : 1));
        setDay(iso(d));
    }
    const appointmentsForDate = date => rows
        .filter(a => appointmentDateValue(a.visit_date) === date && !['Cancelled', 'Declined'].includes(a.status))
        .sort((a, b) => String(a.visit_time).localeCompare(String(b.visit_time)));
    const appointmentLabel = appointment => patient
        ? appointment.service_name || services.find(s => String(s.id) === String(appointment.service_id))?.name || 'Visit'
        : `${patients.find(p => String(p.id) === String(appointment.patient_id))?.name || 'Patient #' + appointment.patient_id}${appointment.service_name ? ' · ' + appointment.service_name : ''}`;
    return <section className="card">
        <div className="pagehead" style={{ marginBottom: 16 }}>
            <h2 style={{ margin: 0 }}>Appointment schedule</h2>
            <div className="actions">
                <button className="btn outline" onClick={() => move(-1)}>‹</button>
                <button className="btn outline" onClick={() => setDay(today())}>Today</button>
                <button className="btn outline" onClick={() => move(1)}>›</button>
                <button className={'btn ' + (mode === 'day' ? '' : 'outline')} onClick={() => setMode('day')}>Day</button>
                <button className={'btn ' + (mode === 'week' ? '' : 'outline')} onClick={() => setMode('week')}>Week</button>
                <button className={'btn ' + (mode === 'month' ? '' : 'outline')} onClick={() => setMode('month')}>Month</button>
            </div>
        </div>
        <div className="calendar-scroll">
            {mode === 'month' ? <>
                <h3 className="calendar-month-label">{monthLabel}</h3>
                <div className="calendar-weekdays" aria-hidden="true">
                    {['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'].map(weekday =>
                        <span key={weekday}>{weekday}</span>)}
                </div>
                <div className="calendar-month-grid">
                    {monthCells.map((date, index) => {
                        if (!date) return <div className="calendar-month-day empty-day" key={`empty-${index}`}/>;
                        const appointments = appointmentsForDate(date);
                        const classes = [
                            'calendar-month-day',
                            date === today() ? 'is-today' : '',
                            appointments.length ? 'has-appointments' : '',
                        ].filter(Boolean).join(' ');
                        return <div className={classes} key={date}>
                            <strong className="calendar-month-date">{Number(date.slice(-2))}</strong>
                            <div className="calendar-month-events">
                                {appointments.map(appointment => <button
                                    className="calendar-event month-event"
                                    key={appointment.id}
                                    title={`${formatAppointmentTime(appointment.visit_time)} · ${appointmentLabel(appointment)} · ${appointment.status}`}
                                    aria-label={`${formatAppointmentTime(appointment.visit_time)} · ${appointmentLabel(appointment)} · ${appointment.status}`}
                                    onClick={() => open(appointment)}
                                >{formatAppointmentTime(appointment.visit_time)} · {appointmentLabel(appointment)}</button>)}
                            </div>
                        </div>;
                    })}
                </div>
            </> : <div className="calendar-grid" style={{ gridTemplateColumns: `repeat(${days.length},minmax(${mode === 'week' ? 110 : 180}px,1fr))` }}>
                {days.map(d => {
                    const date = iso(d);
                    return <div className="calendar-day" key={date}>
                        <strong>{new Intl.DateTimeFormat('en-PH', {
                            weekday: 'short', month: 'short', day: 'numeric', timeZone: 'UTC',
                        }).format(d)}</strong>
                        {appointmentsForDate(date).map(appointment => <button
                            className="calendar-event"
                            key={appointment.id}
                            onClick={() => open(appointment)}
                        >
                            <b>{formatAppointmentTime(appointment.visit_time)}</b>
                            <span>{appointmentLabel(appointment)}</span>
                            <Status value={appointment.status}/>
                        </button>)}
                    </div>;
                })}
            </div>}
        </div>
    </section>;
}
