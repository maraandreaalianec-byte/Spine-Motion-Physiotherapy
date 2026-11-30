import React, { useEffect, useRef, useState } from 'react';
import { Link, useLocation, useNavigate } from 'react-router-dom';
import { Heading, Modal, Stat, useData } from '../components/Common';
import ExpenseForm from '../components/ExpenseForm';
import ExpenseDetails from '../components/ExpenseDetails';
import { api, today } from '../services/api';
import { canView, canWrite } from '../services/permissions';
import { formatPaymentDate, paymentCents, paymentPeso } from '../services/paymentForm';
import { sumCents } from '../services/financialReport';
import { expenseCategoryStatus, isExpenseCategoryAvailable } from '../services/expenseCategoryStatus';

const expensePath = '/records/expenses';
const categoryPath = '/records/categories';
const emptyFilters = { search: '', category: '', start: '', end: '' };

export default function Expenses({ user }) {
    const writable = canWrite(user, 'expenses');
    const canViewCategories = canView(user, 'categories');
    const canAddCategory = canWrite(user, 'categories');
    const canRecordRecurring = writable && canWrite(user, 'recurring');
    const location = useLocation();
    const navigate = useNavigate();
    const { data, error, loading, refresh } = useData([expensePath]);
    const catalog = useData(canViewCategories ? [categoryPath] : []);
    const [filters, setFilters] = useState(emptyFilters);
    const [form, setForm] = useState(null);
    const [receipt, setReceipt] = useState(null);
    const [removeReceipt, setRemoveReceipt] = useState(false);
    const [categoryName, setCategoryName] = useState(null);
    const [newCategory, setNewCategory] = useState(null);
    const [detail, setDetail] = useState(null);
    const [preview, setPreview] = useState(false);
    const [notice, setNotice] = useState('');
    const [formError, setFormError] = useState('');
    const [busy, setBusy] = useState(false);
    const saving = useRef(false);
    const records = data[expensePath] || [];
    const catalogRows = catalog.data[categoryPath] || [];
    const categories = [...catalogRows, ...(newCategory && !catalogRows.some(row => row.id === newCategory.id) ? [newCategory] : [])]
        .sort((left, right) => left.name.localeCompare(right.name));
    const refreshCatalog = catalog.refresh;
    const categoryError = canViewCategories ? catalog.error : 'Your account needs View access to Expense categories.';
    const occurrence = location.state?.expenseOccurrence;
    const month = today().slice(0, 7);
    const categoryTotals = new Map();
    for (const record of records) {
        const previous = categoryTotals.get(record.category_id);
        categoryTotals.set(record.category_id, { name: record.category_name, cents: (previous?.cents ?? 0n) + (paymentCents(record.amount) ?? 0n) });
    }
    const highest = [...categoryTotals.values()].reduce((top, next) => !top || next.cents > top.cents ? next : top, null);
    const query = filters.search.trim().toLowerCase();
    const invalidRange = filters.start && filters.end && filters.start > filters.end;
    const rows = records.filter(row => (!filters.category || String(row.category_id) === filters.category)
        && (!filters.start || row.transaction_date >= filters.start) && (!filters.end || row.transaction_date <= filters.end)
        && (!query || query === String(row.id) || query === '#' + row.id ||
            [row.category_name, row.description, row.payee, row.reference_no, row.payment_method, row.notes]
                .some(value => String(value ?? '').toLowerCase().includes(query))));

    useEffect(() => {
        if (newCategory && catalog.data[categoryPath]?.some(row => row.id === newCategory.id)) setNewCategory(null);
    }, [catalog.data, newCategory]);

    useEffect(() => {
        const onFocus = () => { refresh(); if (canViewCategories) refreshCatalog(); };
        window.addEventListener('focus', onFocus);
        return () => window.removeEventListener('focus', onFocus);
    }, [refresh, refreshCatalog, canViewCategories]);

    useEffect(() => {
        if (!occurrence || !canRecordRecurring) return;
        setForm({ category_id: String(occurrence.category_id), description: occurrence.description, amount: occurrence.amount,
            transaction_date: today(), payee: occurrence.payee || '', notes: occurrence.notes || '',
            recurring_id: occurrence.id, recurring_due_date: occurrence.next_due,
            request_id: window.crypto.randomUUID() });
        setReceipt(null);
        setRemoveReceipt(false);
        setFormError('');
        setNotice('');
        navigate(location.pathname, { replace: true, state: null });
        refreshCatalog();
    }, [occurrence, canRecordRecurring, navigate, location.pathname, refreshCatalog]);

    function openForm(row) {
        setForm(row ? { ...row, originalCategoryId: row.category_id } : {
            category_id: '', description: '', amount: '', transaction_date: today(), payee: '', notes: '',
            request_id: window.crypto.randomUUID(),
        });
        setReceipt(null);
        setRemoveReceipt(false);
        setCategoryName(null);
        setFormError('');
        setNotice('');
        if (canViewCategories) refreshCatalog();
    }

    function closeForm() {
        if (saving.current) return;
        setFormError('');
        if (categoryName !== null) setCategoryName(null);
        else { setForm(null); setReceipt(null); }
    }

    async function perform(action) {
        if (saving.current) return;
        saving.current = true;
        setBusy(true);
        setFormError('');
        try { await action(); }
        catch (failure) { setFormError(failure.message); }
        finally { saving.current = false; setBusy(false); }
    }

    function saveExpense(event) {
        event.preventDefault();
        return perform(async () => {
            const { id, category_id, description, payee, amount, transaction_date, payment_method, reference_no, notes,
                recurring_id, recurring_due_date, request_id } = form;
            if (!String(category_id) || (!categories.some(row => String(row.id) === String(category_id) && isExpenseCategoryAvailable(row))
                && String(form.originalCategoryId) !== String(category_id))) throw new Error('Select an active expense category.');
            if ((paymentCents(amount) ?? 0n) <= 0n) throw new Error('Enter an amount greater than zero with up to two decimal places.');
            const values = { category_id, description, payee, amount, transaction_date, payment_method, reference_no, notes,
                ...(id ? { remove_receipt: removeReceipt } : { request_id, recurring_id, recurring_due_date }) };
            let body = JSON.stringify(values);
            if (receipt) {
                body = new FormData();
                body.append('record', new Blob([JSON.stringify(values)], { type: 'application/json' }));
                body.append('receipt', receipt);
            }
            await api(expensePath + (id ? '/' + id : ''), { method: id ? 'PUT' : 'POST', body });
            setForm(null);
            setReceipt(null);
            setNotice(id ? 'Expense updated.' : 'Expense recorded.');
            refresh();
        });
    }

    function saveCategory(event) {
        event.preventDefault();
        return perform(async () => {
            const name = categoryName.trim();
            const { id } = await api(categoryPath, { method: 'POST', body: JSON.stringify({ name }) });
            setNewCategory({ id, name, status: 'Active', active: true });
            setForm(current => ({ ...current, category_id: String(id) }));
            setCategoryName(null);
            refreshCatalog();
        });
    }

    return <>
        <Heading title="Expenses" description={`${records.length} records · Clinic workspace`}>
            {canViewCategories && <Link className="btn outline" to="/categories">Manage categories</Link>}
            {writable && <button className="btn" type="button" onClick={() => openForm()}>＋ Record Expense</button>}
        </Heading>
        {notice && <p className="notice" role="status">{notice}</p>}
        {formError && !form && <p className="error" role="alert">{formError}</p>}
        {!loading && !error && <section className="stats expense-stats" aria-label="Expense summary">
            <Stat label="Total expenses" value={paymentPeso(sumCents(records))} note="All recorded dates"/>
            <Stat label="Expenses this month" value={paymentPeso(sumCents(records.filter(row => row.transaction_date.startsWith(month))))}
                note={formatPaymentDate(month + '-01').replace(/ 01,/, '')}/>
            <Stat label="Expense transactions" value={records.length} note="All recorded dates"/>
            <Stat label="Highest expense category" value={highest?.name || '—'} note={highest ? `${paymentPeso(highest.cents)} · All recorded dates` : undefined}/>
        </section>}
        <section className="card">
            <div className="toolbar expense-filters">
                <input aria-label="Search records" placeholder="Search expenses..." value={filters.search}
                    onChange={event => setFilters({ ...filters, search: event.target.value })}/>
                <select aria-label="Filter by expense category" value={filters.category} onChange={event => setFilters({ ...filters, category: event.target.value })}>
                    <option value="">All categories</option>
                    {categories.map(row => <option key={row.id} value={row.id}>{row.name}
                        {expenseCategoryStatus(row) !== 'Active' ? ` (${expenseCategoryStatus(row)})` : ''}</option>)}
                </select>
                <input type="date" aria-label="Start date" value={filters.start} onChange={event => setFilters({ ...filters, start: event.target.value })}/>
                <input type="date" aria-label="End date" value={filters.end} onChange={event => setFilters({ ...filters, end: event.target.value })}/>
                {Object.values(filters).some(Boolean) && <button type="button" className="btn outline" onClick={() => setFilters(emptyFilters)}>Clear Filters</button>}
            </div>
            {catalog.error && !form && <p className="error" role="alert">Unable to load expense categories. <button type="button" className="btn outline" onClick={refreshCatalog}>Retry categories</button></p>}
            {error ? <p className="error" role="alert">{error} <button type="button" className="btn outline" onClick={refresh}>Retry</button></p>
                : loading ? <p className="empty">Loading expenses…</p>
                : invalidRange ? <p className="error" role="alert">The end date must be on or after the start date.</p>
                : rows.length ? <div className="tablewrap"><table className="expense-table">
                    <thead><tr>{['ID', 'Category', 'Description', 'Payee', 'Amount (PHP)', 'Date', 'Receipt', 'Actions']
                        .map(label => <th key={label} scope="col">{label}</th>)}</tr></thead>
                    <tbody>{rows.map(row => <tr key={row.id}>
                        <td>#{row.id}</td><td>{row.category_name}</td><td>{row.description || '—'}
                            {row.recurring_id && <small className="expense-recurring-label">Recurring · due {formatPaymentDate(row.recurring_due_date)}</small>}</td><td>{row.payee}</td>
                        <td>{paymentPeso(paymentCents(row.amount))}</td><td>{formatPaymentDate(row.transaction_date)}</td>
                        <td>{row.has_receipt ? 'Attached' : row.receipt_name ? 'Legacy reference' : '—'}</td>
                        <td><div className="actions">
                            <button type="button" className="btn outline" onClick={() => { setDetail(row.id); setPreview(false); }}>View</button>
                            {row.has_receipt && <button type="button" className="btn outline" onClick={() => { setDetail(row.id); setPreview(true); }}>View Receipt</button>}
                            {writable && <button type="button" className="btn outline" onClick={() => openForm(row)}>Edit</button>}
                            {user.role === 'OWNER' && !row.recurring_id && <button type="button" className="btn danger" disabled={busy} onClick={() => {
                                if (window.confirm(`Delete expense #${row.id}? This will be recorded in the audit log.`)) perform(async () => {
                                    await api(`${expensePath}/${row.id}`, { method: 'DELETE' });
                                    setNotice('Expense deleted.');
                                    refresh();
                                });
                            }}>Delete</button>}
                        </div></td>
                    </tr>)}</tbody>
                </table></div> : <div className="empty expense-empty">
                    <h3>{records.length ? 'No matching expenses' : 'No expenses recorded yet'}</h3>
                    <p>{records.length ? 'Try changing your search or clearing the selected filters.' : 'Start tracking clinic spending by recording your first expense.'}</p>
                    {!records.length && writable && <button type="button" className="btn" onClick={() => openForm()}>Record Expense</button>}
                </div>}
        </section>
        {form && <Modal title={categoryName !== null ? 'Add Expense Category' : form.id ? 'Edit Expense' : 'Record Expense'} close={closeForm} className="expense-modal">
            {categoryName !== null ? <form className="finance-overlay" onSubmit={saveCategory}>
                {formError && <p className="error" role="alert">{formError}</p>}
                <label className="field">Category Name *<input value={categoryName} required maxLength={255} disabled={busy}
                    onChange={event => setCategoryName(event.target.value)}/></label>
                <div className="formactions"><button type="button" className="btn outline" onClick={closeForm} disabled={busy}>Cancel</button>
                    <button type="submit" className="btn" disabled={busy}>{busy ? 'Saving…' : 'Save Category'}</button></div>
            </form> : <ExpenseForm form={form} categories={categories} keepCategoryId={form.originalCategoryId}
                categoryLoading={catalog.loading && !catalog.data[categoryPath]} categoryError={categoryError}
                refreshCategories={canViewCategories ? refreshCatalog : null} addCategory={canAddCategory ? () => { setFormError(''); setCategoryName(''); } : null}
                receipt={receipt} setReceipt={setReceipt} removeReceipt={removeReceipt} setRemoveReceipt={setRemoveReceipt}
                busy={busy} error={formError} update={(key, value) => setForm(current => ({ ...current, [key]: value }))}
                close={closeForm} save={saveExpense}/>}
        </Modal>}
        {detail && <ExpenseDetails key={detail} expenseId={detail} preview={preview} setPreview={setPreview} close={() => setDetail(null)}/>}
    </>;
}
