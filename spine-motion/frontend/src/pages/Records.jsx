import React, { useEffect, useRef, useState } from 'react';
import Calendar from '../components/Calendar';
import MeetingLink from '../components/MeetingLink';
import TreatmentNoteDialog, { notesPath } from '../components/TreatmentNoteDialog';
import { canView, canWrite } from '../services/permissions';
import { Link } from 'react-router-dom';
import modules from '../services/modules.json';
import { api, today, money } from '../services/api';
import { appointmentPayload } from '../services/appointmentServices';
import { clinicScheduleForDate, isClinicAppointmentTime, isSameAppointmentTime } from '../services/appointmentSchedule';
import { comparePatientNames, filterPatientReferences, matchesPatientName, normalizePatientSearch } from '../services/patientSearch';
import PatientPicker, { patientLoadError } from '../components/PatientPicker';
import UserAvatar from '../components/UserAvatar';
import SearchablePicker from '../components/SearchablePicker';
import RecordPayment from '../components/RecordPayment';
import CreateBill from '../components/CreateBill';
import ServiceForm from '../components/ServiceForm';
import { ExpenseCategoryPicker } from '../components/ExpenseForm';
import IncomeForm from '../components/IncomeForm';
import IncomeDetails from '../components/IncomeDetails';
import PaymentReceipt, { BillReceipts, receiptMoney } from '../components/PaymentReceipt';
import { FinanceDetails } from '../components/FinanceFields';
import { billChargeRows } from '../services/billForm';
import { formatPaymentDate, paymentBillLabel, paymentCents, paymentMethodLabel, paymentPeso } from '../services/paymentForm';
import { expenseCategoryStatus } from '../services/expenseCategoryStatus';
import { ExerciseField, ExerciseVideo, exerciseDetailFields } from '../components/ExerciseDetails';
import StaffAccessNotice from '../components/StaffAccessNotice';
import { OTHERS_OPTION, exerciseDefaults, filterExerciseOptions, isValidExerciseVideoUrl, prescriptionKeys, uniqueExercises } from '../services/exerciseLibrary';
import { exerciseProgramNamesPath, filterExerciseProgramNames } from '../services/exerciseProgramNames';
import { eligibleNoteAppointment } from '../services/treatmentNotes';
import { formatConsentDate, formatDateOfBirth } from '../services/dateFormatting';
import { appointmentDateValue, appointmentTimeValue, formatAppointmentDate, formatAppointmentTime, formatAppointmentInstant } from '../services/appointmentDisplay';
import { useData, Heading, Modal, Display, Status } from '../components/Common';
const savedExerciseOption = '__saved_exercise__';
const statusField = { key: 'status', label: 'Status', type: 'text' };
const titles = {
    patients: 'Register patient', services: 'Add service', appointments: 'Create appointment', bills: 'Create bill', payments: 'Record payment', notes: 'New session note', programs: 'Assign exercise', messages: 'Send message', income: 'Record income', categories: 'Add Category', users: 'Create account'
};
export default function Records({ module, user, refreshAccess }) {
    const m = modules[module], patient = user.role === 'PATIENT', owner = user.role === 'OWNER';
    const writable = canWrite(user, module);
    const canViewReceipts = canView(user, 'payments') && canView(user, 'bills');
    // Load this module and the related records used by dropdown fields.
    const refsNeeded = [...new Set(m.fields.filter(f => f.type === 'ref').map(f => f.ref))];
    const paths = [...new Set([module, ...refsNeeded.filter(t => canView(user, t))])].map(x => '/records/' + x);
    if (module === 'reminders' && owner) paths.push('/reminders/deliveries');
    if (!patient && refsNeeded.includes('patients') && canView(user, 'patients')) {
        paths.push('/records/patients/archived-references');
    }
    const patientAppointments = patient && module === 'appointments';
    const canViewTreatmentNotes = module === 'appointments' && canView(user, 'notes');
    const canWriteTreatmentNotes = canViewTreatmentNotes && canWrite(user, 'notes');
    const noteLinksPath = notesPath + '/appointment-links';
    const { data: noteLinks, error: noteLinksError, refresh: refreshNoteLinks } = useData(canViewTreatmentNotes ? [noteLinksPath] : []);
    const [noteDialog, setNoteDialog] = useState(null);
    const [noteMessage, setNoteMessage] = useState('');
    const { data, error, loading, refresh, syncNow, syncError } = useData(paths, patientAppointments
        ? { key: '/records/appointments', endpoint: '/appointments/sync' }
        : undefined);
    const records = data['/records/' + module] || [];
    const refs = Object.fromEntries(refsNeeded.map(t => [t, data['/records/' + t] || []]));
    if (refs.patients && data['/records/patients/archived-references']?.length) {
        const patients = [...refs.patients, ...data['/records/patients/archived-references']];
        refs.patients = [...new Map(patients.map(row => [row.id, row])).values()];
    }
    const [q, setQ] = useState(''), [status, setStatus] = useState(''), [start, setStart] = useState(''), [end, setEnd] = useState(''), [form, setForm] = useState(null), [detailSelection, setDetail] = useState(null), [err, setErr] = useState(''), [busy, setBusy] = useState(false);
    const { data: programNameData, loading: programNamesLoading, error: programNamesError, refresh: retryProgramNames } =
        useData(module === 'programs' && writable && form ? [exerciseProgramNamesPath] : []);
    const programNames = programNameData[exerciseProgramNamesPath] || [];
    const [paymentOpen, setPaymentOpen] = useState(false);
    const [billOpen, setBillOpen] = useState(false);
    const [paymentNotice, setPaymentNotice] = useState('');
    const [serviceNotice, setServiceNotice] = useState('');
    const [incomeNotice, setIncomeNotice] = useState('');
    const [receiptView, setReceiptView] = useState(null);
    useEffect(() => {
        if (!['bills', 'payments', 'patients', 'users', 'services', 'income', 'categories', 'recurring'].includes(module)) return undefined;
        window.addEventListener('focus', refresh);
        return () => window.removeEventListener('focus', refresh);
    }, [module, refresh]);
    const [exerciseSaveNotice, setExerciseSaveNotice] = useState('');
    const prescriptionEdited = useRef(false);
    const exerciseLibraryAvailable = canView(user, 'exercises');
    const canAddToExerciseLibrary = canWrite(user, 'exercises');
    const [deleteTarget, setDeleteTarget] = useState(null), [deleteStep, setDeleteStep] = useState(0), [deleteBusy, setDeleteBusy] = useState(false), [deleteError, setDeleteError] = useState(''), [deleteSuccess, setDeleteSuccess] = useState('');
    const [cancelTarget, setCancelTarget] = useState(null), [cancelBusy, setCancelBusy] = useState(false), [cancelError, setCancelError] = useState(''), [cancelSuccess, setCancelSuccess] = useState('');
    const [patientAction, setPatientAction] = useState(null);
    const [accountStatus, setAccountStatus] = useState(null);
    const [issuedCredentials, setIssuedCredentials] = useState(null);
    const [copyStatus, setCopyStatus] = useState('');
    const deleteInFlight = useRef(false);
    const saveInFlight = useRef(false);
    const editSnapshot = useRef(null);
    const savedProgramName = module === 'programs' && form?.id ? editSnapshot.current?.name : undefined;
    const detail = module === 'appointments' && detailSelection
        ? records.find(row => row.id === detailSelection.id)
        : detailSelection;
    const appointmentFormOpen = module === 'appointments' && Boolean(form);
    useEffect(() => {
        if (module !== 'appointments' || (patient && !appointmentFormOpen)) return undefined;
        window.addEventListener('focus', refresh);
        return () => window.removeEventListener('focus', refresh);
    }, [module, patient, appointmentFormOpen, refresh]);
    useEffect(() => {
        if (!canViewTreatmentNotes) return undefined;
        window.addEventListener('focus', refreshNoteLinks);
        return () => window.removeEventListener('focus', refreshNoteLinks);
    }, [canViewTreatmentNotes, refreshNoteLinks]);

    function treatmentNoteAction(appointment) {
        if (!canViewTreatmentNotes || !noteLinks[noteLinksPath]) return null;
        const linked = noteLinks[noteLinksPath].find(note => note.appointment_id === appointment.id);
        const activePatient = refs.patients?.some(row => row.id === appointment.patient_id && !row.archived_at);
        if (!linked && (!canWriteTreatmentNotes || !activePatient || !eligibleNoteAppointment(appointment))) return null;
        return <button type="button" className="btn outline" onClick={() => {
            setNoteMessage('');
            setDetail(null);
            setNoteDialog(linked ? { initialMode: 'view', noteId: linked.id } : { initialMode: 'new', preset: appointment });
        }}>{linked ? 'View Treatment Note' : '+ Treatment Note'}</button>;
    }
    const appointmentSchedule = module === 'appointments' && form
        ? clinicScheduleForDate(form.visit_date)
        : null;
    const currentAppointment = module === 'appointments' && form?.id ? editSnapshot.current : null;
    const unchangedAppointmentTime = currentAppointment && form.visit_date === appointmentDateValue(currentAppointment.visit_date)
        && isSameAppointmentTime(form.visit_time, currentAppointment.visit_time);
    const serviceOptions = (refs.services || []).filter(service => service.active !== false);
    const appointmentServiceUnchanged = currentAppointment && String(currentAppointment.service_id) === String(form.service_id);
    const appointmentRate = appointmentServiceUnchanged ? currentAppointment.service_rate
        : serviceOptions.find(service => String(service.id) === String(form?.service_id))?.rate;
    let visible = m.fields.filter(f => ![
        'password', 'instructions', 'subjective', 'objective', 'assessment', 'plan', 'template', 'description', 'reason', 'meeting_link', 'address', 'consent_date', 'custom_exercise_name', 'video_url'
    ].includes(f.key));
    if (module === 'exercises') visible.push({ key: 'video_url', label: 'Video Guide' });
    if (module === 'services' || module === 'categories') visible.push(statusField);
    if (module === 'income') visible = [...m.fields, { key: 'payment_method', label: 'Payment Method' }];
    if (patient && module === 'programs') visible.push({ key: 'video_url', label: 'Exercise video' });
    if (module === 'bills')
        visible = [...visible.filter(f => !['discount', 'discount_type', 'discount_source'].includes(f.key)), { key: 'paid', label: 'Paid', type: 'number' }, { key: 'balance', label: 'Balance', type: 'number' }, statusField];
    if (module === 'messages')
        visible = [{ key: 'sender', label: 'Sender', type: 'text' }, ...visible, { key: 'created_at', label: 'Sent', type: 'text' }];
    if (patient)
        visible = visible.filter(f => f.key !== 'patient_id');
    const dateField = m.fields.find(f => f.type === 'date')?.key;
    const query = module === 'patients' ? normalizePatientSearch(q) : q.toLowerCase();
    function matchesQuery(record) {
        if (!query) return true;
        if (module === 'patients') {
            const { name, ...otherFields } = record;
            return matchesPatientName(name, query) ||
                (!/^\p{L}$/u.test(query) && Object.values(otherFields).some(value => normalizePatientSearch(value).includes(query)));
        }
        if (module === 'income') {
            const ids = [record.id, record.payment_id, record.bill_id].filter(id => id != null);
            return ids.some(id => String(id) === query || '#' + id === query)
                || [record.description, record.source, record.reference_no, record.payment_method, record.service_name]
                    .some(value => String(value ?? '').toLowerCase().includes(query))
                || matchesPatientName(record.patient_name, query);
        }
        return (module === 'payments' && paymentBillLabel(record).toLowerCase().includes(query))
            || JSON.stringify(record).toLowerCase().includes(query) || visible.some(f => f.type === 'ref' &&
            (refs[f.ref] || []).some(item => String(item.id) === String(record[f.key]) &&
                (f.ref === 'patients' ? matchesPatientName(item.name, query) : String(item.name || '').toLowerCase().includes(query))));
    }
    // Apply keyword, status, and date-range filters.
    const rows = records.filter(r => {
        const date = ['appointments', 'bills', 'payments'].includes(module) ? appointmentDateValue(r[dateField]) : String(r[dateField]);
        return matchesQuery(r) && (!status || r.status === status) && (!start || date >= start) && (!end || date <= end);
    });
    if (module === 'patients' && query) rows.sort(comparePatientNames);
    // Control which actions appear in the UI. The API also checks permissions.
    const editable = writable && !patient && !['bills', 'payments', 'messages'].includes(module);
    const confirmDeletion = module === 'patients' || module === 'appointments';
    const deletionLabel = module === 'patients' ? 'patient record' : 'appointment';
    const removingByArchive = module === 'patients' && patientAction === 'archive';
    const deletable = confirmDeletion
        ? !patient && canView(user, module)
        : owner && !['users', 'bills', 'payments', 'messages', 'services'].includes(module);
    function begin(row) {
        setErr('');
        if (module === 'services') setServiceNotice('');
        if (module === 'income') setIncomeNotice('');
        const next = row ? { ...row, password: '' } : Object.fromEntries(m.fields.map(f => [f.key, f.type === 'date' ? today() : f.type === 'checkbox' ? f.key === 'active' : f.type === 'select' ? f.ref.split(',')[0] : '']));
        if (module === 'programs') {
            next.exercise_id = row?.exercise_id ? String(row.exercise_id) : row?.custom_exercise_name ? savedExerciseOption : '';
            next.custom_exercise_name = '';
            next.assigned_date = appointmentDateValue(next.assigned_date);
            prescriptionEdited.current = !!row && prescriptionKeys.some(key => row[key] != null && row[key] !== '');
            setExerciseSaveNotice('');
            refresh();
        }
        if (module === 'exercises') setExerciseSaveNotice('');
        if (module === 'appointments' && canView(user, 'services')) refresh();
        if (module === 'recurring' && canView(user, 'categories')) refresh();
        if (row && module === 'appointments' && next.visit_type !== 'Online') next.meeting_link = '';
        if (row && module === 'appointments') {
            next.service_id = String(row.service_id ?? '');
            next.visit_date = appointmentDateValue(row.visit_date);
            next.visit_time = appointmentTimeValue(row.visit_time);
        }
        editSnapshot.current = row && ['appointments', 'programs', 'recurring'].includes(module) ? row : null;
        setForm(next);
    }
    function chooseExercise(id) {
        if (id === String(form.exercise_id)) return;
        const exercise = (refs.exercises || []).find(option => String(option.id) === id);
        const defaults = exercise ? exerciseDefaults(exercise)
            : id === savedExerciseOption ? Object.fromEntries(prescriptionKeys.map(key => [key, editSnapshot.current?.[key] ?? '']))
            : null;
        if (defaults && prescriptionEdited.current &&
            prescriptionKeys.some(key => String(form[key] ?? '') !== String(defaults[key])) &&
            !window.confirm('Replace the currently entered sets, repetitions, duration, frequency, and video with the selected exercise values?')) return;
        if (defaults) prescriptionEdited.current = id === savedExerciseOption;
        setForm(current => ({
            ...current, ...defaults, exercise_id: id,
            custom_exercise_name: '', custom_exercise_category: '', custom_exercise_instructions: '',
        }));
    }

    function programPayload(values) {
        if (form.use_custom_program_name) {
            if (!form.custom_program_name?.trim()) throw new Error('Specify Program Name is required.');
            values.custom_program_name = form.custom_program_name;
            delete values.name;
        } else if (!(form.id && values.name === savedProgramName) && !programNames.includes(values.name)) {
            throw new Error('Select a saved program name or choose Others to add one.');
        }
        if (!form.exercise_id) throw new Error('Select an exercise or choose Others to add one.');
        if (form.exercise_id === OTHERS_OPTION.id) {
            if (!form.custom_exercise_name.trim()) throw new Error('Specify Exercise Name is required.');
            if (!canAddToExerciseLibrary && !(refs.exercises || []).some(item =>
                normalizePatientSearch(item.name) === normalizePatientSearch(form.custom_exercise_name))) {
                throw new Error('Exercise Library edit access is required to add a new exercise.');
            }
            values.custom_exercise_name = form.custom_exercise_name;
            values.custom_exercise_category = form.custom_exercise_category;
            values.custom_exercise_instructions = form.custom_exercise_instructions;
            delete values.exercise_id;
        } else if (form.exercise_id === savedExerciseOption || (form.id && String(editSnapshot.current?.exercise_id) === form.exercise_id)) {
            delete values.exercise_id;
        }
        return values;
    }

    function openDetail(row) {
        if (module === 'payments' && canViewReceipts) {
            showReceipt(row.id);
            return;
        }
        setDetail(row);
        if (patientAppointments) syncNow();
    }
    function showReceipt(paymentId, autoPrint = false) {
        if (canViewReceipts) setReceiptView({ paymentId, autoPrint });
    }
    let formFields = m.fields.filter(f => !(patient && ['patient_id', 'status', 'meeting_link'].includes(f.key)) && !(module === 'programs' && ['custom_exercise_name'].includes(f.key)));
    // Submit a new or edited record to the backend, then refresh the list.
    async function save(e) {
        e.preventDefault();
        if (['appointments', 'patients', 'programs', 'exercises', 'services', 'income', 'categories', 'recurring'].includes(module) && saveInFlight.current) return;
        saveInFlight.current = true;
        setBusy(true);
        setErr('');
        try {
            let v = Object.fromEntries(formFields.map(f => [f.key, form[f.key]]));
            if (module === 'recurring' && !v.category_id) throw new Error('Select an expense category from the search results.');
            if (module === 'income' && (paymentCents(v.amount) ?? 0n) <= 0n) {
                throw new Error('Enter an amount greater than zero with up to two decimal places.');
            }
            if (formFields.some(f => f.ref === 'patients' && f.required && !v[f.key])) {
                throw new Error('Select a patient from the search results.');
            }
            if (module === 'programs') v = programPayload(v);
            if (['programs', 'exercises'].includes(module) && !isValidExerciseVideoUrl(v.video_url)) {
                throw new Error('Please enter a valid HTTPS exercise video URL.');
            }
            if (module === 'appointments') {
                if (!unchangedAppointmentTime) {
                    const schedule = clinicScheduleForDate(v.visit_date);
                    if (schedule.closed) {
                        throw new Error('Clinic is closed on Sundays.');
                    }
                    if (!isClinicAppointmentTime(v.visit_date, v.visit_time)) {
                        throw new Error('Select an available appointment time during clinic hours.');
                    }
                }
                const current = currentAppointment;
                const currentServiceUnchanged = current && String(v.service_id) === String(current.service_id ?? '');
                if (!currentServiceUnchanged && !canView(user, 'services')) {
                    throw new Error('Your account needs View access to Services and rates before scheduling appointments.');
                }
                if (!currentServiceUnchanged && !Object.prototype.hasOwnProperty.call(data, '/records/services')) {
                    throw new Error('Services and rates data is unavailable. Refresh and try again before scheduling.');
                }
                v = appointmentPayload(v, refs.services || [], current);
            }
            if (module === 'appointments' && patient)
                v.status = 'Pending';
            const path = '/records/' + module + (form.id ? '/' + form.id : '');
            const method = form.id ? 'PUT' : 'POST';
            const result = await api(path, { method, body: JSON.stringify(v) });
            if (module === 'programs') {
                setExerciseSaveNotice(result.exercise_reused
                    ? 'Assignment saved using the existing exercise. Its library suggestions were preserved.'
                    : 'Exercise assignment saved.');
            }
            if (module === 'patients' && !form.id && result.credentials) {
                showCredentials('Patient Registered Successfully', result.credentials);
            }
            if (module === 'services') setServiceNotice(form.id ? 'Service updated.' : 'Service added.');
            if (module === 'income') setIncomeNotice(form.id ? 'Income updated successfully.' : 'Income recorded successfully.');
            setForm(null);
            refresh();
        }
        catch (e) {
            setErr(e.message);
            if (module === 'appointments' && (e.status === 409 || e.status === 400)) refresh();
        }
        finally {
            saveInFlight.current = false;
            setBusy(false);
        }
    }

    async function changeCategoryStatus(row) {
        if (saveInFlight.current) return;
        saveInFlight.current = true;
        setBusy(true);
        setErr('');
        try {
            await api('/records/categories/' + row.id, {
                method: 'PUT',
                body: JSON.stringify({ status: expenseCategoryStatus(row) === 'Active' ? 'Inactive' : 'Active' }),
            });
            refresh();
        } catch (failure) {
            setErr(failure.message);
        } finally {
            saveInFlight.current = false;
            setBusy(false);
        }
    }
    function showCredentials(title, credentials) {
        setCopyStatus('');
        setIssuedCredentials({ title, ...credentials });
    }
    async function managePatientAccount() {
        if (saveInFlight.current) return;
        saveInFlight.current = true;
        setBusy(true);
        setErr('');
        setAccountStatus('loading');
        try {
            const result = await api(`/records/patients/${form.id}/account`);
            setAccountStatus(result.status);
        } catch (error) {
            setAccountStatus('unavailable');
            setErr(error.message);
        } finally {
            saveInFlight.current = false;
            setBusy(false);
        }
    }
    async function issueCredentials() {
        if (saveInFlight.current) return;
        saveInFlight.current = true;
        setBusy(true);
        setErr('');
        const replacement = accountStatus === 'pending';
        const action = replacement ? 'activation-code' : 'account';
        try {
            const result = await api(`/records/patients/${form.id}/${action}`, { method: 'POST' });
            setForm(null);
            setAccountStatus(null);
            showCredentials(replacement ? 'Activation Code Replaced' : 'Patient Account Created', result);
        } catch (error) {
            setErr(error.message);
        } finally {
            saveInFlight.current = false;
            setBusy(false);
        }
    }
    async function copyCredentials() {
        const { username, temporaryPassword, activationCode } = issuedCredentials;
        try {
            await navigator.clipboard.writeText(
                `Username: ${username}\nTemporary password: ${temporaryPassword}\nActivation code: ${activationCode}`
            );
            setCopyStatus('Login information copied.');
        } catch {
            setCopyStatus('Clipboard unavailable. Select and copy the login information above.');
        }
    }
    // Ask for confirmation before requesting record deletion.
    async function del(row) {
        if (confirmDeletion) {
            if (!deletable || deleteInFlight.current) return;
            if (module === 'patients') {
                deleteInFlight.current = true;
                setDeleteBusy(true);
                setErr('');
                setDeleteSuccess('');
                try {
                    const preview = await api(`/records/patients/${row.id}/removal-preview`);
                    if (!['archive', 'delete'].includes(preview?.action)) {
                        throw new Error('The server did not confirm how this patient can be removed. Refresh and try again.');
                    }
                    setPatientAction(preview.action);
                } catch (e) {
                    setErr(e.message);
                    return;
                } finally {
                    deleteInFlight.current = false;
                    setDeleteBusy(false);
                }
            }
            setDeleteTarget(row);
            setDeleteStep(1);
            setDeleteError('');
            setDeleteSuccess('');
            return;
        }
        if (module === 'services' && deleteInFlight.current) return;
        if (!confirm(module === 'services' ? `Deactivate ${row.name}? Existing appointments and bills will keep this service.`
            : `Delete record #${row.id}? This will be recorded in the audit log.`))
            return;
        if (module === 'services') {
            deleteInFlight.current = true;
            setDeleteBusy(true);
            setErr('');
            setServiceNotice('');
        }
        try {
            await api('/records/' + module + '/' + row.id, { method: 'DELETE' });
            if (module === 'services') setServiceNotice('Service deactivated.');
            refresh();
        }
        catch (e) {
            setErr(e.message);
        } finally {
            if (module === 'services') {
                deleteInFlight.current = false;
                setDeleteBusy(false);
            }
        }
    }
    function closeDeletion() {
        if (deleteInFlight.current) return;
        setDeleteTarget(null);
        setDeleteStep(0);
        setDeleteError('');
        setPatientAction(null);
    }
    async function executeDeletion() {
        if (!deletable || !deleteTarget || deleteStep !== 2 || deleteInFlight.current) return;
        deleteInFlight.current = true;
        setDeleteBusy(true);
        setDeleteError('');
        try {
            const path = `/records/${module}/${deleteTarget.id}`;
            const result = await api(module === 'patients' ? `${path}?patientAction=${patientAction}` : path, { method: 'DELETE' });
            setDeleteTarget(null);
            setDeleteStep(0);
            setPatientAction(null);
            const patientSuccess = result?.archived
                ? 'Patient archived. Protected history was retained.'
                : 'Patient record permanently deleted.';
            setDeleteSuccess(module === 'patients' ? patientSuccess : 'Appointment deleted successfully.');
            refresh();
        }
        catch (e) {
            if (module === 'patients' && e.status === 409) {
                setDeleteTarget(null);
                setDeleteStep(0);
                setPatientAction(null);
                setErr(e.message);
                refresh();
            } else {
                setDeleteError(e.message);
            }
        }
        finally {
            deleteInFlight.current = false;
            setDeleteBusy(false);
        }
    }
    async function retryReminder(id) {
        setErr('');
        try {
            await api(`/reminders/deliveries/${id}/retry`, { method: 'POST' });
            refresh();
        } catch (e) {
            setErr(e.message);
        }
    }
    async function cancelPatientAppointment() {
        if (!patient || module !== 'appointments' || !cancelTarget
            || cancelTarget.status !== 'Pending' || cancelBusy) return;
        setCancelBusy(true);
        setCancelError('');
        try {
            await api(`/appointments/${cancelTarget.id}/cancel`, { method: 'POST' });
            setCancelTarget(null);
            setCancelSuccess('Appointment cancelled successfully.');
            refresh();
        } catch (e) {
            setCancelError(e.message);
        } finally {
            setCancelBusy(false);
        }
    }
    const incomeSources = module === 'income'
        ? [...new Set(records.filter(row => !row.payment_id).map(row => row.source).filter(Boolean))].sort() : [];
    return <><Heading title={patient && module === 'appointments' ? 'My appointments' : m.title} description={`${records.length} records · ${patient ? 'Your clinic portal' : 'Clinic workspace'}`}>
        {writable && <button className="btn" onClick={() => {
            if (module === 'payments') { setPaymentNotice(''); setPaymentOpen(true); }
            else if (module === 'bills') { setPaymentNotice(''); setBillOpen(true); }
            else begin();
        }}>＋ {patient && module === 'appointments' ? 'Request appointment' : titles[module] || 'Add record'}</button>}
    </Heading>{paymentNotice && <p className="notice" role="status">{paymentNotice}</p>}{noteMessage && <p className="notice" role="status">{noteMessage}</p>}
    {serviceNotice && <p className="notice" role="status">{serviceNotice}</p>}
    {incomeNotice && <p className="notice" role="status">{incomeNotice}</p>}
    {module === 'programs' && user.role === 'STAFF' && !writable && <StaffAccessNotice moduleName="exercise programs"
        authorization="assignment" refreshAccess={refreshAccess}/>}
    {noteLinksError && <div className="notice" role="alert">Treatment note links are unavailable. <button type="button" className="btn outline" onClick={refreshNoteLinks}>Retry links</button></div>}
    {exerciseSaveNotice && module === 'programs' && <div className="notice" role="status">{exerciseSaveNotice}</div>}
    {deleteSuccess && <div className="notice" role="status">{deleteSuccess}</div>}{cancelSuccess && <div className="notice" role="status">{cancelSuccess}</div>}{module === 'bills' && <div className="notice">Bills are issued for completed visits. Payments update balances automatically. {patient ? '' : 'Select Payment history to record a payment.'}</div>}{module === 'appointments' && <div className="notice">
        {patient ? 'New requests are pending until the clinic approves them.' : 'Use Edit to approve, decline, reschedule or complete appointments. Time conflicts are checked by the server.'}
    </div>}{module === 'appointments' && (!loading || deleteSuccess) && <Calendar
        rows={records}
        patients={refs.patients}
        services={refs.services}
        open={openDetail}
        patient={patient}
    />} {error && <div className="error" role="alert">{module === 'patients' ? <>
        {patientLoadError}{' '}<button type="button" className="btn outline" onClick={refresh}>Retry</button>
    </> : error}</div>}{err && !form && <div className="error">{err}</div>}<section className="card">
        <div className="toolbar">
            <input
                aria-label="Search records"
                placeholder="Search records…"
                value={q}
                onChange={e => setQ(e.target.value)}
            />
            {records.some(r => r.status) && <select
                    aria-label="Filter status"
                    style={{ width: 150 }}
                    value={status}
                    onChange={e => setStatus(e.target.value)}
                >
                <option value="">All statuses</option>
                {[...new Set(records.map(r => r.status))].map(s => <option key={s}>{s}</option>)}
            </select>}
            {dateField && <>
                <input
                    aria-label="Start date"
                    style={{ width: 150 }}
                    type="date"
                    value={start}
                    onChange={e => setStart(e.target.value)}
                />
                <input
                    aria-label="End date"
                    style={{ width: 150 }}
                    type="date"
                    value={end}
                    onChange={e => setEnd(e.target.value)}
                />
            </>}
        </div>
        {loading ? <p className="empty">Loading records…</p> : <div className="tablewrap">
            <table className={module === 'income' ? 'income-table' : undefined}>
                <thead>
                    <tr>
                        <th>ID</th>
                        {visible.map(f => <th key={f.key}>{f.label}</th>)}
                        <th>Actions</th>
                    </tr>
                </thead>
                <tbody>
                    {rows.map(r => <tr key={r.id}>
                        <td>#{r.id}</td>
                        {visible.map(f => <td key={f.key}>
                            {module === 'income' && f.key === 'amount' ? receiptMoney(r.amount)
                                : module === 'income' && f.key === 'payment_method' ? (r.payment_method ? paymentMethodLabel(r.payment_method) : '—')
                                : module === 'categories' && f.key === 'status' ? <Status value={expenseCategoryStatus(r)}/>
                                : module === 'services' && f.key === 'status' ? <Status value={r.active ? 'Active' : 'Inactive'}/>
                                : f.key === 'name' && (module === 'patients' || module === 'users')
                                ? <span className="avatar-name"><UserAvatar user={r}
                                    accountId={module === 'users' ? r.id : r.profile_user_id} size="message"/>{r.name}</span>
                                : module === 'appointments' && f.key === 'visit_date'
                                ? formatAppointmentDate(r[f.key])
                                : module === 'appointments' && f.key === 'visit_time'
                                    ? formatAppointmentTime(r[f.key])
                                    : module === 'patients' && f.key === 'birth_date'
                                        ? formatDateOfBirth(r[f.key])
                                        : module === 'patients' && f.key === 'consent_date'
                                            ? formatConsentDate(r[f.key])
                                        : (module === 'programs' && f.key === 'assigned_date') || f.key === 'video_url'
                                            ? <ExerciseField module={module} field={f} record={r}/>
                                            : <Display field={f} value={r[f.key]} refs={refs} record={r}/>}
                        </td>)}
                        <td>
                            <div className="actions">
                                {module === 'patients' && !patient ? <Link className="btn outline" to={'/patients/' + r.id}>Profile</Link> : <button className="btn outline" onClick={() => openDetail(r)}>View</button>}
                                {module === 'income' && r.payment_id && canViewReceipts && <button type="button" className="btn outline" onClick={() => showReceipt(r.payment_id)}>View Receipt</button>}
                                {editable && (module !== 'income' || !r.payment_id) && <button className="btn outline" onClick={() => begin(r)}>Edit</button>}
                                {patient && module === 'appointments' && r.status === 'Pending' && <button
                                    type="button"
                                    className="btn danger"
                                    onClick={() => {
                                        setCancelError('');
                                        setCancelSuccess('');
                                        setCancelTarget(r);
                                    }}
                                >Cancel Appointment</button>}
                                {deletable && (module !== 'income' || !r.payment_id) && <button type="button" className={confirmDeletion ? 'btn record-delete' : 'btn danger'} disabled={module === 'patients' && deleteBusy} onClick={() => del(r)}>Delete</button>}
                                {module === 'services' && owner && r.active && <button type="button" className="btn danger"
                                    disabled={deleteBusy} onClick={() => del(r)}>Deactivate</button>}
                                {module === 'categories' && writable && <button type="button" className="btn outline"
                                    disabled={busy} onClick={() => changeCategoryStatus(r)}>
                                    {expenseCategoryStatus(r) === 'Active' ? 'Deactivate' : 'Activate'}
                                </button>}
                                {module === 'recurring' && r.next_due <= today() && writable && canWrite(user, 'expenses') &&
                                    <Link to="/expenses" state={{ expenseOccurrence: r }} className="btn outline">Record Due Expense</Link>}
                                {module === 'appointments' && treatmentNoteAction(r)}
                                {module === 'payments' && canViewReceipts && <button type="button" className="btn outline" onClick={() => showReceipt(r.id)}>Receipt details</button>}
                            </div>
                        </td>
                    </tr>)}
                </tbody>
            </table>
            {!rows.length && (module === 'patients'
                ? !error && <p className="empty">{records.length ? 'No matching patients found.' : 'No registered patients available.'}</p>
                : <p className="empty">No matching records. {writable ? 'Use the add button to get started.' : ''}</p>)}
        </div>}
    </section>{deleteTarget && <Modal
        title={deleteStep === 1
            ? `${removingByArchive ? 'Archive' : 'Delete'} ${deletionLabel}?`
            : module === 'patients'
                ? (removingByArchive ? 'Confirm patient archival' : 'Confirm patient deletion')
                : 'Confirm appointment deletion'}
        close={closeDeletion}>
        <div className="stack">
            {deleteStep === 1 ? <>
                <p>{module === 'patients'
                    ? (removingByArchive
                        ? 'This patient has protected history or is already archived. Archiving removes the patient from active records and keeps the database record and its history.'
                        : 'Permanently delete this patient record and any linked patient login?')
                    : `Are you sure you want to delete this ${deletionLabel}?`}</p>
                {module === 'patients' ? <p>
                    <strong>Patient ID:</strong> #{deleteTarget.id}<br/>
                    <strong>Full name:</strong> {deleteTarget.name}
                </p> : <p>
                    <strong>Appointment ID:</strong> #{deleteTarget.id}<br/>
                    <strong>Patient:</strong> {refs.patients?.find(row => String(row.id) === String(deleteTarget.patient_id))?.name || `#${deleteTarget.patient_id}`}<br/>
                    <strong>Service:</strong> {deleteTarget.service_name || refs.services?.find(row => String(row.id) === String(deleteTarget.service_id))?.name || `#${deleteTarget.service_id}`}<br/>
                    <strong>Date:</strong> {formatAppointmentDate(deleteTarget.visit_date)}<br/>
                    <strong>Time:</strong> {formatAppointmentTime(deleteTarget.visit_time)}
                </p>}
            </> : <p>{module === 'patients'
                ? (removingByArchive
                    ? 'Archive this patient and retain their protected history?'
                    : 'Are you absolutely sure you want to permanently delete this patient record?')
                : `Are you absolutely sure you want to delete this ${deletionLabel}?`}</p>}
            {deleteError && <p className="error" role="alert">{deleteError}</p>}
            <div className="formactions">
                <button type="button" className="btn outline" disabled={deleteBusy} onClick={closeDeletion}>Cancel</button>
                {deleteStep === 1 ? <button type="button" className="btn record-delete" onClick={() => setDeleteStep(2)}>Yes, continue</button> : <button
                    type="button"
                    className="btn record-delete"
                    disabled={deleteBusy}
                    onClick={executeDeletion}
                >{removingByArchive
                    ? (deleteBusy ? 'Archiving…' : 'Yes, archive')
                    : (deleteBusy ? 'Deleting…' : 'Yes, delete')}</button>}
            </div>
        </div>
    </Modal>}{cancelTarget && <Modal
        title="Cancel Appointment"
        close={() => {
            if (!cancelBusy) setCancelTarget(null);
        }}>
        <div className="stack">
            <p>Are you sure you want to cancel this appointment? Your appointment request will be withdrawn from the clinic's pending appointment queue.</p>
            {cancelError && <p className="error" role="alert">{cancelError}</p>}
            <div className="formactions">
                <button type="button" className="btn outline" disabled={cancelBusy} onClick={() => setCancelTarget(null)}>Keep Appointment</button>
                <button type="button" className="btn danger" disabled={cancelBusy} onClick={cancelPatientAppointment}>
                    {cancelBusy ? 'Cancelling…' : 'Confirm Cancellation'}
                </button>
            </div>
        </div>
    </Modal>}{form && <Modal title={module === 'income' ? (form.id ? 'Edit Income' : 'Record Income')
        : module === 'services' ? (form.id ? 'Edit Service' : 'Add Service')
        : accountStatus ? 'Patient Login Account' : form.id ? 'Edit record' : patient && module === 'appointments' ? 'Request appointment' : titles[module] || 'New record'} close={() => {
        if (busy && ['patients', 'programs', 'exercises', 'services', 'income'].includes(module)) return;
        if (accountStatus) {
            setAccountStatus(null);
            setErr('');
        } else setForm(null);
    }}>
        {accountStatus ? <>
            {err && <p className="error" role="alert">{err}</p>}
            {accountStatus === 'loading' && <p role="status">Checking account status…</p>}
            {accountStatus === 'unlinked' && <p>Create a login account linked to this patient record.</p>}
            {accountStatus === 'pending' && <p>Replacing the activation code invalidates the previous code.</p>}
            {accountStatus === 'linked' && <p>This patient already has a login account.</p>}
            <div className="formactions">
                <button type="button" className="btn outline" disabled={busy} onClick={() => { setAccountStatus(null); setErr(''); }}>Back</button>
                {['unlinked', 'pending'].includes(accountStatus) && <button type="button" className="btn" disabled={busy} onClick={issueCredentials}>
                    {accountStatus === 'pending' ? 'Replace activation code' : 'Create linked account'}
                </button>}
            </div>
        </> : module === 'services' ? <ServiceForm service={form} busy={busy} error={err} save={save}
            update={(key, value) => setForm(current => ({ ...current, [key]: value }))} cancel={() => setForm(null)}/>
        : module === 'income' ? <IncomeForm form={form} sources={incomeSources} busy={busy} error={err} save={save}
            update={(key, value) => setForm(current => ({ ...current, [key]: value }))} close={() => setForm(null)}/>
        : <form onSubmit={save}>
            {err && <p className="error">{err}</p>}
            {module === 'appointments' && <section className="appointment-hours-panel" aria-label="Clinic Operating Hours">
                <div className="appointment-hours-heading">
                    <svg aria-hidden="true" viewBox="0 0 24 24" focusable="false">
                        <circle cx="12" cy="12" r="9"/>
                        <path d="M12 7v5l3 2"/>
                    </svg>
                    <strong>Clinic Operating Hours</strong>
                </div>
                <div className="appointment-hours-list">
                    <div><span>Monday to Friday</span><strong>6:00 PM – 8:00 PM</strong></div>
                    <div><span>Saturday</span><strong>9:00 AM – 6:00 PM</strong></div>
                    <div className="closed-hours"><span>Sunday</span><strong>Closed</strong></div>
                </div>
            </section>}
            <div className={module === 'appointments' ? 'formgrid appointment-formgrid' : 'formgrid'}>
                {formFields.map(f => {
        if (f.key === 'clinical_notes_access' && form.role !== 'STAFF') return null;
        if (module === 'appointments' && f.key === 'meeting_link' && form.visit_type !== 'Online') return null;
        if (module === 'recurring' && f.key === 'category_id') return <ExpenseCategoryPicker key={f.key}
            categories={refs.categories || []} value={form.category_id} keepCategoryId={editSnapshot.current?.category_id}
            loading={loading && !data['/records/categories']} error={error || (!canView(user, 'categories') ? 'Expense category view access is required.' : '')}
            disabled={busy} onSelect={id => setForm(current => ({ ...current, category_id: id }))}/>;
        let options = f.type === 'ref' ? (refs[f.ref] || []) : [];
        let value = form[f.key] ?? '';
        const change = v => {
            if (module === 'programs' && prescriptionKeys.includes(f.key)) prescriptionEdited.current = true;
            setForm(old => ({ ...old, [f.key]: v }));
        };
        if (module === 'programs' && f.key === 'name') {
            const choices = programNames.map(name => ({ id: 'name:' + name, name }));
            if (savedProgramName && !programNames.some(name => normalizePatientSearch(name) === normalizePatientSearch(savedProgramName))) {
                choices.push({ id: 'name:' + savedProgramName, name: savedProgramName, detail: 'Current saved name' });
            }
            const custom = form.use_custom_program_name;
            return <div key={f.key}>
                <SearchablePicker label="Program Name" placeholder="Search or select a program name..."
                    required value={custom ? OTHERS_OPTION.id : 'name:' + value} selectedLabel={custom ? OTHERS_OPTION.name : value}
                    items={choices} trailingOption={OTHERS_OPTION} search={filterExerciseProgramNames}
                    onSelect={id => setForm(current => ({
                        ...current,
                        name: id === OTHERS_OPTION.id ? '' : id.slice(5),
                        use_custom_program_name: id === OTHERS_OPTION.id,
                    }))} disabled={busy}
                    loading={programNamesLoading && !programNameData[exerciseProgramNamesPath]}
                    error={programNamesError ? 'Unable to load program names. Please try again.' : undefined}
                    empty="No program names available. Select Others to add a new program name."
                    noMatches="No matching program names found. Select Others to add a new program name."/>
                {programNamesError && !programNamesLoading && <button type="button" className="btn outline" onClick={retryProgramNames}>Retry program names</button>}
                {custom && <div className="field">
                    <label htmlFor="custom-program-name">Specify Program Name *</label>
                    <input id="custom-program-name" required maxLength={255} placeholder="Enter a new program name..."
                        value={form.custom_program_name ?? ''}
                        onChange={event => setForm(current => ({ ...current, custom_program_name: event.target.value }))}/>
                </div>}
            </div>;
        }
        if (module === 'programs' && f.key === 'exercise_id') {
            const choices = uniqueExercises(options);
            const saved = editSnapshot.current;
            const selected = options.find(item => String(item.id) === value);
            const historic = saved?.custom_exercise_name && !saved.exercise_id;
            if (historic) choices.push({ id: savedExerciseOption, name: saved.custom_exercise_name, detail: 'Current saved exercise' });
            const custom = value === OTHERS_OPTION.id;
            const matchingName = choices.some(item => item.id !== savedExerciseOption &&
                normalizePatientSearch(item.name) === normalizePatientSearch(form.custom_exercise_name));
            const setCustomField = event => {
                const { name, value } = event.target;
                setForm(current => ({ ...current, [name]: value }));
            };
            return <div key={f.key}>
                <SearchablePicker label="Exercise" placeholder="Search or select an exercise..." required
                    value={value}
                    selectedLabel={custom ? OTHERS_OPTION.name : selected?.name || (form.id && value && String(saved?.exercise_id ?? savedExerciseOption) === value && (saved?.exercise_name || saved?.custom_exercise_name)) || ''}
                    items={choices} trailingOption={OTHERS_OPTION} search={filterExerciseOptions} onSelect={chooseExercise}
                    disabled={busy} readOnly={!exerciseLibraryAvailable}
                    helper={exerciseLibraryAvailable ? undefined : 'Exercise Library view access is required to select an exercise.'}
                    loading={exerciseLibraryAvailable && loading}
                    error={exerciseLibraryAvailable && error ? 'Unable to load exercises. Please try again.' : undefined}
                    empty="No exercises available. Select Others to add a new exercise."
                    noMatches="No matching exercises found. Select Others to add a new exercise."/>
                {custom && <div className="field">
                    <label htmlFor="custom-exercise-name">Specify Exercise Name *</label>
                    <input id="custom-exercise-name" name="custom_exercise_name" required maxLength={255}
                        placeholder="Enter a new exercise name..."
                        value={form.custom_exercise_name} onChange={setCustomField}/>
                    {matchingName ? <small className="muted">The existing exercise will be used and its library suggestions will stay the same.</small>
                        : !canAddToExerciseLibrary ? <small className="muted">Exercise Library edit access is required to add a new exercise.</small> : <>
                            <small className="muted">This exercise and its reusable details will be added to the Exercise Library after saving.</small>
                            <label htmlFor="custom-exercise-category">Category *</label>
                            <input id="custom-exercise-category" name="custom_exercise_category" required maxLength={255}
                                value={form.custom_exercise_category} onChange={setCustomField}/>
                            <label htmlFor="custom-exercise-instructions">Reusable exercise instructions</label>
                            <textarea id="custom-exercise-instructions" name="custom_exercise_instructions" required
                                value={form.custom_exercise_instructions} onChange={setCustomField}/>
                        </>}
                </div>}
            </div>;
        }
        if (['exercises', 'programs'].includes(module) && f.key === 'video_url') {
            return <div className="field" key={f.key}>
                <label htmlFor={f.key}>{f.label}</label>
                <input type="url" id={f.key} value={value} onChange={event => change(event.target.value)}
                    placeholder="Paste a YouTube exercise guide URL..."/>
                <small className="muted">Add a video demonstrating how to perform this exercise.</small>
                {value.trim() && <ExerciseVideo url={value} label="Preview Video" empty={null}/>}
            </div>;
        }
        if (f.ref === 'patients') {
            const originalPatientId = records.find(row => row.id === form.id)?.[f.key];
            const patients = options.filter(row => !row.archived_at || String(row.id) === String(originalPatientId));
            const patientLocked = module === 'appointments' && form.id &&
                noteLinks[noteLinksPath]?.some(note => String(note.appointment_id) === String(form.id));
            return <PatientPicker key={f.key} label={f.label} value={value} patients={patients}
                loading={loading && !data['/records/patients']}
                error={error || (!loading && !canView(user, 'patients'))}
                disabled={busy} readOnly={patientLocked} required={f.required} allowNone={!f.required} onSelect={change}/>;
        }
        return <div key={f.key} className={'field ' + (f.type === 'textarea' ? 'wide' : '')}>
                        <label htmlFor={f.key}>{f.label}{f.required ? ' *' : ''}</label>
                        {module === 'appointments' && f.key === 'service_id' ? <><select id={f.key} required={f.required} value={value} onChange={e => change(e.target.value)} disabled={busy || loading}>
                            <option value="">Select a service</option>
                            {serviceOptions.map(service => <option key={service.id} value={String(service.id)}>
                                {String(service.id) === String(currentAppointment?.service_id) ? currentAppointment.service_name : service.name}
                            </option>)}
                            {value && !serviceOptions.some(service => String(service.id) === value) &&
                                String(currentAppointment?.service_id) === value && <option value={value}>{currentAppointment.service_name || '#' + value}</option>}
                        </select>
                        {appointmentRate != null && <output className="appointment-service-rate" aria-live="polite" htmlFor={f.key}>
                            Service rate <strong>{money(appointmentRate)}</strong>
                        </output>}</> : module === 'appointments' && f.key === 'visit_type' ? <select
                            id={f.key}
                            required={f.required}
                            value={value}
                            onChange={e => setForm(current => ({
                                ...current,
                                visit_type: e.target.value,
                                meeting_link: '',
                            }))}
                        >{f.ref.split(',').map(s => <option key={s}>{s}</option>)}</select> : module === 'appointments' && f.key === 'meeting_link' ? <input
                            id={f.key}
                            type="url"
                            required={f.required}
                            value={value}
                            onChange={e => change(e.target.value)}
                        /> : module === 'appointments' && f.key === 'visit_time' ? <>
                            <select
                                id={f.key}
                                required={f.required}
                                disabled={!form.visit_date || (appointmentSchedule.closed && !unchangedAppointmentTime)}
                                value={value}
                                onChange={e => change(e.target.value)}
                            >
                                <option value="">Select appointment time.</option>
                                {unchangedAppointmentTime && !isClinicAppointmentTime(form.visit_date, value)
                                    && <option value={value}>{formatAppointmentTime(value)} (Current appointment)</option>}
                                {appointmentSchedule.times.map(time => <option key={time.value} value={time.value}>{time.label}</option>)}
                            </select>
                            <small className="appointment-time-feedback" role="status">
                                {unchangedAppointmentTime && !isClinicAppointmentTime(form.visit_date, value)
                                    ? 'The current appointment is outside clinic hours. You can keep it when editing other details.'
                                    : appointmentSchedule.closed
                                    ? 'The clinic is closed on Sundays. Please select another appointment date.'
                                    : ''}
                            </small>
                        </> : f.type === 'ref' ? <select id={f.key} required={f.required} value={value} onChange={e => change(e.target.value)}>
                            <option value="">Select…</option>
                            {options.map(o => <option key={o.id} value={o.id}>
                                {o.name || (f.key === 'appointment_id' && o.service_name
                                    ? `${formatAppointmentDate(o.visit_date)} · ${o.service_name} #${o.id}`
                                    : `${o.visit_date ? formatAppointmentDate(o.visit_date) : o.bill_date ? formatPaymentDate(o.bill_date) : ''} #${o.id}${o.balance != null ? ' · ' + money(o.balance) + ' balance' : ''}`)}
                            </option>)}
                        </select> : f.type === 'select' ? <select
                            id={f.key}
                            value={value}
                            disabled={module === 'appointments' && f.key === 'status' && value === 'Cancelled'}
                            onChange={e => change(e.target.value)}
                        >{f.ref.split(',').map(s => <option key={s}>{s}</option>)}</select> : f.type === 'textarea' ? <textarea id={f.key} required={f.required} value={value} onChange={e => change(e.target.value)}/> : f.type === 'checkbox' ? <input
                            id={f.key}
                            type="checkbox"
                            checked={!!value}
                            required={f.required}
                            onChange={e => change(e.target.checked)}
                        /> : <input
                            id={f.key}
                            type={f.type}
                            required={f.required || f.key === 'password' && !form.id}
                            placeholder={f.key === 'suggested_duration' ? 'e.g. 10 seconds per side'
                                : f.key === 'suggested_frequency' ? 'e.g. Once daily' : undefined}
                            maxLength={module === 'programs' && f.key === 'repetitions' ? 100 : undefined}
                            min={f.type === 'number' ? 0 : undefined}
                            step={f.type === 'number' ? '0.01' : undefined}
                            value={f.type === 'time' ? String(value).slice(0, 5) : value}
                            onChange={e => {
                                const nextValue = e.target.value;
                                if (module === 'appointments' && f.key === 'visit_date') {
                                    setForm(current => ({
                                        ...current,
                                        visit_date: nextValue,
                                        visit_time: isClinicAppointmentTime(nextValue, current.visit_time)
                                            ? current.visit_time
                                            : '',
                                    }));
                                } else {
                                    change(nextValue);
                                }
                            }}
                        />}
                    </div>;
    })}
                {module === 'patients' && !form.id && <>
                    <label className="field wide">
                        Username
                        <input readOnly value={form.name.trim().replace(/\s+/g, ' ')} />
                    </label>
                    <div className="field wide">
                        <label htmlFor="patient-initial-password">Temporary password</label>
                        <input id="patient-initial-password" readOnly value="123456" aria-describedby="patient-temporary-password" />
                        <small className="muted" id="patient-temporary-password">The patient must create a new password upon their first login.</small>
                    </div>
                </>}
            </div>
            <div className="formactions">
                {module === 'patients' && form.id && writable && <button type="button" className="btn outline" onClick={managePatientAccount} disabled={busy}>Manage patient account</button>}
                <button type="button" className="btn outline" disabled={['patients', 'programs', 'exercises'].includes(module) && busy} onClick={() => setForm(null)}>Cancel</button>
                <button className="btn" disabled={busy}>{busy ? 'Saving…' : 'Save record'}</button>
            </div>
        </form>}
    </Modal>}{issuedCredentials && <Modal title={issuedCredentials.title} close={() => setIssuedCredentials(null)}>
        {issuedCredentials.title === 'Patient Registered Successfully' && <p>The patient record and linked login account have been created.</p>}
        <h3>Patient Login Credentials</h3>
        <p><strong>Username</strong> {issuedCredentials.username}<br />
            <strong>Temporary password</strong> {issuedCredentials.temporaryPassword}<br />
            <strong>Activation code</strong> <code style={{ overflowWrap: 'anywhere' }}>{issuedCredentials.activationCode}</code><br />
            <strong>Account role</strong> Patient</p>
        <p className="muted">Share this information privately. The code expires in 24 hours. The patient must verify it and create a personal password on first login.</p>
        {copyStatus && <p role="status">{copyStatus}</p>}
        <div className="formactions">
            <button type="button" className="btn outline" onClick={copyCredentials}>Copy login information</button>
            <button type="button" className="btn" onClick={() => setIssuedCredentials(null)}>Done</button>
        </div>
    </Modal>}{billOpen && <CreateBill close={() => setBillOpen(false)} onSaved={() => {
        setBillOpen(false);
        setPaymentNotice('Bill created successfully.');
        refresh();
    }}/>}{paymentOpen && <RecordPayment close={() => setPaymentOpen(false)} onSaved={() => {
        setPaymentOpen(false);
        setPaymentNotice('Payment recorded successfully.');
        refresh();
    }}/>}{receiptView && canViewReceipts && <PaymentReceipt key={receiptView.paymentId} {...receiptView}
        close={() => setReceiptView(null)}/>
    }{detail && !receiptView && module === 'income' && <IncomeDetails key={detail.id} incomeId={detail.id} paymentId={detail.payment_id}
        canViewReceipts={canViewReceipts} showReceipt={showReceipt} close={() => setDetail(null)}/>
    }{detail && !receiptView && module !== 'income' && <Modal title={`${m.title} · #${detail.id}`} close={() => setDetail(null)}>
        {patientAppointments && syncError && <p className="error" role="alert">{syncError}</p>}
        {module === 'bills' && <FinanceDetails values={[
            ['Bill ID', '#' + detail.id],
            ['Patient Name', detail.patient_name || String.fromCharCode(8212)],
            ['Completed Appointment', '#' + detail.appointment_id],
            ['Appointment Date', formatPaymentDate(detail.visit_date)],
            ['Original Service Rate', paymentPeso(paymentCents(detail.service_rate ?? detail.service_subtotal))],
            ...billChargeRows(detail),
            ['Total Paid', paymentPeso(paymentCents(detail.paid))],
            ['Outstanding Balance', paymentPeso(paymentCents(detail.balance))],
            ['Bill Date', formatPaymentDate(detail.bill_date)],
            ['Due Date', formatPaymentDate(detail.due_date)],
            ['Payment Status', <Status value={detail.status}/>],
        ]}/>}
        {module === 'bills' && canViewReceipts && <BillReceipts key={detail.id} billId={detail.id} showReceipt={showReceipt}/>}
        {module !== 'bills' && (module === 'programs' ? exerciseDetailFields(m.fields, detail) : m.fields)
            .filter(f => f.key !== 'password' && !((patientAppointments || (patient && module === 'programs')) && f.key === 'patient_id')
                && !(patientAppointments && f.key === 'meeting_link')).map(f => <div className="listrow" key={f.key}>
            <span className="muted">{f.label}</span>
            <span style={{ maxWidth: '65%', whiteSpace: 'pre-wrap', overflowWrap: 'anywhere' }}>
                {module === 'appointments' && f.key === 'visit_date'
                    ? formatAppointmentDate(detail.visit_date)
                    : module === 'appointments' && f.key === 'visit_time'
                        ? formatAppointmentTime(detail.visit_time)
                        : module === 'patients' && f.key === 'birth_date'
                            ? formatDateOfBirth(detail.birth_date)
                            : module === 'patients' && f.key === 'consent_date'
                                ? formatConsentDate(detail.consent_date)
                                : (module === 'programs' && f.key === 'assigned_date') || f.key === 'video_url'
                                    ? <ExerciseField module={module} field={f} record={detail}/>
                                    : <Display field={f} value={detail[f.key]} refs={refs} record={detail}/>}
            </span>
        </div>)}
        {patientAppointments && <MeetingLink appointment={detail}/>}
        {module === 'appointments' && detail.service_rate != null && <div className="listrow">
            <span className="muted">Service rate</span><strong>{money(detail.service_rate)}</strong>
        </div>}
        {module === 'appointments' && treatmentNoteAction(detail)}
    </Modal>}{noteDialog && <TreatmentNoteDialog {...noteDialog} user={user} canEdit={canWriteTreatmentNotes} close={() => setNoteDialog(null)}
        onSaved={message => { setNoteDialog(null); setNoteMessage(message); refreshNoteLinks(); }}/>}
    {module === 'reminders' && owner && <section className="card">
        <div className="pagehead">
            <h2>Email reminder delivery</h2>
            <button type="button" className="btn outline" onClick={refresh} disabled={loading}>Refresh deliveries</button>
        </div>
        {(data['/reminders/deliveries'] || []).map(delivery => <div className="listrow" key={delivery.id}>
            <div><b>Appointment #{delivery.appointment_id}</b>
                <p className="muted">{delivery.detail || formatAppointmentInstant(delivery.attempted_at || delivery.scheduled_for)}</p></div>
            <Status value={delivery.status}/>
            {delivery.status === 'Failed' && <button className="btn outline"
                onClick={() => retryReminder(delivery.id)}>Retry</button>}
        </div>)}
        {!loading && !error && !data['/reminders/deliveries']?.length && <p className="empty">No email deliveries yet.</p>}
    </section>}</>;
}
