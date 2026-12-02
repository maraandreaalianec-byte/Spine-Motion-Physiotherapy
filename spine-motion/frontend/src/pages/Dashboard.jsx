import React, { useEffect, useState } from 'react';
import { Link } from 'react-router-dom';
import { useData, Heading, Modal, Stat, Status } from '../components/Common';
import MeetingLink from '../components/MeetingLink';
import PatientReminderBell from '../components/PatientReminderBell';
import { PatientTreatmentSummaries } from './TreatmentNotes';
import { api, today } from '../services/api';
import { sumCents } from '../services/financialReport';
import { paymentPeso } from '../services/paymentForm';
import { unpaidOccurrenceDates } from '../services/recurringSchedule';
import { appointmentDateValue, formatAppointmentDate, formatAppointmentTime } from '../services/appointmentDisplay';
import { formatDateOnly, formatLocalDateTime } from '../services/dateTimeFormatting';
import { canView, canWrite, canViewReports } from '../services/permissions';

// Owner and Staff share this layout. Only authorized cards and actions are displayed.
export default function Dashboard({ user }) {
    const patient = user.role === 'PATIENT';
    const allowed = module => canView(user, module);
    const paths = [
        'patients', 'appointments', 'bills', 'programs',
        ...(patient ? ['messages', 'payments'] : ['income', 'expenses', 'recurring']),
    ].filter(allowed).map(module => '/records/' + module);
    const { data, error, loading, refresh, syncNow, syncError } = useData(paths, patient && allowed('appointments')
        ? { key: '/records/appointments', endpoint: '/appointments/sync' }
        : undefined);
    useEffect(() => {
        if (patient) return undefined;
        window.addEventListener('focus', refresh);
        return () => window.removeEventListener('focus', refresh);
    }, [patient, refresh]);
    const get = module => data['/records/' + module] || [];
    const [period, setPeriod] = useState('month');
    const [appointmentId, setAppointmentId] = useState(null);
    const [reminderAppointment, setReminderAppointment] = useState(null);
    const date = today();
    const appointments = get('appointments');
    const detail = patient && (reminderAppointment || appointments.find(row => row.id === appointmentId));
    const bills = get('bills');
    const patients = get('patients');
    const inRange = row => period === 'today'
        ? String(row.transaction_date) === date
        : String(row.transaction_date).startsWith(date.slice(0, 7));
    const income = sumCents(get('income').filter(inRange));
    const expenses = sumCents(get('expenses').filter(inRange));
    const unpaid = bills.filter(row => Number(row.balance) > 0);
    const visits = appointments.filter(row => appointmentDateValue(row.visit_date) === date);
    const unbilled = appointments.filter(row => row.status === 'Completed'
        && !bills.some(bill => bill.appointment_id === row.id));
    const next = appointments.filter(row => appointmentDateValue(row.visit_date) >= date && row.status === 'Scheduled')
        .sort((a, b) => (a.visit_date + a.visit_time).localeCompare(b.visit_date + b.visit_time));
    const financial = !patient && (allowed('income') || allowed('expenses'));
    const bothFinancial = !patient && allowed('income') && allowed('expenses');
    const recurringDue = get('recurring').flatMap(schedule => {
        const dueDates = unpaidOccurrenceDates(schedule, get('expenses'), date);
        return dueDates.length ? [{ ...schedule, next_due: dueDates[0] }] : [];
    });

    return <>
        <Heading title={patient ? `Welcome, ${user.name}` : 'Clinic Dashboard'}
            description={formatDateOnly(date) + ' · ' + (patient ? 'Your care at a glance' : 'Manage your clinic with clarity.')}>
            {allowed('appointments') && (patient ? <div className="patient-dashboard-actions">
                <PatientReminderBell viewAppointment={async id => setReminderAppointment(await api('/appointments/' + id))}/>
                <Link className="btn" to="/appointments">Book a visit</Link>
            </div> : <Link className="btn" to="/appointments">
                {canWrite(user, 'appointments') ? 'Manage appointments' : 'View appointments'}
            </Link>)}
        </Heading>
        {error && <section className="card" role="alert">
            <p className="error">{error}</p>
            <button className="btn outline" onClick={refresh}>Retry dashboard</button>
        </section>}
        {loading ? <p>Loading dashboard…</p> : error ? null : <>
            {!paths.length && <section className="card empty">No clinic modules are assigned to your role. Contact the owner.</section>}
            <div className="stats">
                {patient ? <>
                    <Stat label="Upcoming visits" value={next.length}/>
                    <Stat label="Assigned exercises" value={get('programs').filter(x => x.status === 'Active').length}/>
                </> : <>
                    {allowed('patients') && <Stat label="Registered patients" value={patients.length}/>}
                    {allowed('appointments') && <>
                        <Stat label="Today's appointments" value={visits.length}/>
                        <Stat label="Pending requests" value={appointments.filter(x => x.status === 'Pending').length}/>
                        <Stat label="Completed today" value={visits.filter(x => x.status === 'Completed').length}/>
                    </>}
                </>}
                {allowed('bills') && <Stat label="Outstanding balance" value={paymentPeso(sumCents(unpaid, 'balance'))} note={`${unpaid.length} bills`}/>}
                </div>
            {financial && <>
                <div className="pagehead">
                    <h2>Financial overview</h2>
                    <select aria-label="Period" style={{ width: 160 }} value={period} onChange={e => setPeriod(e.target.value)}>
                        <option value="month">This month</option>
                        <option value="today">Today</option>
                    </select>
                </div>
                <div className="stats">
                    {allowed('income') && <Stat label="Total income" value={paymentPeso(income)}/>}
                    {allowed('expenses') && <Stat label="Total expenses" value={paymentPeso(expenses)}/>}
                    {bothFinancial && <Stat label="Net income" value={paymentPeso(income - expenses)}/>}
                </div>
            </>}
            <div className="grid2">
                {allowed('appointments') && <section className="card">
                    <h2>{patient ? 'Upcoming visits' : "Today's schedule"}</h2>
                    {(patient ? next : visits).map(row => <div className="listrow" key={row.id}>
                        <div><b>{patient ? formatAppointmentDate(row.visit_date) : patients.find(p => p.id === row.patient_id)?.name || '#' + row.patient_id}</b>
                            <p className="muted">{formatAppointmentTime(row.visit_time)}</p></div>
                        <Status value={row.status}/>
                    </div>)}
                    {!(patient ? next : visits).length && <p className="empty">No appointments to show.</p>}
                </section>}
                {patient ? <section className="card">
                    <h2>My care</h2>
                    <div className="quick-care-grid">
                        <Link className="btn outline" to="/patients">My profile</Link>
                        <Link className="btn outline" to="/appointments">Appointments</Link>
                        <Link className="btn outline" to="/programs">{get('programs').length ? 'My exercises' : 'No exercises yet'}</Link>
                        <Link className="btn outline" to="/messages">{get('messages').length ? 'Messages' : 'Contact clinic'}</Link>
                        <Link className="btn outline" to="/bills">{unpaid.length ? 'View bills' : 'Bills (All paid)'}</Link>
                        <Link className="btn outline" to="/payments">Payment history</Link>
                </div>
                </section> : (['bills', 'expenses', 'recurring'].some(allowed)) && <section className="card">
                    <h2>Needs attention</h2>
                    <div className="stack">
                        {allowed('bills') && allowed('appointments') && <div className="listrow">
                            <span>Completed visits without bills</span><Link to="/bills" className="btn outline">{unbilled.length} · Review</Link>
                        </div>}
                        {allowed('bills') && <div className="listrow">
                            <span>Overdue bills</span><Link to="/bills" className="btn outline">{bills.filter(x => x.status === 'Overdue').length} · Review</Link>
                        </div>}
                        {allowed('expenses') && <div className="listrow">
                            <span>Today's expenses</span><Link to="/expenses" className="btn outline">
                                {canWrite(user, 'expenses') && !get('expenses').some(x => x.transaction_date === date) ? 'Record expense' : 'Review'}
                            </Link>
                        </div>}
                        {allowed('recurring') && recurringDue.map(row => <div className="listrow" key={row.id}>
                            <span>{row.description} due {formatDateOnly(row.next_due)}</span>{canWrite(user, 'recurring') && canWrite(user, 'expenses')
                                ? <Link to="/expenses" state={{ expenseOccurrence: row }} className="btn outline">Record Due Expense</Link>
                                : <Link to="/recurring" className="btn outline">Review</Link>}
                        </div>)}
                    </div>
                </section>}
            </div>
            {patient && <section className="card">
                <h2>Appointment requests and history</h2>
                {appointments.length ? appointments.slice(0, 8).map(visit => <div className="listrow" key={visit.id}>
                    <span>{formatLocalDateTime(visit.visit_date, visit.visit_time)}</span>
                    <div className="actions">
                        <Status value={visit.status}/>
                        <button type="button" className="btn outline" onClick={() => {
                            setAppointmentId(visit.id);
                            syncNow();
                        }}>View</button>
                    </div>
                </div>) : <p className="empty">No appointments scheduled yet.</p>}
            </section>}
            {patient && <PatientTreatmentSummaries/>}
            {bothFinancial && <section className="card">
                <h2>Income vs expenses</h2>
                <div className="bars">
                    {[['Income', income], ['Expenses', expenses]].map(([label, value]) => <div className="barline" key={label}>
                        <div className="pagehead"><span>{label}</span><b>{paymentPeso(value)}</b></div>
                        <div className={'bar ' + (label === 'Income' ? 'primary' : '')}>
                            <span style={{ width: 100 * Number(value) / Math.max(Number(income), Number(expenses), 1) + '%' }}/>
                        </div>
                    </div>)}
                </div>
                {canViewReports(user) && <Link className="btn outline" style={{ marginTop: 18 }} to="/reports">Financial reports</Link>}
            </section>}
        </>}
        {detail && <Modal title={`Appointment details · #${detail.id}`} close={() => {
            setAppointmentId(null);
            setReminderAppointment(null);
        }}>
            {syncError && <p className="error" role="alert">{syncError}</p>}
            <div className="listrow"><span className="muted">Service</span><span>{detail.service_name || 'Visit'}</span></div>
            <div className="listrow"><span className="muted">Appointment date</span><span>{formatAppointmentDate(detail.visit_date)}</span></div>
            <div className="listrow"><span className="muted">Appointment time</span><span>{formatAppointmentTime(detail.visit_time)}</span></div>
            <div className="listrow"><span className="muted">Visit type</span><span>{detail.visit_type}</span></div>
            <div className="listrow"><span className="muted">Status</span><Status value={detail.status}/></div>
            {detail.reason && <div className="listrow"><span className="muted">Reason</span><span>{detail.reason}</span></div>}
            <MeetingLink appointment={detail}/>
        </Modal>}
    </>;
}
