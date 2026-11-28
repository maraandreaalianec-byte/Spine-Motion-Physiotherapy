function dateParts(value) {
    const match = String(value ?? '').trim().match(/^(\d{4})-(\d{2})-(\d{2})(?:$|[Tt ].*)/);
    if (!match) return null;

    const year = Number(match[1]);
    const month = Number(match[2]);
    const day = Number(match[3]);
    const leapYear = year % 4 === 0 && (year % 100 !== 0 || year % 400 === 0);
    const daysInMonth = [31, leapYear ? 29 : 28, 31, 30, 31, 30, 31, 31, 30, 31, 30, 31];
    if (month < 1 || month > 12 || day < 1 || day > daysInMonth[month - 1]) return null;
    return { year: match[1], month: match[2], day: match[3] };
}

export function formatAppointmentDate(value) {
    const parts = dateParts(value);
    return parts ? `${parts.month}/${parts.day}/${parts.year}` : '—';
}

export function formatAppointmentTime(value) {
    const match = String(value ?? '').trim().match(/^(\d{1,2}):(\d{2})(?::(\d{2})(?:\.\d+)?)?$/);
    if (!match) return '—';

    const hour = Number(match[1]);
    const minute = Number(match[2]);
    const second = Number(match[3] || 0);
    if (hour > 23 || minute > 59 || second > 59) return '—';

    const displayHour = hour % 12 || 12;
    return `${displayHour}:${match[2]} ${hour < 12 ? 'AM' : 'PM'}`;
}

