import { formatDateTime } from './dateTimeFormatting.js';

export function formatMessageTimestamp(value) {
    if (value == null || value === '') return 'Timestamp unavailable';
    const formatted = formatDateTime(value);
    return formatted === '—' ? 'Timestamp unavailable' : formatted;
}
