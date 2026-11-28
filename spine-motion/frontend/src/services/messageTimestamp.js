const CLINIC_TIME_ZONE = 'Asia/Manila';

export function formatMessageTimestamp(value) {
    if (value == null || value === '') return 'Timestamp unavailable';

    const raw = String(value).trim();
    const normalized = raw.includes(' ') && !raw.includes('T')
        ? raw.replace(' ', 'T')
        : raw;
    const hasTimeZone = /(?:Z|[+-]\d{2}:?\d{2})$/i.test(normalized);
    // PostgreSQL's timezone-naive created_at values use the database's UTC session time.
    const date = new Date(hasTimeZone ? normalized : `${normalized}Z`);
    if (Number.isNaN(date.getTime())) return 'Timestamp unavailable';

    const parts = new Intl.DateTimeFormat('en-US', {
        timeZone: CLINIC_TIME_ZONE,
        month: 'short',
        day: '2-digit',
        year: 'numeric',
        hour: 'numeric',
        minute: '2-digit',
        hour12: true,
    }).formatToParts(date);
    const part = type => parts.find(item => item.type === type)?.value || '';

    return `${part('month')} ${part('day')}, ${part('year')} | ${part('hour')}:${part('minute')} ${part('dayPeriod')}`;
}
