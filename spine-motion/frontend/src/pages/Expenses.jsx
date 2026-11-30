import React, { useEffect, useRef, useState } from 'react';
import { Link, useLocation, useNavigate } from 'react-router-dom';
import { Heading, Modal, Stat, useData } from '../components/Common';
import ExpenseForm from '../components/ExpenseForm';
import ExpenseDetails from '../components/ExpenseDetails';
import { api, today } from '../services/api';
import { canView, canWrite } from '../services/permissions';
import { formatPaymentDate, paymentCents, paymentDecimal, paymentPeso } from '../services/paymentForm';
import { formatExpenseAmountInput, invalidExpenseAmountMessage, parseExpenseAmount } from '../services/expenseAmount';
import { filterExpenses } from '../services/expenseFilters';
import { sumCents } from '../services/financialReport';
import { expenseCategoryStatus, isExpenseCategoryAvailable } from '../services/expenseCategoryStatus';

const expensePath = '/records/expenses';
const categoryPath = '/records/categories';
const emptyFilters = { search: '', category: '', start: '', end: '' };

function ExpenseDateRangePicker({ start, end, onChange }) {
    const [open, setOpen] = useState(false);
    const [rangeError, setRangeError] = useState('');
    const pickerRef = useRef(null);
    const triggerRef = useRef(null);
    const selectedDate = start || end;
    const label = !selectedDate ? 'All Dates'
        : start && end && start !== end
            ? `${formatPaymentDate(start)} – ${formatPaymentDate(end)}`
            : formatPaymentDate(selectedDate);

    useEffect(() => {
        if (!open) return undefined;
        const handlePointerDown = event => {
            if (!pickerRef.current?.contains(event.target)) setOpen(false);
        };
        const handleKeyDown = event => {
            if (event.key === 'Escape') {
                setOpen(false);
                setRangeError('');
                triggerRef.current?.focus();
            }
        };
        document.addEventListener('pointerdown', handlePointerDown);
        document.addEventListener('keydown', handleKeyDown);
        return () => {
            document.removeEventListener('pointerdown', handlePointerDown);
            document.removeEventListener('keydown', handleKeyDown);
        };
    }, [open]);

    function updateRange(field, value) {
        const next = { start, end, [field]: value };
        if (next.start && next.end && next.start > next.end) {
            setRangeError('The start date must be on or before the end date.');
            return;
        }
        setRangeError('');
        onChange(next);
    }

    function closePicker() {
        setOpen(false);
        setRangeError('');
        triggerRef.current?.focus();
    }

    return <div className="expense-date-range" ref={pickerRef}>
        <button ref={triggerRef} type="button" className="expense-date-range-trigger"
            aria-label="Date range" aria-haspopup="dialog" aria-expanded={String(open)}
            onClick={() => { setOpen(value => !value); setRangeError(''); }}>
            <svg viewBox="0 0 24 24" aria-hidden="true">
                <rect x="3.5" y="5" width="17" height="15.5" rx="2"/>
                <path d="M7.5 3.5v3M16.5 3.5v3M3.5 9.5h17"/>
            </svg>
            <span>{label}</span>
            <span className="expense-date-range-chevron" aria-hidden="true">▾</span>
        </button>
        {open && <div className="expense-date-range-popover" role="dialog" aria-label="Select expense date range">
            <div className="expense-date-range-fields">
                <label className="field">Start date
                    <input type="date" aria-label="Start date" value={start} max={end || undefined}
                        onChange={event => updateRange('start', event.target.value)}/>
                </label>
                <label className="field">End date
                    <input type="date" aria-label="End date" value={end} min={start || undefined}
                        onChange={event => updateRange('end', event.target.value)}/>
                </label>
            </div>
            <small className={rangeError ? 'expense-date-range-error is-error' : 'expense-date-range-error'} aria-live="polite">
                {rangeError || '\u00a0'}
            </small>
            <div className="expense-date-range-actions">
                <button type="button" className="btn outline" disabled={!start && !end}
                    onClick={() => { onChange({ start: '', end: '' }); closePicker(); }}>
                    Clear range
                </button>
                <button type="button" className="btn" onClick={closePicker}>Done</button>
            </div>
        </div>}
    </div>;
}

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
    const invalidRange = filters.start && filters.end && filters.start > filters.end;
    const rows = filterExpenses(records, filters);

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
            const amountCents = parseExpenseAmount(amount);
            if (amountCents == null || amountCents <= 0n) throw new Error(invalidExpenseAmountMessage);
            const values = { category_id, description, payee, amount: paymentDecimal(amountCents), transaction_date, payment_method, reference_no, notes,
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
            setNotice(id ? 'Expense updated.' : 'Expense recorded successfully.');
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
            <div className="expense-heading-actions">
                {canViewCategories && <Link className="btn outline" to="/categories">Manage Categories</Link>}
                {writable && <button className="btn" type="button" aria-label="Record Expense" onClick={() => openForm()}>
                    + Record Expense
                </button>}
            </div>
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
                <input aria-label="Search expenses" placeholder="Search expenses..." value={filters.search}
                    onChange={event => setFilters(current => ({ ...current, search: event.target.value }))}/>
                <select aria-label="Expense category" value={filters.category}
                    onChange={event => setFilters(current => ({ ...current, category: event.target.value }))}>
                    <option value="">All Categories</option>
                    {categories.map(row => <option key={row.id} value={row.id}>{row.name}
                        {expenseCategoryStatus(row) !== 'Active' ? ` (${expenseCategoryStatus(row)})` : ''}</option>)}
                </select>
                <ExpenseDateRangePicker start={filters.start} end={filters.end}
                    onChange={range => setFilters(current => ({ ...current, ...range }))}/>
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
                    {!records.length && <svg viewBox="0 0 24 24" aria-hidden="true">
                        <path d="M4 5.5h15a1.5 1.5 0 0 1 1.5 1.5v11.5H4A2.5 2.5 0 0 1 1.5 16V8A2.5 2.5 0 0 1 4 5.5Z"/>
                        <path d="M2 8h18.5M15 12.5h3.5"/>
                    </svg>}
                    <h3>{records.length ? 'No matching expenses found.' : 'No expenses recorded yet.'}</h3>
                    <p>{records.length ? 'Try changing your search, category, or date range.' : 'Start tracking clinic spending by recording your first expense.'}</p>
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
                busy={busy} error={formError} update={(key, value) => {
                    setForm(current => ({ ...current, [key]: value }));
                    setFormError('');
                }}
                close={closeForm} save={saveExpense}/>}
        </Modal>}
        {detail && <ExpenseDetails key={detail} expenseId={detail} preview={preview} setPreview={setPreview} close={() => setDetail(null)}/>}
    </>;
}
