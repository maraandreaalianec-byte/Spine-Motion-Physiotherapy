import { dateOnlyValue, formatDateOnly, formatDateTime, formatTimeOnly } from './dateTimeFormatting.js';

export function appointmentDateValue(value) {
    return dateOnlyValue(value);
}

export function formatAppointmentDate(value) {
    return formatDateOnly(value);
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
    return formatTimeOnly(value);
}

export function formatAppointmentInstant(value) {
    return formatDateTime(value);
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

