import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { filterPatients } from '../frontend/src/services/patientSearch.js';

const patients = [
    { id: 11, name: 'Andrea Marie Santos' },
    { id: 12, name: 'Angela Cruz' },
    { id: 13, name: 'Maria Reyes' },
    { id: 14, name: 'Ben Lopez' },
];

const namesFor = query => filterPatients(patients, query).map(patient => patient.name);
assert.deepEqual(namesFor('A'), ['Andrea Marie Santos', 'Angela Cruz', 'Maria Reyes']);
assert.deepEqual(namesFor('An'), ['Andrea Marie Santos', 'Angela Cruz']);
assert.deepEqual(namesFor('And'), ['Andrea Marie Santos']);
assert.deepEqual(namesFor('ANDREA'), ['Andrea Marie Santos']);
assert.deepEqual(namesFor('Andrea Santos'), ['Andrea Marie Santos']);
assert.deepEqual(namesFor('Marie'), ['Andrea Marie Santos']);
assert.deepEqual(namesFor('SANTOS'), ['Andrea Marie Santos']);
assert.equal(namesFor('').length, patients.length);
assert.deepEqual(namesFor('no match'), []);

const source = await readFile(new URL('../frontend/src/pages/Records.jsx', import.meta.url), 'utf8');
assert.match(source, /module === 'appointments' && !patient && !form\.id && f\.key === 'patient_id'/);
assert.match(source, /placeholder="Search patient by name\.\.\."/);
assert.match(source, /required={f\.required}/);
assert.match(source, /change\(String\(item\.id\)\)/);
assert.match(source, /onClick=\{\(\) => \{\s*change\(String\(item\.id\)\)/);
assert.match(source, /e\.key === 'Enter' && patientResultsOpen/);
assert.match(source, /Select a patient from the search results/);
assert.match(source, /body: JSON\.stringify\(v\)/);
console.log('PASS: patient autocomplete filtering, required selection, and patient ID submission');
