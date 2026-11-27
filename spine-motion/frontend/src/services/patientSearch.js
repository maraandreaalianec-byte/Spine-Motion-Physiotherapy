export function filterPatients(patients, query) {
    const search = String(query || '').trim().toLowerCase().split(/\s+/).filter(Boolean);
    return patients.filter(patient =>
        search.every(term => String(patient.name || '').toLowerCase().includes(term))
    );
}
