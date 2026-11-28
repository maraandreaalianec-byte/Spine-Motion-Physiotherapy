import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { parseRecordCsv, previewRecordImport } from '../frontend/src/services/recordImport.js';

const modules = JSON.parse(await readFile(new URL('../frontend/src/services/modules.json', import.meta.url)));
const patientCsv = [
    'name,birth_date,mobile,condition_name,consent,consent_date',
    'Fictional Patient,1999-02-29,123,Pain,TRUE,2024-10-22',
    '"Example, Patient",2000-02-29,09171234567,"Back pain\nNote",TRUE,2024-10-22',
    'Other Patient,2000-02-29,09171234567,Pain,FALSE,2024-10-22',
].join('\r\n');
const patients = previewRecordImport(patientCsv, 'patients', modules.patients.fields, [], {}, '2026-11-28');
assert.equal(patients.rows.length, 1);
assert.equal(patients.rows[0].values.consent_date, '2024-10-22');
assert.equal(patients.rows[0].values.name, 'Example, Patient');
assert.match(patients.errors[0], /^Row 2: .*date.*mobile/i);
assert.match(patients.errors[1], /^Row 5: .*consent/i);
assert.throws(() => parseRecordCsv('', modules.patients.fields), /no header/);

const expenses = previewRecordImport(
    'category_id,payee,amount,transaction_date\n7,Sample,20.00,2024-10-22\n8,Another,50,2024-10-24\n7,Good,75,2024-10-25',
    'expenses', modules.expenses.fields,
    [{ category_id: 7, payee: 'Sample', amount: 20, transaction_date: '2024-10-22' }],
    { categories: [{ id: 7 }] }, '2026-11-28',
);
assert.equal(expenses.rows.length, 1);
assert.match(expenses.errors[0], /^Row 2: possible duplicate/);
assert.match(expenses.errors[1], /^Row 3: Unknown Category/);
