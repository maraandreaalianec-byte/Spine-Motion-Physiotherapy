export function filterExpenses(records, filters) {
    const query = filters.search.trim().toLowerCase();
    const start = filters.start || filters.end;
    const end = filters.end || filters.start;
    if (filters.start && filters.end && filters.start > filters.end) return [];

    return records.filter(record => (!filters.category || String(record.category_id) === filters.category)
        && (!start || record.transaction_date >= start) && (!end || record.transaction_date <= end)
        && (!query || query === String(record.id) || query === '#' + record.id
            || [record.category_name, record.description, record.payee, record.reference_no, record.payment_method, record.notes]
                .some(value => String(value ?? '').toLowerCase().includes(query))));
}
