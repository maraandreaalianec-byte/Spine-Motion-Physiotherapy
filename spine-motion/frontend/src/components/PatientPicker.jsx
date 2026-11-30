import React from 'react';
import SearchablePicker from './SearchablePicker';
import { filterPatients } from '../services/patientSearch';

export const patientLoadError = 'Unable to load patient records. Please try again.';

export default function PatientPicker({ patients, label = 'Patient Name', value, selectedLabel, error,
    placeholder = 'Search or select a patient...', empty = 'No registered patients available.', ...props }) {
    const selected = patients.find(patient => String(patient.id) === String(value));
    return <SearchablePicker {...props} label={label} value={String(value ?? '')}
        placeholder={placeholder}
        selectedLabel={selected?.name || selectedLabel || (value ? 'Patient #' + value : '')}
        items={patients.map(patient => ({ ...patient, detail: '#' + patient.id + (patient.archived_at ? ' · Archived' : '') }))}
        search={filterPatients} empty={empty} noMatches="No matching patients found."
        loadingMessage="Loading patient records…"
        error={error ? patientLoadError : undefined}/>;
}
