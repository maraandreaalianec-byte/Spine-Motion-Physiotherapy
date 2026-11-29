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

export function appointmentDateValue(value) {
    const parts = dateParts(value);
    return parts ? `${parts.year}-${parts.month}-${parts.day}` : '';
}

export function formatAppointmentDate(value) {
    const parts = dateParts(value);
    return parts ? `${parts.month}/${parts.day}/${parts.year}` : '—';
}

export function appointmentTimeValue(value) {
    const match = String(value ?? '').trim().match(/^(\d{1,2}):(\d{2})(?::(\d{2})(?:\.(\d+))?)?$/);
    if (!match) return '';
    const [, hour, minute, second = '00', fraction = ''] = match;
    if (Number(hour) > 23 || Number(minute) > 59 || Number(second) > 59) return '';
    const minutes = `${hour.padStart(2, '0')}:${minute}`;
    const remainder = fraction.replace(/0+$/, '');
    if (second === '00' && !remainder) return minutes;
    return `${minutes}:${second}${remainder ? '.' + remainder : ''}`;
}

export function formatAppointmentTime(value) {
    const match = appointmentTimeValue(value).match(/^(\d{2}):(\d{2})/);
    if (!match) return '—';

    const hour = Number(match[1]);
    const displayHour = hour % 12 || 12;
    return `${displayHour}:${match[2]} ${hour < 12 ? 'AM' : 'PM'}`;
}

export function formatAppointmentInstant(value) {
    if (!value) return '—';
    const date = new Date(value);
    if (Number.isNaN(date.getTime())) return '—';
    return new Intl.DateTimeFormat('en-US', {
        timeZone: 'Asia/Manila', year: 'numeric', month: '2-digit', day: '2-digit',
        hour: 'numeric', minute: '2-digit', hour12: true,
    }).format(date);
}

export function safeMeetingLink(value) {
    const text = String(value ?? '').trim();
    if (!/^https:\/\/[^/\s\\]/i.test(text) || /[\s\\\u0000-\u001f\u007f]/.test(text)) return '';
    try {
        const url = new URL(text);
        return url.hostname && !url.username && !url.password ? text : '';
    } catch {
        return '';
    }
}

