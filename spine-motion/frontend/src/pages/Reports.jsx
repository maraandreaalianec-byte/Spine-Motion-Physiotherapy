import React, { useEffect, useState } from 'react';
import { Heading, Stat, useData } from '../components/Common';
import { money, today } from '../services/api';
import { downloadWorkbook } from '../services/export';
import { canView } from '../services/permissions';
import { billingTotals } from '../services/billForm';
import { paymentPeso } from '../services/paymentForm';
import { groupAmounts, incomeRows, sumCents } from '../services/financialReport';
import { formatDateOnly } from '../services/dateTimeFormatting';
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
    const income = get('income').filter(r => range(r, 'transaction_date')), expenses = get('expenses').filter(r => range(r, 'transaction_date')), bills = get('bills').filter(r => range(r, 'bill_date'));
    const collected = sumCents(income), spent = sumCents(expenses), net = collected - spent;
    const categories = new Map(get('categories').map(row => [String(row.id), row.name]));
    const grouped = groupAmounts(expenses.filter(row => !expenseCategory || String(row.category_id) === expenseCategory),
        row => categories.get(String(row.category_id)) || row.category_name || 'Other');
    const totals = billingTotals(bills);
    const billingRows = [
        ['Gross service charges', totals.gross], ['Approved discounts', totals.discount],
        ['Net billed amount', totals.net], ['Outstanding balance', totals.outstanding],
    ];
    const rows = type === 'billing' ? billingRows.map(([label, cents]) => [label, Number(cents) / 100])
        : type === 'net' ? [['Income', collected], ['Expenses', spent], ['Net income', net]].map(([label, cents]) => [label, Number(cents) / 100])
        : type === 'income' ? incomeRows(income, incomeGroup) : type === 'expenses' ? grouped : bills.filter(r => Number(r.balance) > 0).map(r => ['Bill #' + r.id, Number(r.balance)]);
    return <>
        <Heading title="Financial reports" description="Calculated from stored income, expense and billing records."/>
        <section className="card">
            <div className="toolbar">
                <label>From<input type="date" value={start} onChange={e => setStart(e.target.value)}/></label>
                <label>To<input type="date" value={end} onChange={e => setEnd(e.target.value)}/></label>
                <label>Report<select aria-label="Report" value={type} onChange={e => setType(e.target.value)}>
                    <option value="net">Income vs expense</option>
                    <option value="income">Income</option>
                    <option value="expenses">Expenses by category</option>
                    <option value="unpaid">Outstanding bills</option>
                    <option value="billing">Billing summary</option>
                </select></label>
                {type === 'income' && <label>Group by<select value={incomeGroup} onChange={e => setIncomeGroup(e.target.value)}>
                    <option value="entries">Entries</option>
                    <option value="day">Day</option>
                    <option value="week">Week starting Monday</option>
                    <option value="month">Month</option>
                    {canView(user, 'services') && <option value="service">Service</option>}
                </select></label>}
                {type === 'expenses' && <label>Expense category<select value={expenseCategory} onChange={event => setExpenseCategory(event.target.value)}>
                    <option value="">All categories</option>
                    {get('categories').map(category => <option key={category.id} value={category.id}>{category.name}{category.active === false ? ' (inactive)' : ''}</option>)}
                </select></label>}
                <button
                    className="btn outline"
                    disabled={loading || !!error || invalidRange}
                    onClick={() => window.print()}
                >Print / save PDF</button>
                <button
                    className="btn"
                    disabled={loading || !!error || invalidRange}
                    onClick={() => downloadWorkbook([['Spine & Motion Physiotherapy'],
                        ['Reporting period', formatDateOnly(start) + ' to ' + formatDateOnly(end)],
                        ['Description', 'Amount (PHP)'], ...rows], `spine-${type}-${start}-${end}.xlsx`)}
                >Export Excel</button>
            </div>
            {error && <p className="error">{error}</p>}
            {loading ? <p>Loading…</p> : error ? null : invalidRange ? <p className="error">Enter a valid date range.</p> : <>
                <div className="report-caption">
                    <h2>Spine &amp; Motion Physiotherapy</h2>
                    <p>{formatDateOnly(start)} to {formatDateOnly(end)}</p>
                </div>
                <div className="stats">
                    <Stat label="Income" value={paymentPeso(collected)}/>
                    <Stat label="Expenses" value={paymentPeso(spent)}/>
                    <Stat label="Net income" value={paymentPeso(net)}/>
                </div>
                <div className="tablewrap" style={{ marginTop: 20 }}>
                    <table>
                        <thead>
                            <tr>
                                <th>Description</th>
                                <th>Amount</th>
                            </tr>
                        </thead>
                        <tbody>{rows.map(([k, v], i) => <tr key={i}>
                            <td>{k}</td>
                            <td>{type === 'billing' ? paymentPeso(billingRows[i][1]) : money(v)}</td>
                        </tr>)}</tbody>
                    </table>
                    {!rows.length && <p className="empty">No records in this period.</p>}
                </div>
            </>}
        </section>
    </>;
}
