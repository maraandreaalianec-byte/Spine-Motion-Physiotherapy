const CLINIC_TIME_ZONE = 'Asia/Manila';

function dateParts(value) {
    const match = String(value ?? '').trim().match(/^(\d{4})-(\d{2})-(\d{2})(?:$|[Tt ].*)/);
    if (!match) return null;

    const year = Number(match[1]);
    const month = Number(match[2]);
    const day = Number(match[3]);
    const leapYear = year % 4 === 0 && (year % 100 !== 0 || year % 400 === 0);
    const daysInMonth = [31, leapYear ? 29 : 28, 31, 30, 31, 30, 31, 31, 30, 31, 30, 31];
    if (year < 1 || month < 1 || month > 12 || day < 1 || day > daysInMonth[month - 1]) return null;
    return { year: match[1], month: match[2], day: match[3] };
}

export function dateOnlyValue(value) {
    const parts = dateParts(value);
    return parts ? `${parts.year}-${parts.month}-${parts.day}` : '';
}

function parseInstant(value) {
    const raw = String(value ?? '').trim();
    const match = raw.match(/^(\d{4}-\d{2}-\d{2})[Tt ](\d{2}):(\d{2})(?::(\d{2})(?:\.(\d+))?)?(Z|[+-]\d{2}:?\d{2})?$/i);
    if (!match || !dateParts(match[1])) return null;

    const hour = Number(match[2]);
    const minute = Number(match[3]);
    const second = Number(match[4] || 0);
    const offset = match[6] || '';
    if (hour > 23 || minute > 59 || second > 59) return null;
    if (offset && !/Z/i.test(offset)) {
        const offsetParts = offset.match(/[+-](\d{2}):?(\d{2})/);
        if (!offsetParts || Number(offsetParts[1]) > 23 || Number(offsetParts[2]) > 59) return null;
    }

    const milliseconds = (match[5] || '').slice(0, 3).padEnd(3, '0');
    // Database timestamps without an offset are stored as UTC.
    const normalized = `${match[1]}T${match[2]}:${match[3]}:${String(second).padStart(2, '0')}.${milliseconds}${offset || 'Z'}`;
    const date = new Date(normalized);
    return Number.isNaN(date.getTime()) ? null : date;
}

function formattedParts(date, options) {
    const parts = new Intl.DateTimeFormat('en-PH', {
        ...options,
        timeZone: CLINIC_TIME_ZONE,
    }).formatToParts(date);
    return Object.fromEntries(parts.map(part => [part.type, part.value]));
}

function formatInstantDate(date) {
    const parts = formattedParts(date, { month: 'short', day: '2-digit', year: 'numeric' });
    return parts.month && parts.day && parts.year
        ? `${parts.month} ${parts.day}, ${parts.year}`
        : '—';
}

function formatInstantTime(date) {
    const parts = formattedParts(date, {
        hour: 'numeric',
        minute: '2-digit',
        hour12: true,
    });
    return parts.hour && parts.minute && parts.dayPeriod
        ? `${parts.hour}:${parts.minute} ${parts.dayPeriod.toUpperCase()}`
        : '—';
}

export function formatDateOnly(value) {
    const parts = dateParts(value);
    if (!parts) return '—';
    const month = new Intl.DateTimeFormat('en-PH', {
        month: 'short',
        timeZone: 'UTC',
    }).format(new Date(Date.UTC(2020, Number(parts.month) - 1, 1)));
    return `${month} ${parts.day}, ${parts.year}`;
}

export function formatTimestampDate(value) {
    const raw = String(value ?? '').trim();
    if (/^\d{4}-\d{2}-\d{2}$/.test(raw)) return formatDateOnly(raw);
    const date = parseInstant(value);
    return date ? formatInstantDate(date) : '—';
}

export function formatTimeOnly(value) {
    const raw = String(value ?? '').trim();
    if (/[Tt ]/.test(raw)) {
        const date = parseInstant(raw);
        return date ? formatInstantTime(date) : '—';
    }

    const match = raw.match(/^(\d{1,2}):(\d{2})(?::(\d{2})(?:\.\d+)?)?$/);
    if (!match) return '—';
    const hour = Number(match[1]);
    const minute = Number(match[2]);
    const second = Number(match[3] || 0);
    if (hour > 23 || minute > 59 || second > 59) return '—';
    return `${hour % 12 || 12}:${match[2]} ${hour < 12 ? 'AM' : 'PM'}`;
}

export function formatDateTime(value) {
    const date = parseInstant(value);
    return date ? `${formatInstantDate(date)} - ${formatInstantTime(date)}` : '—';
}

export function formatLocalDateTime(date, time) {
    const formattedDate = formatDateOnly(date);
    const formattedTime = formatTimeOnly(time);
    return formattedDate === '—' || formattedTime === '—'
        ? '—'
        : `${formattedDate} - ${formattedTime}`;
}

export function formatDateTimeField(value, field) {
    const key = String(field?.key || '');
    const type = String(field?.type || '').toLowerCase();
    if (type === 'date' || /(?:^|_)(?:date|day)$/i.test(key)) return formatDateOnly(value);
    if (type === 'time' || /(?:^|_)time$/i.test(key)) return formatTimeOnly(value);
    if (['datetime', 'datetime-local', 'timestamp'].includes(type) || /(?:_at|timestamp)$/i.test(key)) {
        return formatDateTime(value);
    }
    return null;
}
