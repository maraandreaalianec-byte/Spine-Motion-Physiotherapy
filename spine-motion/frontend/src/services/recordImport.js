import { isClinicAppointmentTime } from './appointmentSchedule.js';
import { appointmentTimeValue } from './appointmentDisplay.js';
import { dateOnlyValue } from './dateTimeFormatting.js';

export const importFileLimit = 2 * 1024 * 1024;
const importRowLimit = 1000;

export function parseRecordCsv(text, fields) {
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
        case 'time': return /^(?:[01]\d|2[0-3]):[0-5]\d(?::[0-5]\d(?:\.\d{1,6})?)?$/.test(value) ? '' : 'Invalid ' + field.label;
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
    if (field.type === 'time') return appointmentTimeValue(value);
    if (field.type === 'date') return dateOnlyValue(value);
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
        if (module === 'income' && v.source?.toLowerCase() === 'patient payment') {
            problems.push('import the payment instead; its income is recorded automatically');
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
