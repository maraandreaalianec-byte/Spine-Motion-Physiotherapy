import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { runInNewContext } from 'node:vm';

const recordsSource = await readFile(new URL('../frontend/src/pages/Records.jsx', import.meta.url), 'utf8');
assert.match(recordsSource, /confirmDeletion = module === 'patients' \|\| module === 'appointments'/);
assert.match(recordsSource, /deletable = confirmDeletion\s*\? !patient && canView\(user, module\)/);
assert.match(recordsSource, /module === 'patients' && !patient \? <Link className="btn outline".*?Profile/s);
assert.match(recordsSource, />Edit<\/button>}\s*{patient && module === 'appointments'[\s\S]*?Cancel Appointment<\/button>}\s*{deletable && \(module !== 'income' \|\| !r\.payment_id\) && <button[^\n]*>Delete<\/button>}/);
const confirmation = recordsSource.slice(recordsSource.indexOf('{deleteTarget && <Modal'), recordsSource.indexOf('{form && <Modal'));
for (const label of ['Confirm patient deletion', 'Confirm patient archival', 'Confirm appointment deletion', 'Patient ID:', 'Full name:',
    'Appointment ID:', 'Patient:', 'Service:', 'Date:', 'Time:', 'Yes, continue', 'Yes, archive', 'Yes, delete']) {
    assert.ok(confirmation.includes(label), `confirmation contains ${label}`);
}
assert.doesNotMatch(confirmation, /<(input|textarea)\b|Type DELETE/);
assert.match(confirmation, /onClick={closeDeletion}>Cancel<\/button>/);
assert.match(confirmation, /disabled={deleteBusy}/);
assert.match(recordsSource, /function closeDeletion\(\)[\s\S]*?setDeleteTarget\(null\)/);
assert.match(recordsSource, /deleteStep !== 2 \|\| deleteInFlight\.current\) return;\s*deleteInFlight\.current = true/);
assert.match(recordsSource, /await api\(module === 'patients' \? `\$\{path\}\?patientAction=\$\{patientAction\}` : path, \{ method: 'DELETE' \}\)/);
assert.match(recordsSource, /result\?\.archived\s*\? 'Patient archived\. Protected history was retained\.'\s*:\s*'Patient record permanently deleted\.'/);
assert.match(recordsSource, /setDeleteSuccess\(module === 'patients' \? patientSuccess : 'Appointment deleted successfully\.'\);\s*refresh\(\)/);
assert.match(recordsSource, /patients = options\.filter\(row => !row\.archived_at/);
assert.match(recordsSource, /options\.filter\(row => !row\.archived_at \|\| String\(row\.id\) === String\(originalPatientId\)\)/);

const requests = [];
let completeDelete;
let refreshCount = 0;
const ui = {
    confirmDeletion: true,
    deletable: true,
    deleteInFlight: { current: false },
    deleteStep: 0,
    module: 'patients',
    setDeleteTarget: value => { ui.deleteTarget = value; },
    setDeleteStep: value => { ui.deleteStep = value; },
    setDeleteError: value => { ui.deleteError = value; },
    setDeleteSuccess: value => { ui.deleteSuccess = value; },
    setDeleteBusy: value => { ui.deleteBusy = value; },
    setErr: value => { ui.err = value; },
    setPatientAction: value => { ui.patientAction = value; },
    api: (path, { method = 'GET' } = {}) => {
        requests.push([path, method]);
        if (method === 'GET') return { action: 'archive' };
        return new Promise(resolve => { completeDelete = resolve; });
    },
    refresh: () => { refreshCount += 1; },
};
const handlers = recordsSource.slice(recordsSource.indexOf('async function del('), recordsSource.indexOf('async function cancelPatientAppointment('));
const { del, closeDeletion, executeDeletion } = runInNewContext(handlers + '\n({ del, closeDeletion, executeDeletion })', ui);
const row = { id: 42 };
await del(row);
assert.equal(ui.deleteStep, 1);
closeDeletion();
await executeDeletion();
assert.equal(ui.deleteTarget, null);
await del(row);
ui.setDeleteStep(2);
closeDeletion();
await executeDeletion();
assert.equal(ui.deleteTarget, null);
assert.deepEqual(requests, [
    ['/records/patients/42/removal-preview', 'GET'],
    ['/records/patients/42/removal-preview', 'GET'],
], 'Cancelling either stage performs only the read-only previews');
assert.equal(refreshCount, 0);

await del(row);
ui.setDeleteStep(2);
const deletion = executeDeletion();
assert.equal(ui.deleteBusy, true);
await executeDeletion();
assert.deepEqual(requests.filter(([, method]) => method === 'DELETE'), [['/records/patients/42?patientAction=archive', 'DELETE']]);
completeDelete({ ok: true, archived: true });
await deletion;
assert.equal(ui.deleteBusy, false);
assert.equal(ui.deleteTarget, null);
assert.equal(ui.deleteSuccess, 'Patient archived. Protected history was retained.');
assert.equal(refreshCount, 1);

ui.api = () => ({ action: 'delete' });
await del(row);
assert.equal(ui.patientAction, 'delete');
ui.setDeleteStep(2);
ui.api = async () => { throw Object.assign(new Error('Patient history changed.'), { status: 409 }); };
await executeDeletion();
assert.equal(ui.deleteSuccess, '');
assert.equal(ui.deleteTarget, null);
assert.equal(ui.err, 'Patient history changed.');
assert.equal(refreshCount, 2);

const messagesSource = await readFile(new URL('../frontend/src/pages/Messages.jsx', import.meta.url), 'utf8');
assert.match(messagesSource, /\/messages\/workspace/);
assert.doesNotMatch(messagesSource, /\/records\/patients\/archived-references/);
assert.match(messagesSource, /No active patients available\./);

const adminSource = await readFile(new URL('../frontend/src/pages/Admin.jsx', import.meta.url), 'utf8');
assert.match(adminSource, /Staff with View only or View &amp; edit access to Patient records or Appointments can delete/);

const apiSource = await readFile(
    new URL('../backend/src/main/java/ph/spinemotion/ClinicApi.java', import.meta.url),
    'utf8',
);
assert.match(apiSource, /if \("patients"\.equals\(t\) \|\| "appointments"\.equals\(t\)\) \{\s*if \(patient\(a\)\) throw denied\(\);\s*access\(t, a, false\);/);
assert.match(apiSource, /SELECT COUNT\(\*\) FROM messages WHERE patient_id=\?[\s\S]*?return "archive";/);
assert.match(apiSource, /expectedAction != null && !action\.equals\(expectedAction\)/);
assert.match(apiSource, /WHERE p\.archived_at IS NULL ORDER BY p\.id DESC/);
assert.match(apiSource, /UPDATE patients SET archived_at=CURRENT_TIMESTAMP WHERE id=\? AND archived_at IS NULL/);
assert.match(apiSource, /log\(actor, "ARCHIVE", "patients", patientId/);
assert.match(apiSource, /DELETE FROM users WHERE id=\? AND patient_id=\? AND role='PATIENT'/);
assert.match(apiSource, /log\(actor, "DELETE", "patients", patientId/);
assert.match(apiSource, /log\(actor, "DELETE", "appointments", appointmentId/);
console.log('PASS: patient and appointment deletion authorization, button-only confirmations, dependent protection, refresh, and audit wiring');
