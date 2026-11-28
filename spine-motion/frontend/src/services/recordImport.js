import { isClinicAppointmentTime } from './appointmentSchedule.js';

export function parseRecordCsv(text, fields) {
    const parsed = [];
    let columns = [], value = '', quoted = false, line = 1, start = 1;
    for (let i = 0; i < text.length; i++) {
        const c = text[i];
        if (c === '"') {
            if (quoted && text[i + 1] === '"') {
                value += '"';
                i++;
            } else {
                quoted = !quoted;
            }
        } else if (!quoted && (c === ',' || c === '\n')) {
            columns.push(value.replace(/\r$/, ''));
            value = '';
            if (c === '\n') {
                parsed.push({ line: start, columns });
                columns = [];
                start = line + 1;
            }
        } else {
            value += c;
        }
        if (c === '\n') line++;
    }
    if (quoted) throw new Error(`Row ${start}: unclosed CSV quote.`);
    if (value || columns.length) parsed.push({ line: start, columns: [...columns, value] });
    const header = parsed.findIndex(row => row.columns.some(column => column.trim()));
    if (header === -1) throw new Error('The CSV has no header row.');
    const keys = parsed[header].columns.map(column => column.trim());
    const known = new Set(fields.map(field => field.key));
    if (keys.some(key => !known.has(key)) || new Set(keys).size !== keys.length) {
        throw new Error('Use the listed column headers once each.');
    }
    const missing = fields.filter(field => field.required && !keys.includes(field.key));
    if (missing.length) throw new Error('Missing columns: ' + missing.map(field => field.key).join(', '));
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

function truth(value) {
    return value === true || /^(1|true)$/i.test(value);
}

function fieldError(field, value, references, today) {
    if (!value) return field.required ? field.label + ' is required' : '';
    switch (field.type) {
        case 'date': return validDate(value) && !(field.key === 'birth_date' && value > today) ? '' : 'Invalid ' + field.label;
        case 'number': return /^\d{1,12}(?:\.\d{1,2})?$/.test(value) ? '' : 'Invalid ' + field.label;
        case 'email': return /^[^@\s]+@[^@\s]+\.[^@\s]+$/.test(value) ? '' : 'Invalid email';
        case 'ref': return references[field.ref]?.some(record => String(record.id) === value) ? '' : 'Unknown ' + field.label;
        case 'select': return field.ref.split(',').includes(value) ? '' : 'Invalid ' + field.label;
        case 'checkbox': return truth(value) ? '' : field.label + ' is required';
        case 'text': return field.key === 'mobile' && !/^(\+63|0)9\d{9}$/.test(value.replace(/[ -]/g, ''))
            ? 'Invalid Philippine mobile number' : '';
        default: return '';
    }
}

function comparable(field, value) {
    if (value == null || value === '') return '';
    if (field.type === 'checkbox') return truth(value);
    if (field.type === 'number') return Number(value);
    if (field.type === 'time') return String(value).replace(/:00$/, '').slice(0, 5);
    return String(value).trim().toLowerCase();
}

export function previewRecordImport(text, module, fields, existing, references, today) {
    const rows = [], errors = [];
    const key = row => JSON.stringify(fields.map(field => comparable(field, row[field.key])));
    const seen = new Set(existing.map(key));
    const booked = new Set(existing.filter(row => ['Scheduled', 'Completed'].includes(row.status))
        .map(row => row.visit_date + '/' + String(row.visit_time).slice(0, 5)));
    const billed = new Set(existing.map(row => String(row.appointment_id)));
    for (const row of parseRecordCsv(text, fields)) {
        const v = row.values;
        const problems = fields.map(field => fieldError(field, v[field.key], references, today)).filter(Boolean);
        const candidate = key(v);
        if (row.mismatch) problems.push('wrong number of columns');
        if (seen.has(candidate)) problems.push('possible duplicate');
        if (['payments', 'income', 'expenses'].includes(module) && v.amount && Number(v.amount) <= 0) {
            problems.push('amount must be positive');
        }
        if (module === 'appointments' && !isClinicAppointmentTime(v.visit_date, v.visit_time)) {
            problems.push('choose a time during clinic hours');
        }
        const slot = v.visit_date + '/' + String(v.visit_time).slice(0, 5);
        if (module === 'appointments' && ['Pending', 'Scheduled', 'Completed'].includes(v.status) && booked.has(slot)) {
            problems.push('time slot already taken');
        }
        if (module === 'bills' && (billed.has(v.appointment_id) ||
            references.appointments?.find(record => String(record.id) === v.appointment_id)?.status !== 'Completed')) {
            problems.push('choose a completed appointment without a bill');
        }
        if (problems.length) {
            errors.push(`Row ${row.line}: ${problems.join(', ')}`);
            continue;
        }
        seen.add(candidate);
        if (module === 'bills') billed.add(v.appointment_id);
        if (module === 'appointments' && ['Scheduled', 'Completed'].includes(v.status)) booked.add(slot);
        rows.push(row);
    }
    return { rows, errors };
}
