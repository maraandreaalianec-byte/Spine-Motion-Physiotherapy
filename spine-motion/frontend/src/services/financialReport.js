import { formatDateOnly } from './dateTimeFormatting.js';
import { paymentCents } from './paymentForm.js';

export function sumCents(records, key = 'amount') {
    return records.reduce((total, row) => total + (paymentCents(row[key]) ?? 0n), 0n);
}

function weekBeginning(date) {
    const day = new Date(date + 'T00:00:00Z');
    day.setUTCDate(day.getUTCDate() - (day.getUTCDay() + 6) % 7);
    return day.toISOString().slice(0, 10);
}

export function groupAmounts(records, labelFor) {
    const totals = new Map();
    for (const record of records) {
        const label = labelFor(record);
        totals.set(label, (totals.get(label) ?? 0n) + (paymentCents(record.amount) ?? 0n));
    }
    return [...totals].sort(([left], [right]) => left.localeCompare(right))
        .map(([label, cents]) => [label, Number(cents) / 100]);
}

export function incomeRows(records, group) {
    switch (group) {
        case 'day': return groupAmounts(records, row => row.transaction_date)
            .map(([date, amount]) => [formatDateOnly(date), amount]);
        case 'week': return groupAmounts(records, row => weekBeginning(row.transaction_date))
            .map(([date, amount]) => [formatDateOnly(date), amount]);
        case 'month': return groupAmounts(records, row => row.transaction_date.slice(0, 7))
            .map(([month, amount]) => [formatDateOnly(month + '-01'), amount]);
        case 'service': return groupAmounts(records, row => row.service_name || 'Other income');
        default: return records.map(row => [row.description, Number(row.amount)]);
    }
}
