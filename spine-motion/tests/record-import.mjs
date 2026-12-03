import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { importRowStatus, parseRecordCsv, previewRecordIssues } from '../frontend/src/services/recordImport.js';

const modules = JSON.parse(await readFile(new URL('../frontend/src/services/modules.json', import.meta.url)));
const patientCsv = [
    'name,birth_date,mobile,condition_name,consent,consent_date',
    'Fictional Patient,1999-02-29,123,Pain,TRUE,2024-10-22',
    '"Example, Patient",2000-02-29,09171234567,"Back pain\nNote",TRUE,2024-10-22',
    'Other Patient,2000-02-29,09171234567,Pain,FALSE,2024-10-22',
].join('\r\n');
const rows = parseRecordCsv(patientCsv, modules.patients.fields);
assert.deepEqual(rows.map(row => row.line), [2, 3, 5]);
assert.equal(rows[1].values.consent_date, '2024-10-22');
assert.equal(rows[1].values.name, 'Example, Patient');
assert.equal(rows[1].values.mobile, '09171234567');
assert.equal(rows[1].values.condition_name, 'Back pain\nNote');
assert.match(previewRecordIssues(rows[0], modules.patients.fields).join(' '), /date of birth/i);
assert.match(previewRecordIssues(rows[2], modules.patients.fields).join(' '), /consent/i);
assert.throws(() => parseRecordCsv('', modules.patients.fields), /no header/);
assert.throws(() => parseRecordCsv('name,birth_date,mobile,condition_name,consent,consent_date\nUn"quoted,2000-01-01',
    modules.patients.fields), /malformed CSV quote/);
assert.throws(() => parseRecordCsv('name,birth_date,mobile,condition_name,consent,consent_date\n"A"x,2000-01-01',
    modules.patients.fields), /malformed CSV quote/);
assert.equal(parseRecordCsv('\uFEFFname,rate\r"Fictional ""Service"", A",100', modules.services.fields)[0].values.name,
    'Fictional "Service", A');
assert.equal(parseRecordCsv('\uFEFFname,rate\r\n"Fictional ""Excel"", Service",125\r\n\r\n', modules.services.fields)[0].values.name,
    'Fictional "Excel", Service');
assert.throws(() => parseRecordCsv('name,rate\n' + 'Example,20\n'.repeat(1001), modules.services.fields), /at most 1,000/);

const expense = parseRecordCsv('category_id,payee,amount,transaction_date\n0007,Sample,20.001,2024-10-22', modules.expenses.fields)[0];
assert.equal(expense.values.category_id, '0007');
assert.match(previewRecordIssues(expense, modules.expenses.fields)[0], /amount/i);
assert.throws(() => parseRecordCsv('name,name\nx,x', modules.services.fields), /column headers once/);
assert.throws(() => parseRecordCsv('name\nx', modules.services.fields), /Missing columns: rate/);
assert.throws(() => parseRecordCsv('name,rate,unknown\nx,1,x', modules.services.fields), /column headers once/);

const appointmentFields = [
    ...modules.appointments.fields.map(field => ['patient_id', 'service_id'].includes(field.key) ? { ...field, required: false } : field),
    { key: 'patient_name', type: 'refName' }, { key: 'service_name', type: 'refName' },
];
const appointment = parseRecordCsv('patient_name,service_name,visit_date,visit_time,status,visit_type\n'
    + ' " Fictional,  Person " , QA Therapy ,2023-07-10,07:05,Completed,In clinic', appointmentFields)[0];
assert.equal(appointment.values.patient_name, 'Fictional,  Person');
assert.deepEqual(previewRecordIssues(appointment, appointmentFields), []);
assert.throws(() => parseRecordCsv('patient_name,visit_date,visit_time,status,visit_type\nPerson,2023-07-10,07:05,Completed,In clinic',
    appointmentFields), /service_id or service_name/);
assert.equal(importRowStatus({ ready: true, issues: [{ kind: 'warning' }] }), 'ready');
assert.equal(importRowStatus({ ready: false, issues: [{ kind: 'reference' }] }), 'mapping');
assert.equal(importRowStatus({ ready: false, issues: [{ kind: 'error' }] }), 'invalid');
assert.equal(importRowStatus({ ready: false, issues: [{ kind: 'duplicate' }] }), 'duplicate');
