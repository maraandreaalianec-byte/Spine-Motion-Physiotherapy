import React, { useEffect, useState } from 'react';
import { Heading, useData } from '../components/Common';
import { today } from '../services/api';
import { downloadWorkbook } from '../services/export';
import { canView } from '../services/permissions';
import { billingTotals } from '../services/billForm';
import { paymentCents, paymentDecimal, paymentPeso } from '../services/paymentForm';
import { groupCents, incomeCentsRows, sumCents } from '../services/financialReport';
import { formatDateOnly } from '../services/dateTimeFormatting';
import { expenseCategoryStatus } from '../services/expenseCategoryStatus';

export default function Reports({ user }) {
    const { data, error, loading, refresh } = useData(['/records/income', '/records/expenses', '/records/bills', '/records/categories']);
    useEffect(() => {
        window.addEventListener('focus', refresh);
        return () => window.removeEventListener('focus', refresh);
    }, [refresh]);
    const [start, setStart] = useState(today().slice(0, 7) + '-01'), [end, setEnd] = useState(today()), [type, setType] = useState('net');
    const [incomeGroup, setIncomeGroup] = useState('entries');
    const [expenseCategory, setExpenseCategory] = useState('');
    const invalidRange = !start || !end || start > end;
    const get = k => data['/records/' + k] || [], range = (r, k) => r[k] >= start && r[k] <= end;
    const income = get('income').filter(r => range(r, 'transaction_date'));
    const expenses = get('expenses').filter(r => range(r, 'transaction_date'));
    const bills = get('bills').filter(r => range(r, 'bill_date'));
    const collected = sumCents(income), spent = sumCents(expenses), net = collected - spent;
    const categories = new Map(get('categories').map(row => [String(row.id), row.name]));
    const filteredExpenses = expenses.filter(row => type !== 'expenses' || !expenseCategory
        || String(row.category_id) === expenseCategory);
    const groupedExpenses = groupCents(filteredExpenses,
        row => categories.get(String(row.category_id)) || row.category_name || 'Other');
    const totals = billingTotals(bills);
    const billingRows = [
        ['Gross service charges', totals.gross], ['Approved discounts', totals.discount],
        ['Net billed amount', totals.net], ['Outstanding balance', totals.outstanding],
    ];
    const details = type === 'net'
        ? [
            ...groupCents(income, row => row.source || 'Other income').map(([label, cents]) => ['Income', label, cents]),
            ...groupedExpenses.map(([label, cents]) => ['Expense', label, cents]),
        ]
        : type === 'income' ? incomeCentsRows(income, incomeGroup).map(([label, cents]) => ['Income', label, cents])
        : type === 'expenses' ? groupedExpenses.map(([label, cents]) => ['Expense', label, cents])
        : type === 'unpaid' ? bills.filter(row => Number(row.balance) > 0)
            .map(row => ['Outstanding', `Bill #${row.id}`, paymentCents(row.balance) ?? 0n])
        : billingRows.map(([label, cents]) => ['Billing', label, cents]);
    const maxComparison = collected > spent ? collected : spent;
    const chartWidth = cents => maxComparison === 0n ? 0 : Number(cents * 10000n / maxComparison) / 100;
    const periodLabel = `${formatDateOnly(start)} to ${formatDateOnly(end)}`;
    const reportTypeLabel = {
        net: 'Income vs expenses',
        income: 'Income',
        expenses: 'Expenses by category',
        unpaid: 'Outstanding bills',
        billing: 'Billing summary',
    }[type];

    function exportReport() {
        const currencyCell = cents => ({ value: paymentDecimal(cents), format: 'currency' });
        downloadWorkbook([
            ['Spine & Motion Physiotherapy'],
            ['Reporting period', periodLabel],
            ['Report type', reportTypeLabel],
            ['Total income', currencyCell(collected)],
            ['Total expenses', currencyCell(spent)],
            ['Net income', currencyCell(net)],
            [],
            ['Section', 'Description', 'Amount (PHP)'],
            ...details.map(([section, label, cents]) => [section, label, currencyCell(cents)]),
        ], `spine-${type}-${start}-${end}.xlsx`);
    }

    return <div className="financial-reports">
        <Heading title="Financial reports" description="Review recognized income, recorded expenses, and billing activity for a selected period."/>
        <section className="card report-workspace">
            <div className="toolbar report-controls">
                <label>From date<input aria-label="From date" type="date" value={start} onChange={event => setStart(event.target.value)}/></label>
                <label>To date<input aria-label="To date" type="date" value={end} onChange={event => setEnd(event.target.value)}/></label>
                <label>Report type<select aria-label="Report type" value={type} onChange={event => setType(event.target.value)}>
                    <option value="net">Income vs expenses</option>
                    <option value="income">Income</option>
                    <option value="expenses">Expenses by category</option>
                    <option value="unpaid">Outstanding bills</option>
                    <option value="billing">Billing summary</option>
                </select></label>
                {type === 'income' && <label>Group by<select aria-label="Group income by" value={incomeGroup}
                    onChange={event => setIncomeGroup(event.target.value)}>
                    <option value="entries">Entries</option><option value="day">Day</option>
                    <option value="week">Week starting Monday</option><option value="month">Month</option>
                    {canView(user, 'services') && <option value="service">Service</option>}
                </select></label>}
                {type === 'expenses' && <label>Category<select aria-label="Filter expense category" value={expenseCategory}
                    onChange={event => setExpenseCategory(event.target.value)}>
                    <option value="">All categories</option>
                    {get('categories').map(category => <option key={category.id} value={category.id}>
                        {category.name}{expenseCategoryStatus(category) !== 'Active'
                            ? ` (${expenseCategoryStatus(category)})` : ''}
                    </option>)}
                </select></label>}
                <div className="report-actions">
                    <button className="btn outline" type="button" disabled={loading || !!error || invalidRange}
                        onClick={() => window.print()}>Print / save PDF</button>
                    <button className="btn" type="button" disabled={loading || !!error || invalidRange}
                        onClick={exportReport}>Export Excel</button>
                </div>
            </div>
            {error && <div className="error report-load-error" role="alert">
                <p>Unable to load financial records.</p><p>{error}</p>
                <button className="btn outline" type="button" onClick={refresh}>Retry</button>
            </div>}
            {loading ? <p className="empty">Loading financial records…</p>
                : invalidRange ? <p className="error" role="alert">Enter a valid date range.</p>
                : !error && <>
                    <div className="report-caption">
                        <div><h2>Financial overview</h2><p>{periodLabel} · {reportTypeLabel}</p></div>
                        <span>Amounts in Philippine pesos</span>
                    </div>
                    <section className="report-summary" aria-label="Financial summary">
                        <article className="report-summary-card"><span>Total income</span><strong>{paymentPeso(collected)}</strong></article>
                        <article className="report-summary-card"><span>Total expenses</span><strong>{paymentPeso(spent)}</strong></article>
                        <article className="report-summary-card report-net-card"><span>Net income</span><strong>{paymentPeso(net)}</strong></article>
                    </section>
                    {type === 'net' && <section className="report-comparison" aria-label="Income and expenses comparison">
                        <div className="report-section-heading"><h3>Income vs expenses</h3><span>{periodLabel}</span></div>
                        <div className="report-bars">
                            {[['Income', collected, 'income'], ['Expenses', spent, 'expenses']].map(([label, cents, kind]) =>
                                <div className="report-bar-row" key={kind}>
                                    <div className="report-bar-label"><span>{label}</span><strong>{paymentPeso(cents)}</strong></div>
                                    <div className="report-bar-track"><span className={`report-bar-fill ${kind}`}
                                        style={{ width: `${chartWidth(cents)}%` }}/></div>
                                </div>)}
                        </div>
                    </section>}
                    <section className="report-breakdown">
                        <div className="report-section-heading"><h3>{type === 'net' ? 'Financial breakdown' : 'Report details'}</h3>
                            <span>{details.length} {details.length === 1 ? 'line' : 'lines'}</span></div>
                        {details.length ? <div className="tablewrap">
                            <table className="report-table">
                                <thead><tr><th scope="col">Section</th><th scope="col">Description</th>
                                    <th scope="col" className="report-amount">Amount (PHP)</th></tr></thead>
                                <tbody>{details.map(([section, label, cents], index) => <tr key={`${section}-${label}-${index}`}>
                                    <td>{section}</td><td>{label}</td>
                                    <td className="report-amount">{paymentPeso(cents)}</td>
                                </tr>)}</tbody>
                            </table>
                        </div> : <p className="empty">No records in this period.</p>}
                    </section>
                </>}
        </section>
    </div>;
}
