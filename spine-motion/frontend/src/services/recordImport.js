export const importFileLimit = 2 * 1024 * 1024;
const importRowLimit = 1000;

export function normalizeImportSource(value) {
    return value.trim().toLowerCase()
        .replace(/\s+/g, '_')
        .replace(/[^a-z0-9_-]+/g, '_')
        .replace(/_+/g, '_')
        .replace(/^[_-]+|[_-]+$/g, '');
}

function referenceAlternatives(fields) {
    return fields.filter(field => field.type === 'refName').map(field => [field.key.replace(/_name$/, '_id'), field.key]);
}

const headerAliases = {
    patients: {
        full_name: 'name',
        patient_name: 'name',
        date_of_birth: 'birth_date',
        dob: 'birth_date',
        phone: 'mobile',
        phone_number: 'mobile',
        mobile_number: 'mobile',
    },
    appointments: {
        appointment_date: 'visit_date',
        appointment_time: 'visit_time',
        appointment_status: 'status',
        appointment_type: 'visit_type',
    },
    notes: { treatment_date: 'session_date' },
    bills: { invoice_date: 'bill_date', total_amount: 'amount' },
    payments: { payment_method: 'method', transaction_reference: 'reference_no' },
    expenses: { expense_date: 'transaction_date', vendor: 'payee', supplier: 'payee' },
    services: { price: 'rate' },
    categories: { category_name: 'name' },
    income: { income_date: 'transaction_date', income_source: 'source' },
};

function normalizeHeader(value) {
    return value.replace(/\uFEFF/g, '').trim().toLowerCase()
        .replace(/[^a-z0-9]+/g, '_').replace(/^_+|_+$/g, '');
}

function parseCsvDocument(text) {
    if (text.includes('\0')) throw new Error('The CSV contains an invalid null character.');
    text = text.replace(/^\uFEFF/, '').replace(/\r\n?/g, '\n');
    const parsed = [];
    let columns = [], value = '', quoted = false, closed = false, line = 1, start = 1;
    for (let i = 0; i < text.length; i++) {
        const c = text[i];
        if (quoted) {
            if (c === '"' && text[i + 1] === '"') {
                value += '"';
                i++;
            } else if (c === '"') {
                quoted = false;
                closed = true;
            } else value += c;
        } else if (c === ',' || c === '\n') {
            columns.push(value);
            value = '';
            closed = false;
            if (c === '\n') {
                if (columns.some(column => column.trim())) parsed.push({ line: start, columns });
                if (parsed.length > importRowLimit + 1) throw new Error('Use at most 1,000 records per CSV.');
                columns = [];
                start = line + 1;
            }
        } else if (closed || c === '"') {
            if (closed && /[ \t]/.test(c)) continue;
            if (closed || value.trim()) throw new Error('Row ' + start + ': malformed CSV quote.');
            quoted = true;
            value = '';
        } else {
            value += c;
        }
        if (c === '\n') line++;
    }
    if (quoted) throw new Error(`Row ${start}: unclosed CSV quote.`);
    if (value || columns.length) parsed.push({ line: start, columns: [...columns, value] });
    if (parsed.length > importRowLimit + 1) throw new Error('Use at most 1,000 records per CSV.');
    const header = parsed.findIndex(row => row.columns.some(column => column.trim()));
    if (header === -1) throw new Error('The CSV does not contain a header row.');
    return { parsed, header };
}

function headerNameMap(fields, type) {
    const names = new Map();
    const add = (name, key) => {
        const normalized = normalizeHeader(name);
        if (!normalized) return;
        if (names.has(normalized) && names.get(normalized) !== key) names.set(normalized, null);
        else names.set(normalized, key);
    };
    for (const field of fields) {
        add(field.key, field.key);
        if (field.label) add(field.label, field.key);
    }
    for (const [alias, key] of Object.entries(headerAliases[type] || {})) {
        if (fields.some(field => field.key === key)) add(alias, key);
    }
    return names;
}

function validateHeaders(headers, fields, type) {
    const names = headerNameMap(fields, type);
    const raw = headers.map(normalizeHeader);
    if (raw.some(header => !header)) return { error: 'The CSV contains a blank column header.' };
    const rawDuplicate = raw.find((header, index) => raw.indexOf(header) !== index);
    if (rawDuplicate) return { error: `The CSV contains more than one column named '${rawDuplicate}'. Please retain only one.` };

    const keys = [];
    for (const header of headers) {
        const normalized = normalizeHeader(header);
        const key = names.get(normalized);
        if (!key) return { error: `The column '${header.trim()}' is not supported by the selected Record Type.` };
        if (keys.includes(key)) return { error: `The CSV contains more than one column named '${key}'. Please retain only one.` };
        keys.push(key);
    }
    const missing = fields.filter(field => field.required && !keys.includes(field.key));
    if (missing.length === 1) return { error: `The required column '${missing[0].key}' is missing from the CSV file.` };
    if (missing.length > 1) return { error: `The required columns ${missing.map(field => `'${field.key}'`).join(', ')} are missing from the CSV file.` };
    for (const group of referenceAlternatives(fields)) {
        if (!group.some(key => keys.includes(key))) return { error: `Include ${group.join(' or ')}.` };
    }
    return { keys };
}

export function detectRecordCsvType(text, schemas) {
    const { parsed, header } = parseCsvDocument(text);
    const headers = parsed[header].columns;
    const matches = Object.entries(schemas)
        .filter(([type, fields]) => !validateHeaders(headers, fields, type).error)
        .map(([type]) => type);
    return { type: matches.length === 1 ? matches[0] : null, matches };
}

export function parseRecordCsv(text, fields, type, allowEmpty = false) {
    const { parsed, header } = parseCsvDocument(text);
    const headers = parsed[header].columns;
    const { keys, error } = validateHeaders(headers, fields, type);
    if (error) throw new Error(error);
    const rows = parsed.slice(header + 1).filter(row => row.columns.some(column => column.trim())).map(row => ({
        line: row.line,
        mismatch: row.columns.length !== keys.length,
        values: Object.fromEntries(keys.map((key, i) => [key, row.columns[i]?.trim() || ''])),
    }));
    if (!rows.length && !allowEmpty) throw new Error('The attached CSV does not contain any data records.');
    return rows;
}

const monthNames = ['January', 'February', 'March', 'April', 'May', 'June',
    'July', 'August', 'September', 'October', 'November', 'December'];

function calendarDate(year, month, day) {
    if (year < 1 || year > 9999 || month < 1 || month > 12 || day < 1 || day > 31) return null;
    const date = new Date(0);
    date.setUTCFullYear(year, month - 1, day);
    if (date.getUTCFullYear() !== year || date.getUTCMonth() !== month - 1 || date.getUTCDate() !== day) return null;
    return `${String(year).padStart(4, '0')}-${String(month).padStart(2, '0')}-${String(day).padStart(2, '0')}`;
}

export function normalizeImportDate(value) {
    const input = String(value ?? '').trim();
    let match = input.match(/^(\d{4})-(\d{2})-(\d{2})$/);
    if (match) return calendarDate(Number(match[1]), Number(match[2]), Number(match[3]));
    match = input.match(/^([A-Za-z]+)\s+(\d{1,2}),\s*(\d{4})$/);
    if (!match) return null;
    const month = monthNames.findIndex(name => name.toLowerCase() === match[1].toLowerCase()) + 1;
    return calendarDate(Number(match[3]), month, Number(match[2]));
}

export function formatImportDate(value) {
    const normalized = normalizeImportDate(value);
    if (!normalized) return value;
    const [, year, month, day] = normalized.match(/^(\d{4})-(\d{2})-(\d{2})$/);
    return `${monthNames[Number(month) - 1]} ${Number(day)}, ${year}`;
}

export function normalizeImportTime(value) {
    const input = String(value ?? '').trim();
    let match = input.match(/^(\d{1,2}):([0-5]\d)\s*(AM|PM)$/i);
    if (match) {
        const hour = Number(match[1]);
        if (hour < 1 || hour > 12) return null;
        const normalizedHour = hour % 12 + (match[3].toUpperCase() === 'PM' ? 12 : 0);
        return `${String(normalizedHour).padStart(2, '0')}:${match[2]}:00`;
    }
    match = input.match(/^([01]\d|2[0-3]):([0-5]\d)(?::([0-5]\d(?:\.\d{1,6})?))?$/);
    if (!match) return null;
    return `${match[1]}:${match[2]}:${match[3] || '00'}`;
}

export function formatImportTime(value) {
    const normalized = normalizeImportTime(value);
    if (!normalized) return value;
    const [hour, minute] = normalized.split(':');
    const hourNumber = Number(hour);
    return `${hourNumber % 12 || 12}:${minute}${hourNumber < 12 ? 'AM' : 'PM'}`;
}

export function previewRecordIssues(row, fields) {
    const errors = row.mismatch ? ['The number of fields differs from the header.'] : [];
    for (const field of fields) {
        const value = row.values[field.key];
        if (!value) {
            if (field.required) errors.push(field.label + ' is required.');
            continue;
        }
        if (field.type === 'date' && !normalizeImportDate(value)) {
            errors.push(`Use Month Day, Year (e.g. December 4, 2026) or YYYY-MM-DD for ${field.label}.`);
            continue;
        }
        if (field.type === 'time' && !normalizeImportTime(value)) {
            errors.push(`Use 12-hour time (e.g. 7:30AM) or 24-hour time (e.g. 07:30) for ${field.label}.`);
            continue;
        }
        const invalid = {
            number: () => !/^\d{1,12}(?:\.\d{1,2})?$/.test(value),
            email: () => !/^[^@\s]+@[^@\s]+\.[^@\s]+$/.test(value),
            select: () => !field.ref.split(',').some(option => option.toLowerCase() === value.toLowerCase()),
            checkbox: () => !/^(?:true|yes|1)$/i.test(value),
        }[field.type];
        if (invalid?.()) errors.push('Check ' + field.label + '.');
    }
    for (const group of referenceAlternatives(fields)) {
        if (!group.some(key => row.values[key])) errors.push(`Provide ${group.join(' or ')} in the CSV.`);
    }
    return errors;
}

export function importRowStatus(row) {
    if (!row) return 'pending';
    if (row.ready) return 'ready';
    if (row.issues.some(issue => issue.kind === 'duplicate')) return 'duplicate';
    if (row.issues.some(issue => issue.kind === 'error')) return 'invalid';
    return 'mapping';
}
