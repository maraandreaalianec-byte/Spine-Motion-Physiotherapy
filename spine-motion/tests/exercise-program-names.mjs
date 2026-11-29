import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { filterExerciseProgramNames } from '../frontend/src/services/exerciseProgramNames.js';
import { canView, canWrite } from '../frontend/src/services/permissions.js';

const sql = await readFile(new URL('../backend/src/main/resources/exercise-programs.sql', import.meta.url), 'utf8');
const seed = sql.split('FROM (VALUES')[1].split(') AS predefined')[0];
const names = [...seed.matchAll(/\('([^']+)'\)/g)].map(match => match[1]);
assert.deepEqual(names, [
    'Scoliosis Home Exercise Program',
    'Lower Back Rehabilitation Program',
    'Postural Correction Program',
    'Neck Mobility Program',
    'Shoulder Rehabilitation Program',
    'Core Strengthening Program',
    'Balance and Stability Program',
    'Knee Rehabilitation Program',
    'Full Body Mobility Program',
    'Post-Treatment Home Exercise Program',
]);
const items = names.map(name => ({ id: name, name }));
const search = query => filterExerciseProgramNames(items, query).map(item => item.name);
assert.deepEqual(search(''), [...names].sort((a, b) => a.localeCompare(b, 'en-PH')));
assert.deepEqual(search('  s '), [names[0], names[4]]);
assert.deepEqual(search('Sc'), [names[0]]);
assert.deepEqual(search('Sh'), [names[4]]);
assert.deepEqual(search('L'), [names[1]]);
assert.deepEqual(search('P'), [names[9], names[2]]);
assert.deepEqual(search('Ne'), [names[3]]);
assert.deepEqual(search('Co'), [names[5]]);
assert.deepEqual(search('B'), [names[6]]);
assert.deepEqual(search('K'), [names[7]]);
assert.deepEqual(search('F'), [names[8]]);
assert.deepEqual(search('Rehabilitation'), []);
assert.deepEqual(search('z'), []);
const staff = { role: 'STAFF', permissions: { programs: 'edit', exercises: 'view' }, clinical_notes_access: false };
assert.equal(canView(staff, 'programs'), true);
assert.equal(canWrite(staff, 'programs'), false);
assert.equal(canWrite({ ...staff, clinical_notes_access: true }, 'programs'), true);
assert.equal(canWrite({ ...staff, permissions: { programs: 'view' }, clinical_notes_access: true }, 'programs'), false);
assert.equal(canWrite({ role: 'PATIENT', clinical_notes_access: true }, 'programs'), false);
assert.equal(canWrite({ role: 'OWNER' }, 'programs'), true);
console.log('PASS: canonical exercise program names, prefix search, and clinical assignment permissions.');
