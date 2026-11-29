const nameOrder = new Intl.Collator('en-PH', { sensitivity: 'base', numeric: true });
export const normalizePatientSearch = value => String(value ?? '').trim().toLocaleLowerCase('en-PH').replace(/\s+/g, ' ');

export function matchesPatientName(name, query) {
    const prefix = normalizePatientSearch(query);
    const normalized = normalizePatientSearch(name);
    if (normalized.startsWith(prefix) || (prefix.length > 1 && normalized.includes(' ' + prefix))) return true;
    const terms = prefix.split(' ');
    if (terms.length === 1) return false;
    // A first-name and surname search can omit a middle name.
    const parts = normalized.split(' ');
    let matched = -1;
    return terms.every(term => {
        matched = parts.findIndex((part, index) => index > matched && part.startsWith(term));
        return matched >= 0;
    });
}

export function comparePatientNames(a, b) {
    return nameOrder.compare(a.name || '', b.name || '') || nameOrder.compare(String(a.id), String(b.id));
}

export function filterPatients(patients, query) {
    return patients.filter(patient => matchesPatientName(patient.name, query)).sort(comparePatientNames);
}

export function filterPatientReferences(records, query) {
    const prefix = normalizePatientSearch(query).replace(/^#/, '');
    if (/^\d+$/.test(prefix)) {
        return records.filter(record => String(record.id).startsWith(prefix)).sort(comparePatientNames);
    }
    return filterPatients(records, query);
}
