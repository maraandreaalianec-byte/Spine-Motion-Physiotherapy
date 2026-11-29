// The backend returns current staff permissions with the authenticated account.
// Client-side checks control presentation only; Java enforces every API request.
const patientView = new Set([
    'patients', 'appointments', 'programs', 'exercises',
    'messages', 'bills', 'payments', 'services',
]);
const patientWrite = new Set(['appointments', 'messages']);

export function canView(user, module) {
    if (user.role === 'OWNER') return true;
    if (user.role === 'PATIENT') return patientView.has(module);
    return module !== 'users' && user.role === 'STAFF' && ['view', 'edit'].includes(user.permissions?.[module]);
}

export function canWrite(user, module) {
    if (user.role === 'OWNER') return true;
    if (user.role === 'PATIENT') return patientWrite.has(module);
    if ((module === 'notes' || module === 'programs') && user.clinical_notes_access !== true) return false;
    return module !== 'users' && user.role === 'STAFF' && user.permissions?.[module] === 'edit';
}

export function canViewReports(user) {
    return user.role !== 'PATIENT' && ['income', 'expenses', 'bills', 'categories']
        .every(module => canView(user, module));
}
