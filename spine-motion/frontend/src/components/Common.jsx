import React, { useState, useEffect, useCallback } from 'react';
import { api, money } from '../services/api';
export function useData(paths) {
    const [data, setData] = useState({}), [error, setError] = useState(''), [loading, setLoading] = useState(true), [revision, setRevision] = useState(0);
    const refresh = useCallback(() => setRevision(v => v + 1), []);
    const key = paths.join('|');
    useEffect(() => {
        let live = true;
        setLoading(true);
        setError('');
        Promise.all(paths.map(async (p) => [p, await api(p)])).then(v => {
            if (live)
                setData(Object.fromEntries(v));
        }).catch(e => {
            if (live) {
                setData({});
                setError(e.message);
            }
        }).finally(() => {
            if (live)
                setLoading(false);
        });
        return () => {
            live = false;
        };
    }, [key, revision]);
    return {
        data, error, loading, refresh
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
export function Modal({ title, close, children }) {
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
        <section className="card modal" role="dialog" aria-modal="true" aria-label={title}>
            <div className="pagehead">
                <h2>{title}</h2>
                <button className="btn outline" onClick={close} aria-label="Close">×</button>
            </div>
            {children}
        </section>
    </div>;
}
export function Display({ value, field, refs = {}, record }) {
    if (value == null || value === '')
        return '—';
    if (field.type === 'ref') {
        const match = (refs[field.ref] || []).find(r => String(r.id) === String(value));
        if (field.key === 'service_id' && record?.service_name)
            return record.service_name;
        if (field.key === 'appointment_id' && match)
            return [match.visit_date, match.service_name, `#${match.id}`].filter(Boolean).join(' · ');
        return match?.name || match?.username || (match?.visit_date ? `${match.visit_date} / #${match.id}` : `#${value}`);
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
