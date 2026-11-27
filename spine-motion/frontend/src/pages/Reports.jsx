import React, { useState } from 'react';
import { Heading, Stat, useData } from '../components/Common';
import { money, today } from '../services/api';
import { downloadWorkbook } from '../services/export';
export default function Reports() {
    const { data, error, loading } = useData(['/records/income', '/records/expenses', '/records/bills', '/records/categories']);
    const [start, setStart] = useState(today().slice(0, 7) + '-01'), [end, setEnd] = useState(today()), [type, setType] = useState('net');
    const get = k => data['/records/' + k] || [], range = (r, k) => r[k] >= start && r[k] <= end;
    const income = get('income').filter(r => range(r, 'transaction_date')), expenses = get('expenses').filter(r => range(r, 'transaction_date')), bills = get('bills').filter(r => Number(r.balance) > 0 && range(r, 'bill_date'));
    const sum = (r, k = 'amount') => r.reduce((s, x) => s + Number(x[k] || 0), 0);
    const grouped = Object.entries(expenses.reduce((o, r) => {
        const k = get('categories').find(c => c.id === r.category_id)?.name || 'Other';
        o[k] = (o[k] || 0) + Number(r.amount);
        return o;
    }, {}));
    const rows = type === 'net' ? [['Income', sum(income)], ['Expenses', sum(expenses)], ['Net income', sum(income) - sum(expenses)]] : type === 'income' ? income.map(r => [r.description, Number(r.amount)]) : type === 'expenses' ? grouped : bills.map(r => ['Bill #' + r.id, Number(r.balance)]);
    function csv() {
        const quote = v => '"' + String(v).replaceAll('"', '""') + '"';
        const url = URL.createObjectURL(new Blob(['\uFEFF' + [['Description', 'Amount (PHP)'], ...rows].map(r => r.map(quote).join(',')).join('\n')], { type: 'text/csv;charset=utf-8' }));
        const a = document.createElement('a');
        a.href = url;
        a.download = `spine-${type}-${start}-${end}.csv`;
        a.click();
        URL.revokeObjectURL(url);
    }
    return <>
        <Heading title="Financial reports" description="Calculated from stored income, expense and billing records."/>
        <section className="card">
            <div className="toolbar">
                <label>From<input type="date" value={start} onChange={e => setStart(e.target.value)}/></label>
                <label>To<input type="date" value={end} onChange={e => setEnd(e.target.value)}/></label>
                <label>Report<select value={type} onChange={e => setType(e.target.value)}>
                    <option value="net">Income vs expense</option>
                    <option value="income">Income</option>
                    <option value="expenses">Expenses by category</option>
                    <option value="unpaid">Outstanding bills</option>
                </select></label>
                <button
                    className="btn outline"
                    disabled={loading || !!error || start > end}
                    onClick={() => window.print()}
                >Print / save PDF</button>
                <button
                    className="btn"
                    disabled={loading || !!error || start > end}
                    onClick={() => downloadWorkbook([['Spine & Motion Physiotherapy'], ['Reporting period', start + ' to ' + end], ['Description', 'Amount (PHP)'], ...rows], `spine-${type}-${start}-${end}.xlsx`)}
                >Export Excel</button>
            </div>
            {error && <p className="error">{error}</p>}
            {loading ? <p>Loading…</p> : start > end ? <p className="error">Start date must not be after end date.</p> : <>
                <div className="report-caption">
                    <h2>Spine &amp; Motion Physiotherapy</h2>
                    <p>{start} to {end}</p>
                </div>
                <div className="stats">
                    <Stat label="Income" value={money(sum(income))}/>
                    <Stat label="Expenses" value={money(sum(expenses))}/>
                    <Stat label="Net income" value={money(sum(income) - sum(expenses))}/>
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
                            <td>{money(v)}</td>
                        </tr>)}</tbody>
                    </table>
                    {!rows.length && <p className="empty">No records in this period.</p>}
                </div>
            </>}
        </section>
    </>;
}
