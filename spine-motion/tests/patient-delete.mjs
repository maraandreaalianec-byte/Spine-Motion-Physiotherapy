import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';

const recordsSource = await readFile(new URL('../frontend/src/pages/Records.jsx', import.meta.url), 'utf8');
assert.match(recordsSource, /module === 'patients'\s*\? owner \|\| user\.role === 'STAFF' && canWrite\(user, 'patients'\) && user\.permissions\?\.patient_delete === 'edit'/);
assert.match(recordsSource, /module === 'patients' && !patient \? <Link className="btn outline".*?Profile/s);
assert.match(recordsSource, /{editable && <button className="btn outline" onClick=\{\(\) => begin\(r\)\}>Edit<\/button>}\s*{deletable && <button className="btn danger" onClick=\{\(\) => del\(r\)\}>Delete<\/button>}/);
assert.match(recordsSource, /title="Delete patient record\?"/);
assert.match(recordsSource, /Are you sure you want to delete this patient record\?/);
assert.match(recordsSource, /Patient ID:<\/strong> #\{deleteTarget\.id\}.*?Full name:<\/strong> \{deleteTarget\.name\}/s);
assert.match(recordsSource, /Deleting this patient record may affect associated appointments, treatment records, and account access/);
assert.match(recordsSource, /setDeleteStep\(2\)/);
assert.match(recordsSource, /title="Confirm patient deletion"/);
assert.match(recordsSource, /Type DELETE to confirm/);
assert.match(recordsSource, /placeholder="DELETE"/);
assert.match(recordsSource, /disabled={deletePhrase !== 'DELETE' \|\| deleteBusy}/);
assert.match(recordsSource, /function closePatientDeletion\(\)[\s\S]*?setDeleteTarget\(null\)/);
assert.match(recordsSource, /await api\(`\/records\/patients\/\$\{deleteTarget\.id\}`,\s*\{ method: 'DELETE' \}\)/);
assert.match(recordsSource, /setDeleteSuccess\('Patient record deleted successfully\.'\);\s*refresh\(\)/);

const adminSource = await readFile(new URL('../frontend/src/pages/Admin.jsx', import.meta.url), 'utf8');
assert.match(adminSource, /Patient record deletion/);
assert.match(adminSource, /Delete patients/);

const apiSource = await readFile(
    new URL('../backend/src/main/java/ph/spinemotion/ClinicApi.java', import.meta.url),
    'utf8',
);
assert.match(apiSource, /permissions\.putIfAbsent\(PATIENT_DELETE_PERMISSION, "none"\)/);
assert.match(apiSource, /if \(!owner\(a\) && !staffCanDeletePatients\(a\)\) throw denied\(\)/);
assert.match(apiSource, /Cannot delete this patient because associated /);
assert.match(apiSource, /DELETE FROM users WHERE id=\? AND patient_id=\? AND role='PATIENT'/);
assert.match(apiSource, /log\(actor, "DELETE", "patients", patientId/);
console.log('PASS: patient delete authorization, confirmation stages, dependent protection, refresh, and audit wiring');
