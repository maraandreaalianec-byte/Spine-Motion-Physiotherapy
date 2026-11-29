import React, { useState, useEffect, useCallback, useRef } from 'react';
import { formatPaymentDate, paymentBillLabel, paymentMethodLabel } from '../services/paymentForm';
import { api, money } from '../services/api';
import { formatAppointmentDate, formatAppointmentTime } from '../services/appointmentDisplay';
export function useData(paths, sync) {
    const [data, setData] = useState({}), [error, setError] = useState(''), [loading, setLoading] = useState(true), [revision, setRevision] = useState(0);
    const [syncError, setSyncError] = useState('');
    const syncRequest = useRef(null);
    const refresh = useCallback(() => setRevision(v => v + 1), []);
    const syncNow = useCallback(() => syncRequest.current?.(), []);
    const key = paths.join('|');
    const syncKey = sync?.key;
    const syncEndpoint = sync?.endpoint;
    useEffect(() => {
        let live = true;
        let inFlight = true;
        const controller = new AbortController();
        setLoading(true);
        setError('');
        setSyncError('');
        Promise.all(paths.map(async (p) => [p, await api(p, { signal: controller.signal })])).then(v => {
            if (live)
                setData(Object.fromEntries(v));
        }).catch(e => {
            if (live) {
                setData({});
                setError(e.message);
            }
        }).finally(() => {
            inFlight = false;
            if (live)
                setLoading(false);
        });
        async function syncRecordList() {
            if (!live || inFlight || document.visibilityState === 'hidden') return;
            inFlight = true;
            try {
                const latest = await api(syncEndpoint, { signal: controller.signal });
                if (live) {
                    setData(current => ({ ...current, [syncKey]: latest }));
                    setSyncError('');
                }
            } catch (e) {
                if (live) setSyncError(e.message);
            } finally {
                inFlight = false;
            }
        }
        let timer;
        if (syncKey && syncEndpoint) {
            syncRequest.current = syncRecordList;
            timer = window.setInterval(syncRecordList, 15000);
            window.addEventListener('focus', syncRecordList);
            document.addEventListener('visibilitychange', syncRecordList);
        }
        return () => {
            live = false;
            controller.abort();
            syncRequest.current = null;
            if (timer !== undefined) {
                window.clearInterval(timer);
                window.removeEventListener('focus', syncRecordList);
                document.removeEventListener('visibilitychange', syncRecordList);
            }
        };
    }, [key, revision, syncKey, syncEndpoint]);
    return {
        data, error, loading, refresh, syncNow, syncError
    };
}
export function Heading({ title, description, children }) {
    return <div className="pagehead">
        <div>
            <h1>{title}</h1>
            {description && <p className="muted">{description}</p>}
        </div>
        {children}
    </div>;
}
export function Stat({ label, value, note }) {
    return <section className="card stat">
        <small>{label}</small>
        <strong>{value}</strong>
        {note && <small>{note}</small>}
    </section>;
}
export function Status({ value }) {
    return <span className={'pill ' + String(value).toLowerCase().replaceAll(' ', '-')}>{value}</span>;
}
export function Modal({ title, close, children, className = '' }) {
    useEffect(() => {
        const key = e => {
            if (e.key === 'Escape')
                close();
        };
        document.addEventListener('keydown', key);
        return () => document.removeEventListener('keydown', key);
    }, [close]);
    return <div className="modal-bg" onMouseDown={e => {
        if (e.target === e.currentTarget)
            close();
    }}>
        <section className={`card modal ${className}`.trim()} role="dialog" aria-modal="true" aria-label={title}>
            <div className="pagehead">
                <h2>{title}</h2>
                <button className="btn outline" onClick={close} aria-label="Close">×</button>
            </div>
            {children}
        </section>
    </div>;
}
export function Display({ value, field, refs = {}, record }) {
    if (field.key === 'exercise_id' && record?.custom_exercise_name)
        return record.custom_exercise_name;
    if (value == null || value === '')
        return '—';
    if (field.key === 'visit_date') return formatAppointmentDate(value);
    if (field.key === 'visit_time') return formatAppointmentTime(value);
    if (['bill_date', 'due_date', 'payment_date'].includes(field.key)) return formatPaymentDate(value);
    if (field.key === 'method') return paymentMethodLabel(value);
    if (field.key === 'bill_id' && record?.bill_id != null) return paymentBillLabel(record);
    if (field.type === 'ref') {
        const match = (refs[field.ref] || []).find(r => String(r.id) === String(value));
        if (field.key === 'service_id' && record?.service_name)
            return record.service_name;
        if (field.key === 'appointment_id' && match)
            return [match.visit_date && formatAppointmentDate(match.visit_date), match.service_name, `#${match.id}`].filter(Boolean).join(' · ');
        if (field.key === 'exercise_id')
            return match?.name || record?.exercise_name || `#${value}`;
        return match?.name || match?.username || (match?.visit_date ? `${formatAppointmentDate(match.visit_date)} / #${match.id}` : `#${value}`);
    }
    if (field.type === 'checkbox')
        return value ? 'Yes' : 'No';
    if (field.key === 'status' || field.key === 'role')
        return <Status value={value}/>;
    if ([
        'amount', 'rate', 'discount', 'paid', 'balance'
    ].includes(field.key))
        return money(value);
    return String(value);
}
