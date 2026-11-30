import { paymentCents } from './paymentForm.js';

export const recurringFrequencies = [
    'Weekly', 'Every Two Weeks', 'Monthly', 'Quarterly', 'Semi-annually', 'Annually',
];

function parseDate(value) {
    const match = String(value ?? '').match(/^(\d{4})-(\d{2})-(\d{2})$/);
    if (!match) return null;
    const date = new Date(Date.UTC(Number(match[1]), Number(match[2]) - 1, Number(match[3])));
    return date.toISOString().slice(0, 10) === value ? date : null;
}

function dateValue(date) {
    return date.toISOString().slice(0, 10);
}

export function nextRecurringOccurrence(value, frequency, anchorDay) {
    const due = parseDate(value);
    if (!due) return '';
    const day = Number(anchorDay) || due.getUTCDate();
    if (frequency === 'Weekly' || frequency === 'Every Two Weeks') {
        due.setUTCDate(due.getUTCDate() + (frequency === 'Weekly' ? 7 : 14));
        return dateValue(due);
    }
    const months = {
        Monthly: 1,
        Quarterly: 3,
        'Semi-annually': 6,
        Annually: 12,
        Yearly: 12,
    }[frequency];
    if (!months) return '';
    const target = new Date(Date.UTC(due.getUTCFullYear(), due.getUTCMonth() + months, 1));
    const lastDay = new Date(Date.UTC(target.getUTCFullYear(), target.getUTCMonth() + 1, 0)).getUTCDate();
    target.setUTCDate(Math.min(day, lastDay));
    return dateValue(target);
}

function parsePausePeriods(value) {
    if (value == null || value === '') return [];
    let periods = value;
    if (!Array.isArray(value) && typeof value === 'string') {
        try {
            periods = JSON.parse(value);
        } catch {
            throw new Error('Unable to read recurring schedule pause history. Refresh the page and try again.');
        }
    } else if (!Array.isArray(value)) {
        throw new Error('Recurring schedule pause history is invalid. Refresh the page and try again.');
    }
    if (!Array.isArray(periods) || periods.some(period => !period || !parseDate(period.paused_on)
        || (period.resumed_on != null && !parseDate(period.resumed_on)))) {
        throw new Error('Recurring schedule pause history is invalid. Refresh the page and try again.');
    }
    return periods;
}

function isPausedOccurrence(due, periods) {
    return periods.some(period => {
        const start = period.paused_on;
        const end = period.resumed_on;
        return start && due > start && (!end || due <= end);
    });
}

export function unpaidOccurrenceDates(schedule, payments, throughDate, limit = 10000) {
    let through = throughDate;
    if (schedule.end_date && schedule.end_date < through) through = schedule.end_date;
    if (schedule.archived === true && schedule.archived_on && schedule.archived_on < through) {
        through = schedule.archived_on;
    }
    const periods = parsePausePeriods(schedule.pause_periods);
    if (schedule.active === false && schedule.archived !== true) {
        const currentPause = periods.find(period => !period.resumed_on);
        if (currentPause?.paused_on && currentPause.paused_on < through) through = currentPause.paused_on;
    }
    let current = schedule.next_due;
    if (!parseDate(current) || !parseDate(through) || current > through) return [];
    const paid = new Set((payments || [])
        .filter(payment => String(payment.recurring_id) === String(schedule.id))
        .map(payment => payment.recurring_due_date)
        .filter(Boolean));
    const dates = [];
    let iterations = 0;
    while (current <= through && iterations < limit) {
        if (!paid.has(current) && !isPausedOccurrence(current, periods)) dates.push(current);
        const next = nextRecurringOccurrence(current, schedule.frequency, schedule.anchor_day);
        if (!next || next <= current) break;
        current = next;
        iterations += 1;
    }
    return dates;
}

export function recurringStatus(schedule, today) {
    if (schedule.archived === true) return 'Archived';
    if (schedule.active === false) return 'Inactive';
    if (schedule.end_date && schedule.next_due > schedule.end_date) return 'Ended';
    if (schedule.next_due < today) return 'Overdue';
    if (schedule.next_due === today) return 'Due Soon';
    const due = parseDate(schedule.next_due);
    const current = parseDate(today);
    if (!due || !current) return 'Upcoming';
    const days = Math.round((due.getTime() - current.getTime()) / 86400000);
    return days <= 7 ? 'Due Soon' : 'Upcoming';
}

export function filterRecurringSchedules(schedules, {
    today,
    statusFilter = 'All statuses',
    query = '',
    categoryFilter = '',
    frequencyFilter = '',
    dueDate = '',
}) {
    const queryText = String(query).trim().toLowerCase();
    return schedules.filter(schedule => {
        const status = recurringStatus(schedule, today);
        const statusMatch = statusFilter === 'All statuses'
            || (statusFilter === 'Active' && schedule.active !== false && schedule.archived !== true && status !== 'Ended')
            || statusFilter === status;
        const searchMatch = !queryText || [
            schedule.description, schedule.payee, schedule.category_name, schedule.notes, String(schedule.id),
        ].some(value => String(value ?? '').toLowerCase().includes(queryText));
        return statusMatch && searchMatch
            && (!categoryFilter || String(schedule.category_id) === String(categoryFilter))
            && (!frequencyFilter || schedule.frequency === frequencyFilter)
            && (!dueDate || schedule.next_due === dueDate);
    }).sort((left, right) => left.next_due.localeCompare(right.next_due)
        || String(left.description).localeCompare(String(right.description)));
}

export function estimatedMonthlyCents(schedule) {
    const amount = paymentCents(schedule.amount);
    if (amount == null || amount < 0n) return 0n;
    const scale = {
        Weekly: [52n, 12n],
        'Every Two Weeks': [26n, 12n],
        Monthly: [1n, 1n],
        Quarterly: [1n, 3n],
        'Semi-annually': [1n, 6n],
        Annually: [1n, 12n],
        Yearly: [1n, 12n],
    }[schedule.frequency];
    if (!scale) return 0n;
    const [numerator, denominator] = scale;
    return (amount * numerator + denominator / 2n) / denominator;
}
