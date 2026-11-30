import { formatDateOnly, formatTimestampDate } from './dateTimeFormatting.js';

export function formatDateOfBirth(value) {
    return formatDateOnly(value);
}

export function formatConsentDate(value) {
    return formatTimestampDate(value);
}
