import { comparePatientNames, normalizePatientSearch } from './patientSearch.js';

export const OTHERS_OPTION = Object.freeze({ id: '__other__', name: 'Others...' });

const prescriptionFields = {
    sets: 'suggested_sets',
    repetitions: 'suggested_repetitions',
    duration: 'suggested_duration',
    frequency: 'suggested_frequency',
    video_url: 'video_url',
};

export const prescriptionKeys = Object.keys(prescriptionFields);

export function exerciseDefaults(exercise) {
    return Object.fromEntries(prescriptionKeys.map(key => [key, exercise[prescriptionFields[key]] ?? '']));
}

export function filterExerciseOptions(items, query) {
    const prefix = normalizePatientSearch(query);
    return items.filter(item => normalizePatientSearch(item.name).startsWith(prefix)).sort(comparePatientNames);
}

export function uniqueExercises(exercises) {
    const byName = new Map();
    for (const exercise of [...exercises].sort((a, b) => a.id - b.id)) {
        const name = normalizePatientSearch(exercise.name);
        if (name && !byName.has(name)) byName.set(name, exercise);
    }
    return [...byName.values()];
}

export function isValidExerciseVideoUrl(value) {
    if (value == null || value === '') return true;
    if (typeof value !== 'string') return false;
    const trimmed = value.trim();
    if (!trimmed) return true;
    if (!/^https:\/\//i.test(trimmed) || /[<>"'\\\s\x60]/.test(trimmed)) return false;
    try {
        const parsed = new URL(trimmed);
        return parsed.hostname.includes('.') && !trimmed.slice(8).split(/[/?#]/, 1)[0].includes('@');
    } catch {
        return false;
    }
}
