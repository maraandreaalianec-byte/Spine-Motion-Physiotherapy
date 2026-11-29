import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { filterPatients, filterPatientReferences } from '../frontend/src/services/patientSearch.js';

const patients = [
    { id: 11, name: 'Andrea Marie Santos' },
    { id: 12, name: 'Angela Cruz' },
    { id: 13, name: 'Maria Reyes' },
    { id: 14, name: 'Ben Lopez' },
];

const namesFor = query => filterPatients(patients, query).map(patient => patient.name);
assert.deepEqual(namesFor('A'), ['Andrea Marie Santos', 'Angela Cruz']);
assert.deepEqual(namesFor('An'), ['Andrea Marie Santos', 'Angela Cruz']);
assert.deepEqual(namesFor('And'), ['Andrea Marie Santos']);
assert.deepEqual(namesFor('ANDREA'), ['Andrea Marie Santos']);
assert.deepEqual(namesFor('Andrea Marie San'), ['Andrea Marie Santos']);
assert.deepEqual(namesFor('Andrea Santos'), ['Andrea Marie Santos']);
assert.deepEqual(namesFor('Marie'), ['Andrea Marie Santos']);
assert.deepEqual(namesFor('SANTOS'), ['Andrea Marie Santos']);
assert.equal(namesFor('').length, patients.length);
assert.deepEqual(namesFor('no match'), []);
assert.deepEqual(namesFor('  andrea   marie  '), ['Andrea Marie Santos']);
assert.deepEqual(namesFor(''), ['Andrea Marie Santos', 'Angela Cruz', 'Ben Lopez', 'Maria Reyes']);
assert.deepEqual(filterPatients([...patients, { id: 19, name: 'Angela Cruz' }], 'angela').map(row => row.id), [12, 19]);
assert.deepEqual(filterPatientReferences([{ id: 391, name: 'Angela Cruz' }, { id: 592, name: 'Angela Cruz' }], '#59')
    .map(row => row.id), [592]);

const source = await readFile(new URL('../frontend/src/pages/Records.jsx', import.meta.url), 'utf8');
assert.match(source, /if \(f\.ref === 'patients'\) \{[\s\S]*?return <PatientPicker/);
assert.match(source, /value=\{value\} patients=\{patients\}/);
assert.match(source, /required={f\.required}/);
assert.match(source, /onSelect=\{change\}/);
const picker = await readFile(new URL('../frontend/src/components/SearchablePicker.jsx', import.meta.url), 'utf8');
assert.match(picker, /onSelect\(String\(option\.id\)\)/);
assert.match(picker, /event\.key === 'Enter' && expanded/);
assert.match(source, /Select a patient from the search results/);
assert.match(source, /body: JSON\.stringify\(v\)/);
console.log('PASS: patient autocomplete filtering, required selection, and patient ID submission');
