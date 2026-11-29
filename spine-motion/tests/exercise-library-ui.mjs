import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import {
    exerciseDefaults,
    uniqueExercises,
    OTHERS_OPTION,
    filterExerciseOptions,
    isValidExerciseVideoUrl
} from '../frontend/src/services/exerciseLibrary.js';

const sql = await readFile(new URL('../backend/src/main/resources/exercise-programs.sql', import.meta.url), 'utf8');
const names = [...sql.matchAll(/SELECT '([^']+)', '[^']+',/g)].map(match => match[1]);
assert.deepEqual(names, [
    'Neck Side Stretch',
    'Shoulder Pendulum',
    'Wall Slides',
    'Cat-Cow Stretch',
    'Pelvic Tilts',
    'Glute Bridges',
    'Seated Knee Extensions',
    'Standing Heel Raises',
    'Sit-to-Stand Exercise',
    'Ankle Pumps',
]);

const items = names.map((name, index) => ({ id: index + 1, name }));
const options = query => [...filterExerciseOptions(items, query), OTHERS_OPTION].map(item => item.name);
assert.deepEqual(options(''), [...names].sort((a, b) => a.localeCompare(b, 'en-PH')).concat('Others...'));
assert.deepEqual(options('  nECK   sI '), ['Neck Side Stretch', 'Others...']);
assert.deepEqual(options('no matching exercise'), ['Others...']);
assert.deepEqual(uniqueExercises([...items, { id: 101, name: '  ANKLE  PUMPS ' }]), items);
assert.deepEqual(exerciseDefaults({ suggested_sets: '2', suggested_repetitions: '10 per leg',
    suggested_frequency: 'Weekly', video_url: 'https://youtu.be/example' }), {
    sets: '2', repetitions: '10 per leg', duration: '', frequency: 'Weekly', video_url: 'https://youtu.be/example',
});

// Single letter searches
assert.deepEqual(filterExerciseOptions(items, 'n').map(x => x.name), ['Neck Side Stretch']);
assert.deepEqual(filterExerciseOptions(items, 'N').map(x => x.name), ['Neck Side Stretch']);
assert.deepEqual(filterExerciseOptions(items, 'w').map(x => x.name), ['Wall Slides']);
assert.deepEqual(filterExerciseOptions(items, 'c').map(x => x.name), ['Cat-Cow Stretch']);
assert.deepEqual(filterExerciseOptions(items, 'p').map(x => x.name), ['Pelvic Tilts']);
assert.deepEqual(filterExerciseOptions(items, 'g').map(x => x.name), ['Glute Bridges']);
assert.deepEqual(filterExerciseOptions(items, 'a').map(x => x.name), ['Ankle Pumps']);
assert.deepEqual(options('o'), ['Others...']);

// The fixed choice is rendered after the alphabetized matches.
const sMatches = options('s');
assert.deepEqual(sMatches, [
    'Seated Knee Extensions',
    'Shoulder Pendulum',
    'Sit-to-Stand Exercise',
    'Standing Heel Raises',
    'Others...'
]);

// Dynamic filtering as additional letters typed
assert.deepEqual(filterExerciseOptions(items, 'sh').map(x => x.name), ['Shoulder Pendulum']);
assert.deepEqual(filterExerciseOptions(items, 'se').map(x => x.name), ['Seated Knee Extensions']);
assert.deepEqual(filterExerciseOptions(items, 'st').map(x => x.name), ['Standing Heel Raises']);
assert.deepEqual(filterExerciseOptions(items, 'si').map(x => x.name), ['Sit-to-Stand Exercise']);

// No match
assert.deepEqual(filterExerciseOptions(items, 'z'), []);
assert.deepEqual(filterExerciseOptions(items, 'bicep'), []);

// Video URL validation
assert.equal(isValidExerciseVideoUrl(''), true);
assert.equal(isValidExerciseVideoUrl(null), true);
assert.equal(isValidExerciseVideoUrl(undefined), true);
assert.equal(isValidExerciseVideoUrl('   '), true);
assert.equal(isValidExerciseVideoUrl('https://www.youtube.com/watch?v=dQw4w9WgXcQ'), true);
assert.equal(isValidExerciseVideoUrl('https://youtu.be/dQw4w9WgXcQ'), true);
assert.equal(isValidExerciseVideoUrl('https://vimeo.com/123456789'), true);
assert.equal(isValidExerciseVideoUrl('https://example.com/video.mp4'), true);

// Unsafe schemes & malformed URLs
assert.equal(isValidExerciseVideoUrl('http://youtube.com/watch?v=123'), false);
assert.equal(isValidExerciseVideoUrl('javascript:alert(1)'), false);
assert.equal(isValidExerciseVideoUrl('data:text/html;base64,PHNjcmlwdD4='), false);
assert.equal(isValidExerciseVideoUrl('file:///C:/video.mp4'), false);
assert.equal(isValidExerciseVideoUrl('<iframe src="https://youtube.com"></iframe>'), false);
assert.equal(isValidExerciseVideoUrl('https://invalid_no_dot'), false);

assert.equal(isValidExerciseVideoUrl('https://@youtube.com/watch?v=123'), false);
assert.equal(isValidExerciseVideoUrl('https://name:secret@youtube.com/watch?v=123'), false);
assert.equal(isValidExerciseVideoUrl('https://youtube.com/shorts/example'), true);

console.log('PASS: library seeds, dropdown prefix search and defaults, and safe exercise video links.');
