import React, { useEffect, useState } from 'react';
import { useParams, Link } from 'react-router-dom';
import { Heading, useData, Display } from '../components/Common';
import UserAvatar from '../components/UserAvatar';
import { ExerciseField, exerciseDetailFields } from '../components/ExerciseDetails';
import modules from '../services/modules.json';
import { canView } from '../services/permissions';
import { formatConsentDate, formatDateOfBirth } from '../services/dateFormatting';
import { TreatmentHistory } from './TreatmentNotes';
export default function Profile({ user }) {
    const { id } = useParams();
    const types = [
        'patients', 'appointments', 'notes', 'bills', 'payments', 'programs', 'messages'
    ].filter(module => canView(user, module));
    const { data, error, loading, refresh } = useData(types.filter(t => t !== 'notes').map(t => '/records/' + t));
    useEffect(() => {
        window.addEventListener('focus', refresh);
        return () => window.removeEventListener('focus', refresh);
    }, [refresh]);
    const [tab, setTab] = useState('patients');
    const get = t => data['/records/' + t] || [], p = get('patients').find(x => String(x.id) === id), b = get('bills').filter(x => String(x.patient_id) === id);
    const rows = tab === 'patients' ? (p ? [p] : []) : tab === 'payments' ? get(tab).filter(x => b.some(y => y.id === x.bill_id)) : get(tab).filter(x => String(x.patient_id) === id);
    return <>
        <Heading title={p ? <span className="avatar-name"><UserAvatar user={p} accountId={p.profile_user_id}/>{p.name}</span>
            : 'Patient profile'} description={p?.condition_name || ''}>
            <Link className="btn outline" to="/patients">Back to patients</Link>
        </Heading>
        {error && <p className="error">{error}</p>}
        <div className="tabs">
            {types.map(t => <button key={t} className={tab === t ? 'active' : ''} onClick={() => setTab(t)}>
                {({
        patients: 'Personal details', appointments: 'Appointments', notes: 'Treatment History', bills: 'Bills', payments: 'Payments', programs: 'Exercises', messages: 'Messages'
    })[t]}
            </button>)}
        </div>
        {tab === 'notes' ? <TreatmentHistory key={id} patientId={id} user={user}/>
            : loading ? <p>Loading…</p> : rows.length ? rows.map(r => <section className="card" key={r.id}>
            {(tab === 'programs' ? exerciseDetailFields(modules[tab].fields, r) : modules[tab].fields).map(f => <div className="listrow" key={f.key}>
                <span className="muted">{f.label}</span>
                <span style={{ maxWidth: '65%', whiteSpace: 'pre-wrap' }}>
                    {tab === 'patients' && f.key === 'birth_date'
                        ? formatDateOfBirth(r[f.key])
                        : tab === 'patients' && f.key === 'consent_date'
                            ? formatConsentDate(r[f.key])
                        : tab === 'programs' && ['assigned_date', 'video_url'].includes(f.key)
                            ? <ExerciseField module={tab} field={f} record={r}/>
                            : <Display value={r[f.key]} field={f} record={tab === 'programs' ? r : undefined}/>}
                </span>
            </div>)}
        </section>) : <p className="card empty">No records in this section.</p>}
    </>;
}
