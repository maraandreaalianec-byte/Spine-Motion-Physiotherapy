export const importFileLimit = 2 * 1024 * 1024;
const importRowLimit = 1000;

function referenceAlternatives(fields) {
    return fields.filter(field => field.type === 'refName').map(field => [field.key.replace(/_name$/, '_id'), field.key]);
}

export function parseRecordCsv(text, fields) {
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
    if (header === -1) throw new Error('The CSV has no header row.');
    const keys = parsed[header].columns.map(column => column.trim());
    const known = new Set(fields.map(field => field.key));
    if (keys.some(key => !known.has(key)) || new Set(keys).size !== keys.length) {
        throw new Error('Use the listed column headers once each.');
    }
    const missing = fields.filter(field => field.required && !keys.includes(field.key));
    if (missing.length) throw new Error('Missing columns: ' + missing.map(field => field.key).join(', '));
    for (const group of referenceAlternatives(fields)) {
        if (!group.some(key => keys.includes(key))) throw new Error(`Include ${group.join(' or ')}.`);
    }
    return parsed.slice(header + 1).filter(row => row.columns.some(column => column.trim())).map(row => ({
        line: row.line,
        mismatch: row.columns.length !== keys.length,
        values: Object.fromEntries(keys.map((key, i) => [key, row.columns[i]?.trim() || ''])),
    }));
}

function validDate(value) {
    if (!/^\d{4}-\d{2}-\d{2}$/.test(value) || value.startsWith('0000')) return false;
    const date = new Date(value + 'T00:00:00Z');
    return Number.isFinite(date.getTime()) && date.toISOString().slice(0, 10) === value;
}

export function previewRecordIssues(row, fields) {
    const errors = row.mismatch ? ['The number of fields differs from the header.'] : [];
    for (const field of fields) {
        const value = row.values[field.key];
        if (!value) {
            if (field.required) errors.push(field.label + ' is required.');
            continue;
        }
        const invalid = {
            date: () => !validDate(value),
            time: () => !/^(?:[01]\d|2[0-3]):[0-5]\d(?::[0-5]\d(?:\.\d{1,6})?)?$/.test(value),
            number: () => !/^\d{1,12}(?:\.\d{1,2})?$/.test(value),
            email: () => !/^[^@\s]+@[^@\s]+\.[^@\s]+$/.test(value),
            select: () => !field.ref.split(',').some(option => option.toLowerCase() === value.toLowerCase()),
            checkbox: () => !/^(?:true|yes|1)$/i.test(value),
        }[field.type];
        if (invalid?.()) errors.push('Check ' + field.label + '.');
    }
    for (const group of referenceAlternatives(fields)) {
        if (!group.some(key => row.values[key])) errors.push(`Provide ${group.join(' or ')}, or select a record after validation.`);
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
