import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import {
    detectRecordCsvType, formatImportDate, formatImportTime, importRowStatus, normalizeImportDate,
    normalizeImportSource, normalizeImportTime, parseRecordCsv, previewRecordIssues,
} from '../frontend/src/services/recordImport.js';

const modules = JSON.parse(await readFile(new URL('../frontend/src/services/modules.json', import.meta.url)));
assert.equal(normalizeImportSource(' Previous Clinic Records '), 'previous_clinic_records');
assert.equal(normalizeImportSource('Spine Motion'), 'spine_motion');
assert.equal(normalizeImportSource('Clinic Records 2026'), 'clinic_records_2026');
assert.equal(normalizeImportSource('Legacy Clinic Records!'), 'legacy_clinic_records');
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
assert.throws(() => parseRecordCsv('', modules.patients.fields), /does not contain a header row/);
assert.throws(() => parseRecordCsv('name,birth_date,mobile,condition_name,consent,consent_date\nUn"quoted,2000-01-01',
    modules.patients.fields), /malformed CSV quote/);
assert.throws(() => parseRecordCsv('name,birth_date,mobile,condition_name,consent,consent_date\n"A"x,2000-01-01',
    modules.patients.fields), /malformed CSV quote/);
assert.equal(parseRecordCsv('\uFEFFname,rate\r"Fictional ""Service"", A",100', modules.services.fields)[0].values.name,
    'Fictional "Service", A');
assert.equal(parseRecordCsv('\uFEFFname,rate\r\n"Fictional ""Excel"", Service",125\r\n\r\n', modules.services.fields)[0].values.name,
    'Fictional "Excel", Service');
const normalizedPatient = parseRecordCsv('\uFEFF "Full Name" , "Date Of Birth" , "Mobile Number" , "Condition / Diagnosis" , "Privacy Consent" , "Consent Date" \r\n'
    + '"Readable Patient","February 29, 2000",09171234567,Back pain,TRUE,"December 4, 2026"\r\n\r\n',
modules.patients.fields, 'patients');
assert.equal(normalizedPatient[0].values.name, 'Readable Patient');
assert.equal(normalizedPatient[0].values.birth_date, 'February 29, 2000');
assert.equal(normalizeImportDate('January 15, 2002'), '2002-01-15');
assert.equal(normalizeImportDate('February 8, 2026'), '2026-02-08');
assert.equal(normalizeImportDate('November 30, 2026'), '2026-11-30');
assert.equal(normalizeImportDate('December 4, 2026'), '2026-12-04');
assert.equal(normalizeImportDate('2024-02-29'), '2024-02-29');
assert.equal(normalizeImportDate('February 29, 2023'), null);
assert.equal(normalizeImportDate('February 30, 2024'), null);
assert.equal(normalizeImportDate('0000-01-01'), null);
assert.equal(formatImportDate('2026-12-04'), 'December 4, 2026');
assert.equal(normalizeImportTime('7:30AM'), '07:30:00');
assert.equal(normalizeImportTime('7:30 AM'), '07:30:00');
assert.equal(normalizeImportTime('07:30'), '07:30:00');
assert.equal(normalizeImportTime('6:30PM'), '18:30:00');
assert.equal(normalizeImportTime('12:00AM'), '00:00:00');
assert.equal(normalizeImportTime('12:00PM'), '12:00:00');
assert.equal(normalizeImportTime('18:30:00'), '18:30:00');
assert.equal(normalizeImportTime('18:30:00.123456'), '18:30:00.123456');
assert.equal(normalizeImportTime('7:30:00'), null);
assert.equal(normalizeImportTime('13:30PM'), null);
assert.equal(normalizeImportTime('7:75AM'), null);
assert.equal(formatImportTime('00:00'), '12:00AM');
assert.equal(formatImportTime('12:00'), '12:00PM');
assert.equal(formatImportTime('7:30 AM'), '7:30AM');
assert.deepEqual(previewRecordIssues({ mismatch: false, values: { birth_date: 'December 4, 2026' } },
    [modules.patients.fields.find(field => field.key === 'birth_date')]), []);
assert.match(previewRecordIssues({ mismatch: false, values: { visit_time: '13:30PM' } },
    [modules.appointments.fields.find(field => field.key === 'visit_time')])[0], /7:30AM/);
const schemas = Object.fromEntries(['patients', 'appointments', 'notes', 'bills', 'payments', 'expenses', 'services', 'categories', 'income']
    .map(type => [type, modules[type].fields]));
assert.deepEqual(detectRecordCsvType(
    'name,birth_date,mobile,condition_name,consent,consent_date\n'
        + 'Patient,2000-02-29,09171234567,Back pain,true,2024-10-22',
    schemas,
), { type: 'patients', matches: ['patients'] });
assert.deepEqual(detectRecordCsvType('name,status\nTravel,Active', schemas),
    { type: 'categories', matches: ['categories'] });
assert.deepEqual(detectRecordCsvType('category_id,payee,amount,transaction_date\n7,Sample,20,2024-10-22', schemas),
    { type: 'expenses', matches: ['expenses'] });
assert.deepEqual(detectRecordCsvType('name\nShared name', {
    services: [{ key: 'name', required: true }],
    categories: [{ key: 'name', required: true }],
}), { type: null, matches: ['services', 'categories'] });
const templateFields = {
    patients: [{ key: 'source_id', type: 'text' }],
    appointments: [
        { key: 'patient_name', type: 'refName' }, { key: 'service_name', type: 'refName' },
        { key: 'source_id', type: 'text' },
    ],
    notes: [{ key: 'program_id', type: 'ref' }, { key: 'source_id', type: 'text' }],
    bills: [{ key: 'source_id', type: 'text' }],
    payments: [{ key: 'patient_id', type: 'ref' }, { key: 'source_id', type: 'text' }],
    expenses: [{ key: 'source_id', type: 'text' }],
    services: [{ key: 'source_id', type: 'text' }],
    categories: [{ key: 'source_id', type: 'text' }],
    income: [{ key: 'source_id', type: 'text' }],
};
for (const type of Object.keys(schemas)) {
    const csv = await readFile(new URL(`../docs/import-templates/${type}-template.csv`, import.meta.url), 'utf8');
    const fields = [...modules[type].fields, ...templateFields[type]];
    const [row] = parseRecordCsv(csv, fields, type);
    assert.equal(row.mismatch, false, `${type} template sample should match its header width`);
    for (const field of fields.filter(field => field.type === 'date')) {
        assert.ok(normalizeImportDate(row.values[field.key]), `${type}.${field.key} template date should be valid`);
    }
    for (const field of fields.filter(field => field.type === 'time')) {
        assert.ok(normalizeImportTime(row.values[field.key]), `${type}.${field.key} template time should be valid`);
    }
}
assert.throws(() => parseRecordCsv('name,rate\n' + 'Example,20\n'.repeat(1001), modules.services.fields), /at most 1,000/);

const expense = parseRecordCsv('category_id,payee,amount,transaction_date\n0007,Sample,20.001,2024-10-22', modules.expenses.fields)[0];
assert.equal(expense.values.category_id, '0007');
assert.match(previewRecordIssues(expense, modules.expenses.fields)[0], /amount/i);
assert.throws(() => parseRecordCsv('name,name\nx,x', modules.services.fields), /more than one column named 'name'/);
assert.throws(() => parseRecordCsv('name\nx', modules.services.fields), /required column 'rate' is missing/);
assert.throws(() => parseRecordCsv('name,rate,unknown\nx,1,x', modules.services.fields), /column 'unknown' is not supported/);
assert.throws(() => parseRecordCsv('name,Service name\nx,x', modules.services.fields, 'services'), /more than one column named 'name'/);
assert.throws(() => parseRecordCsv('name,rate\n', modules.services.fields), /does not contain any data records/);

const appointmentFields = [
    ...modules.appointments.fields.map(field => ['patient_id', 'service_id'].includes(field.key) ? { ...field, required: false } : field),
    { key: 'patient_name', type: 'refName' }, { key: 'service_name', type: 'refName' },
];
const appointment = parseRecordCsv('patient_name,service_name,visit_date,visit_time,status,visit_type\n'
    + ' " Fictional,  Person " , QA Therapy ,2023-07-10,07:05,Completed,In clinic', appointmentFields)[0];
assert.equal(appointment.values.patient_name, 'Fictional,  Person');
assert.deepEqual(previewRecordIssues(appointment, appointmentFields), []);
const missingAppointmentReferences = parseRecordCsv('patient_id,service_id,visit_date,visit_time,status,visit_type\n'
    + ',,2023-07-10,07:05,Completed,In clinic', appointmentFields)[0];
assert.match(previewRecordIssues(missingAppointmentReferences, appointmentFields).join(' '), /Provide patient_id or patient_name in the CSV/);
assert.throws(() => parseRecordCsv('patient_name,visit_date,visit_time,status,visit_type\nPerson,2023-07-10,07:05,Completed,In clinic',
    appointmentFields), /service_id or service_name/);
assert.equal(importRowStatus({ ready: true, issues: [{ kind: 'warning' }] }), 'ready');
assert.equal(importRowStatus({ ready: false, issues: [{ kind: 'reference' }] }), 'mapping');
assert.equal(importRowStatus({ ready: false, issues: [{ kind: 'error' }] }), 'invalid');
assert.equal(importRowStatus({ ready: false, issues: [{ kind: 'duplicate' }] }), 'duplicate');
