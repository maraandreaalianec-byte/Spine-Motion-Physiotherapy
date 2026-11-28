export function formatDateOfBirth(value) {
    if (value == null || value === '') return '—';

    const match = String(value).trim().match(/^(\d{4})-(\d{2})-(\d{2})(?:$|[Tt ].*)/);
    if (!match) return '—';

    const year = Number(match[1]);
    const month = Number(match[2]);
    const day = Number(match[3]);
    const leapYear = year % 4 === 0 && (year % 100 !== 0 || year % 400 === 0);
    const daysInMonth = [31, leapYear ? 29 : 28, 31, 30, 31, 30, 31, 31, 30, 31, 30, 31];
    if (month < 1 || month > 12 || day < 1 || day > daysInMonth[month - 1]) return '—';

    return `${match[2]}/${match[3]}/${match[1]}`;
}

export function formatConsentDate(value) {
    if (value == null || value === '') return '—';

    const raw = String(value).trim();
    if (/^\d{4}-\d{2}-\d{2}$/.test(raw)) return formatDateOfBirth(raw);

    const match = raw.match(/^(\d{4}-\d{2}-\d{2})[Tt ](\d{2}):(\d{2})(?::(\d{2})(?:\.\d+)?)?(Z|[+-]\d{2}:?\d{2})?$/i);
    if (!match || formatDateOfBirth(match[1]) === '—') return '—';

    const hour = Number(match[2]);
    const minute = Number(match[3]);
    const second = Number(match[4] || 0);
    if (hour > 23 || minute > 59 || second > 59) return '—';

    const timestamp = new Date(match[5] ? raw : `${raw}Z`);
    if (Number.isNaN(timestamp.getTime())) return '—';

    const parts = new Intl.DateTimeFormat('en-US', {
        timeZone: 'Asia/Manila',
        year: 'numeric',
        month: '2-digit',
        day: '2-digit',
    }).formatToParts(timestamp);
    const part = type => parts.find(item => item.type === type)?.value || '';
    const year = part('year');
    const month = part('month');
    const day = part('day');
    return year && month && day ? `${month}/${day}/${year}` : '—';
}
