import React, { useState } from 'react';
import { useParams, Link } from 'react-router-dom';
import { Heading, useData, Display } from '../components/Common';
import modules from '../services/modules.json';
import { canView } from '../services/permissions';
import { formatDateOfBirth } from '../services/dateFormatting';
export default function Profile({ user }) {
    const { id } = useParams();
    const types = [
        'patients', 'appointments', 'notes', 'bills', 'payments', 'programs', 'messages'
    ].filter(module => canView(user, module));
    const { data, error, loading } = useData(types.map(t => '/records/' + t));
    const [tab, setTab] = useState('patients');
    const get = t => data['/records/' + t] || [], p = get('patients').find(x => String(x.id) === id), b = get('bills').filter(x => String(x.patient_id) === id);
    const rows = tab === 'patients' ? (p ? [p] : []) : tab === 'payments' ? get(tab).filter(x => b.some(y => y.id === x.bill_id)) : get(tab).filter(x => String(x.patient_id) === id);
    return <>
        <Heading title={p?.name || 'Patient profile'} description={p?.condition_name || ''}>
            <Link className="btn outline" to="/patients">Back to patients</Link>
        </Heading>
        {error && <p className="error">{error}</p>}
        <div className="tabs">
            {types.map(t => <button key={t} className={tab === t ? 'active' : ''} onClick={() => setTab(t)}>
                {({
        patients: 'Personal details', appointments: 'Appointments', notes: 'Treatment notes', bills: 'Bills', payments: 'Payments', programs: 'Exercises', messages: 'Messages'
    })[t]}
            </button>)}
        </div>
        {loading ? <p>Loading…</p> : rows.length ? rows.map(r => <section className="card" key={r.id}>
            {modules[tab].fields.map(f => <div className="listrow" key={f.key}>
                <span className="muted">{f.label}</span>
                <span style={{ maxWidth: '65%', whiteSpace: 'pre-wrap' }}>
                    {tab === 'patients' && f.key === 'birth_date'
                        ? formatDateOfBirth(r[f.key])
                        : <Display value={r[f.key]} field={f}/>}
                </span>
            </div>)}
        </section>) : <p className="card empty">No records in this section.</p>}
    </>;
}
