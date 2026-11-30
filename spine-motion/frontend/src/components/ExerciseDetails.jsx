import React from 'react';
import { isValidExerciseVideoUrl } from '../services/exerciseLibrary';
import { noteDate } from '../services/treatmentNotes';

export function ExerciseVideo({ url, label = 'Watch Video', empty = 'Not provided' }) {
    if (!url?.trim() || !isValidExerciseVideoUrl(url)) return empty;
    return <a className="btn outline exercise-video" href={url.trim()} target="_blank" rel="noopener noreferrer">
        <span aria-hidden="true">{'\u25B6'}</span> {label}
    </a>;
}

export function ExerciseField({ module, field, record }) {
    if (module === 'programs' && field.key === 'assigned_date') return noteDate(record.assigned_date);
    if (field.key === 'video_url') {
        return module === 'programs'
            ? <ExerciseVideo url={record.video_url} label="Watch Exercise Video"
                empty="No exercise demonstration video has been provided."/>
            : <ExerciseVideo url={record.video_url}/>;
    }
    return null;
}

export function exerciseDetailFields(fields, record) {
    const context = [
        { key: 'exercise_category', label: 'Category' },
        { key: 'exercise_description', label: 'Exercise description' },
        { key: 'exercise_purpose', label: 'Exercise purpose' },
    ].filter(field => record[field.key]);
    return fields.filter(field => field.key !== 'custom_exercise_name')
        .flatMap(field => field.key === 'exercise_id' ? [field, ...context] : [field]);
}
