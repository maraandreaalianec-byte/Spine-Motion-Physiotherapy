function parseDate(value) {
    const match = String(value || '').match(/^(\d{4})-(\d{2})-(\d{2})$/);
    if (!match) return null;

    const year = Number(match[1]);
    const month = Number(match[2]);
    const day = Number(match[3]);
    const date = new Date(Date.UTC(year, month - 1, day));
    if (date.getUTCFullYear() !== year || date.getUTCMonth() !== month - 1
        || date.getUTCDate() !== day) return null;
    return date;
}

function isoDate(date) {
    return `${date.getUTCFullYear()}-${String(date.getUTCMonth() + 1).padStart(2, '0')}-${String(date.getUTCDate()).padStart(2, '0')}`;
}

export function calendarMonthCells(value) {
    const selected = parseDate(value);
    if (!selected) return [];

    const year = selected.getUTCFullYear();
    const month = selected.getUTCMonth();
    const firstWeekday = new Date(Date.UTC(year, month, 1)).getUTCDay();
    const daysInMonth = new Date(Date.UTC(year, month + 1, 0)).getUTCDate();
    const rowCount = Math.max(5, Math.ceil((firstWeekday + daysInMonth) / 7));

    return Array.from({ length: rowCount * 7 }, (_, index) => {
        const day = index - firstWeekday + 1;
        return day < 1 || day > daysInMonth
            ? null
            : isoDate(new Date(Date.UTC(year, month, day)));
    });
}

export function shiftCalendarMonth(value, offset) {
    const selected = parseDate(value);
    if (!selected || !Number.isInteger(offset)) return value;

    const target = new Date(Date.UTC(
        selected.getUTCFullYear(),
        selected.getUTCMonth() + offset,
        1,
    ));
    const lastDay = new Date(Date.UTC(target.getUTCFullYear(), target.getUTCMonth() + 1, 0)).getUTCDate();
    target.setUTCDate(Math.min(selected.getUTCDate(), lastDay));
    return isoDate(target);
}
