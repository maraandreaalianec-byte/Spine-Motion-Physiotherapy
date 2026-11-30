import React, { useEffect, useMemo, useRef, useState } from 'react';
import { Link } from 'react-router-dom';
import { ExpenseCategoryPicker } from '../components/ExpenseForm';
import { Heading, Modal, Status, useData } from '../components/Common';
import ExpenseDetails from '../components/ExpenseDetails';
import { api, today } from '../services/api';
import { canView, canWrite } from '../services/permissions';
import { formatPaymentDate, paymentCents, paymentDecimal, paymentPeso } from '../services/paymentForm';
import { formatExpenseAmountInput, parseExpenseAmount } from '../services/expenseAmount';
import {
    estimatedMonthlyCents, filterRecurringSchedules, recurringFrequencies, recurringStatus, unpaidOccurrenceDates,
} from '../services/recurringSchedule';
import { expenseCategoryStatus, isExpenseCategoryAvailable } from '../services/expenseCategoryStatus';

const recurringPath = '/records/recurring';
const expensesPath = '/records/expenses';
const categoriesPath = '/records/categories';
const pageSize = 10;
const invalidRecurringAmountMessage = 'Please enter a valid recurring expense amount greater than ₱0.00.';

const initialForm = () => ({
    category_id: '',
    description: '',
    amount: '',
    next_due: today(),
    frequency: 'Monthly',
    active: true,
    end_date: '',
    payee: '',
    notes: '',
});

export default function RecurringExpenses({ user }) {
    const writable = canWrite(user, 'recurring');
    const canRecord = writable && canWrite(user, 'expenses');
    const canViewExpenses = canView(user, 'expenses');
    const canViewCategories = canView(user, 'categories');
    const paths = [recurringPath, ...(canViewExpenses ? [expensesPath] : []),
        ...(canViewCategories ? [categoriesPath] : [])];
    const { data, error, loading, refresh } = useData(paths);
    const [query, setQuery] = useState('');
    const [statusFilter, setStatusFilter] = useState('All statuses');
    const [categoryFilter, setCategoryFilter] = useState('');
    const [frequencyFilter, setFrequencyFilter] = useState('');
    const [dueDate, setDueDate] = useState('');
    const [page, setPage] = useState(1);
    const [form, setForm] = useState(null);
    const [selected, setSelected] = useState(null);
    const [expenseDetail, setExpenseDetail] = useState(null);
    const [expensePreview, setExpensePreview] = useState(false);
    const [errorMessage, setErrorMessage] = useState('');
    const [notice, setNotice] = useState('');
    const [busy, setBusy] = useState(false);
    const [amountTouched, setAmountTouched] = useState(false);
    const inFlight = useRef(false);
    const schedules = data[recurringPath] || [];
    const expenses = data[expensesPath] || [];
    const categories = data[categoriesPath] || [];
    const clinicToday = today();
    const amountCents = form ? parseExpenseAmount(form.amount) : null;
    const amountInvalid = amountCents == null || amountCents <= 0n;
    const amountError = form && ((amountTouched && amountInvalid)
        || errorMessage === invalidRecurringAmountMessage) ? invalidRecurringAmountMessage : '';
    const formError = errorMessage === invalidRecurringAmountMessage ? '' : errorMessage;
    const statusFor = schedule => recurringStatus(schedule, clinicToday);
    const visible = useMemo(() => filterRecurringSchedules(schedules, {
        today: clinicToday, statusFilter, query, categoryFilter, frequencyFilter, dueDate,
    }), [schedules, statusFilter, query, categoryFilter, frequencyFilter, dueDate, clinicToday]);
    useEffect(() => {
        setPage(current => Math.min(current, Math.max(1, Math.ceil(visible.length / pageSize))));
    }, [visible.length]);

    const dueSoonCount = schedules.filter(schedule => statusFor(schedule) === 'Due Soon').length;
    const activeSchedules = schedules.filter(schedule => schedule.active !== false && schedule.archived !== true
        && statusFor(schedule) !== 'Ended');
    const hasActiveFilters = Boolean(query || statusFilter !== 'All statuses' || categoryFilter || frequencyFilter || dueDate);
    const monthlyEstimate = activeSchedules.reduce((total, schedule) => total + estimatedMonthlyCents(schedule), 0n);
    const pageCount = Math.max(1, Math.ceil(visible.length / pageSize));
    const pageRows = visible.slice((page - 1) * pageSize, page * pageSize);

    function clearFilters() {
        setQuery('');
        setStatusFilter('All statuses');
        setCategoryFilter('');
        setFrequencyFilter('');
        setDueDate('');
        setPage(1);
    }

    function startForm(schedule = null) {
        setErrorMessage('');
        setNotice('');
        setAmountTouched(false);
        setForm(schedule ? {
            id: schedule.id,
            category_id: String(schedule.category_id),
            originalCategoryId: String(schedule.category_id),
            category_name: schedule.category_name ?? '',
            description: schedule.description ?? '',
            amount: String(schedule.amount ?? ''),
            next_due: schedule.next_due ?? '',
            frequency: schedule.frequency ?? 'Monthly',
            active: schedule.active !== false,
            end_date: schedule.end_date ?? '',
            payee: schedule.payee ?? '',
            notes: schedule.notes ?? '',
        } : initialForm());
    }

    function closeForm() {
        if (!inFlight.current) setForm(null);
    }

    async function perform(action, successMessage) {
        if (inFlight.current) return;
        inFlight.current = true;
        setBusy(true);
        setErrorMessage('');
        setNotice('');
        try {
            await action();
            if (successMessage) setNotice(successMessage);
            refresh();
        } catch (failure) {
            setErrorMessage(failure.message);
        } finally {
            inFlight.current = false;
            setBusy(false);
        }
    }

    async function saveSchedule(event) {
        setAmountTouched(true);
        event.preventDefault();
        if (!form) return;
        const amount = parseExpenseAmount(form.amount);
        const unchangedCategory = form.id && String(form.category_id) === form.originalCategoryId;
        if (!form.category_id || (!unchangedCategory && !categories.some(category => String(category.id) === String(form.category_id)
            && isExpenseCategoryAvailable(category)))) {
            setErrorMessage('Select an active expense category.');
            return;
        }
        if (amount == null || amount <= 0n) {
            setErrorMessage(invalidRecurringAmountMessage);
            return;
        }
        if (!form.next_due || !form.frequency) {
            setErrorMessage('Enter a next due date and recurrence frequency.');
            return;
        }
        if (form.end_date && form.end_date < form.next_due && !form.id) {
            setErrorMessage('The end date cannot be earlier than the first scheduled occurrence.');
            return;
        }
        const values = {
            category_id: form.category_id,
            description: form.description.trim(),
            amount: paymentDecimal(amount),
            next_due: form.next_due,
            frequency: form.frequency,
            active: form.active,
            end_date: form.end_date || null,
            payee: form.payee.trim(),
            notes: form.notes.trim(),
        };
        if (!values.description) {
            setErrorMessage('Enter a schedule description.');
            return;
        }
        await perform(async () => {
            await api(recurringPath + (form.id ? '/' + form.id : ''), {
                method: form.id ? 'PUT' : 'POST',
                body: JSON.stringify(values),
            });
            setForm(null);
        }, form.id ? 'Recurring expense updated successfully.' : 'Recurring expense added successfully.');
    }

    function changeStatus(schedule) {
        const resume = schedule.active === false && schedule.archived !== true;
        const message = resume ? 'Recurring schedule resumed.' : 'Recurring schedule paused.';
        perform(async () => {
            await api(`${recurringPath}/${schedule.id}`, {
                method: 'PUT',
                body: JSON.stringify({ active: resume }),
            });
            setSelected(null);
        }, message);
    }

    function archiveSchedule(schedule) {
        if (!window.confirm(`Archive "${schedule.description}"? The schedule and its expense history will be retained.`)) return;
        perform(async () => {
            await api(`${recurringPath}/${schedule.id}`, {
                method: 'PUT',
                body: JSON.stringify({ archived: true }),
            });
            setSelected(null);
        }, 'Recurring schedule archived.');
    }

    function removeSchedule(schedule) {
        if (!window.confirm(`Delete “${schedule.description}”? This schedule has no recorded expense history.`)) return;
        perform(async () => {
            await api(`${recurringPath}/${schedule.id}`, { method: 'DELETE' });
            setSelected(null);
        }, 'Recurring schedule deleted.');
    }

    const scheduleHistory = schedule => expenses
        .filter(expense => String(expense.recurring_id) === String(schedule.id))
        .sort((left, right) => String(right.recurring_due_date || right.transaction_date)
            .localeCompare(String(left.recurring_due_date || left.transaction_date)));

    return <>
        <main className="recurring-page">
            <Heading title="Recurring expenses" description="Plan regular clinic costs, review upcoming obligations, and keep each payment linked to its schedule.">
                <div className="recurring-heading-actions">
                    {canViewExpenses && <Link className="btn outline" to="/expenses">Expenses</Link>}
                    {canViewCategories && <Link className="btn outline" to="/categories">Categories</Link>}
                    {writable && <button className="btn" type="button" onClick={() => startForm()}>+ Add Recurring Expense</button>}
                </div>
            </Heading>
            {notice && <p className="notice" role="status">{notice}</p>}
            {errorMessage && !form && <p className="error" role="alert">{errorMessage}</p>}
            {loading ? <p className="empty">Loading recurring schedules…</p>
                : error ? <div className="error recurring-load-error" role="alert">
                    <p>{error}</p><button className="btn outline" type="button" onClick={refresh}>Retry</button>
                </div> : <>
                    <section className="stats recurring-stats" aria-label="Recurring expense overview">
                        <article className="recurring-stat"><span>Monthly estimated cost</span>
                            <strong>{paymentPeso(monthlyEstimate)}</strong><small>Active schedules, frequency-adjusted</small></article>
                        <article className="recurring-stat"><span>Active recurring expenses</span>
                            <strong>{activeSchedules.length}</strong><small>Available schedules, excluding ended</small></article>
                        <article className="recurring-stat"><span>Due within 7 days</span>
                            <strong>{dueSoonCount}</strong><small>Includes due today; excludes overdue</small></article>
                    </section>
                    <section className="card recurring-workspace">
                        <div className="toolbar recurring-filters">
                            <input aria-label="Search recurring schedules" placeholder="Search description, payee, or category"
                                value={query} onChange={event => { setQuery(event.target.value); setPage(1); }}/>
                            <select aria-label="Filter by schedule status" value={statusFilter}
                                onChange={event => { setStatusFilter(event.target.value); setPage(1); }}>
                                {['All statuses', 'Active', 'Overdue', 'Due Soon', 'Upcoming', 'Inactive', 'Ended', 'Archived']
                                    .map(status => <option key={status}>{status}</option>)}
                            </select>
                            <select aria-label="Filter by category" value={categoryFilter}
                                onChange={event => { setCategoryFilter(event.target.value); setPage(1); }}>
                                <option value="">All categories</option>
                                {categories.map(category => <option key={category.id} value={category.id}>
                                    {category.name}{expenseCategoryStatus(category) !== 'Active'
                                        ? ` (${expenseCategoryStatus(category)})` : ''}
                                </option>)}
                            </select>
                            <select aria-label="Filter by frequency" value={frequencyFilter}
                                onChange={event => { setFrequencyFilter(event.target.value); setPage(1); }}>
                                <option value="">All frequencies</option>
                                {recurringFrequencies.map(frequency => <option key={frequency}>{frequency}</option>)}
                            </select>
                            <div className="recurring-date-filter">
                                <label htmlFor="recurring-date-due">Date Due</label>
                                <div className="recurring-date-control">
                                    <input id="recurring-date-due" aria-label="Date Due" type="date" value={dueDate}
                                        onChange={event => { setDueDate(event.target.value); setPage(1); }}/>
                                    <span className="recurring-date-display" aria-hidden="true">
                                        {dueDate ? formatPaymentDate(dueDate) : 'All dates'}
                                    </span>
                                    {dueDate && <button className="recurring-date-clear" type="button"
                                        aria-label="Clear Date Due" title="Clear Date Due"
                                        onClick={() => { setDueDate(''); setPage(1); }}>×</button>}
                                </div>
                            </div>
                            <div className={`recurring-clear-filters-slot${hasActiveFilters ? ' is-visible' : ''}`}>
                                <button className="btn outline" type="button" onClick={clearFilters}
                                    disabled={!hasActiveFilters} aria-hidden={!hasActiveFilters}
                                    tabIndex={hasActiveFilters ? 0 : -1}>Clear filters</button>
                            </div>
                        </div>
                        {pageRows.length ? <>
                                <div className="tablewrap">
                                    <table className="recurring-table">
                                        <thead><tr>
                                            <th scope="col">Expense name</th><th scope="col">Category</th>
                                            <th scope="col" className="recurring-amount">Amount (PHP)</th>
                                            <th scope="col">Next due date</th><th scope="col">Frequency</th><th scope="col">Status</th>
                                            <th scope="col">Actions</th>
                                        </tr></thead>
                                        <tbody>{pageRows.map(schedule => {
                                            const status = statusFor(schedule);
                                            const hasHistory = expenses.some(expense => String(expense.recurring_id) === String(schedule.id));
                                            const dueDates = canRecord ? unpaidOccurrenceDates(schedule, expenses, clinicToday) : [];
                                            return <tr key={schedule.id}>
                                                <td><button className="recurring-name" type="button" onClick={() => { setSelected(schedule); setErrorMessage(''); }}>
                                                    {schedule.description}
                                                </button><small>#{schedule.id}{schedule.payee ? ` · ${schedule.payee}` : ''}</small></td>
                                                <td>{schedule.category_name || '—'}</td>
                                                <td className="recurring-amount">{paymentPeso(paymentCents(schedule.amount))}</td>
                                                <td>{formatPaymentDate(schedule.next_due)}</td><td>{schedule.frequency}</td>
                                                <td><Status value={status}/></td>
                                                <td><div className="actions recurring-row-actions">
                                                    <button type="button" className="btn outline" onClick={() => { setSelected(schedule); setErrorMessage(''); }}>Details</button>
                                                    {dueDates.length > 0 && <Link className="btn outline" to="/expenses"
                                                        state={{ expenseOccurrence: { ...schedule, next_due: dueDates[0] } }}>
                                                        Record due
                                                    </Link>}
                                                    {writable && schedule.archived !== true && <>
                                                        <button type="button" className="btn outline" disabled={busy}
                                                            onClick={() => startForm(schedule)}>Edit</button>
                                                        <button type="button" className="btn outline" disabled={busy}
                                                            onClick={() => changeStatus(schedule)}>
                                                            {schedule.active === false ? 'Resume' : 'Pause'}
                                                        </button>
                                                        <button type="button" className="btn outline" disabled={busy}
                                                            onClick={() => archiveSchedule(schedule)}>Archive</button>
                                                    </>}
                                                    {user.role === 'OWNER' && !hasHistory && <button type="button" className="btn danger" disabled={busy}
                                                        onClick={() => removeSchedule(schedule)}>Delete</button>}
                                                </div></td>
                                            </tr>;
                                        })}</tbody>
                                    </table>
                                </div>
                                <div className="recurring-pagination" aria-label="Schedule pages">
                                    <span>Showing {(page - 1) * pageSize + 1}–{Math.min(page * pageSize, visible.length)} of {visible.length}</span>
                                    <div><button className="btn outline" type="button" disabled={page <= 1}
                                        onClick={() => setPage(current => Math.max(1, current - 1))}>Previous</button>
                                        <span>Page {page} of {pageCount}</span>
                                        <button className="btn outline" type="button" disabled={page >= pageCount}
                                            onClick={() => setPage(current => Math.min(pageCount, current + 1))}>Next</button></div>
                                </div>
                            </> : <div className="empty recurring-empty">
                                <h3>{schedules.length ? 'No matching recurring expenses found.' : 'No recurring expenses recorded yet.'}</h3>
                                <p>{schedules.length ? 'Adjust the search or filters to see other schedules.'
                                    : 'Manage regularly scheduled clinic expenses in one place.'}</p>
                            </div>}
                    </section>
                </>}
        </main>
        {form && <Modal title={form.id ? 'Edit Recurring Expense' : 'Add Recurring Expense'}
            close={closeForm} className="expense-modal recurring-modal">
            <form className="finance-overlay recurring-form" onSubmit={saveSchedule}>
                <p className="muted recurring-form-intro">
                    {form.id
                        ? 'Update the details for this regularly scheduled clinic expense.'
                        : 'Set up a regularly scheduled clinic expense.'}
                </p>
                <div className="formgrid">
                    <label className="field recurring-expense-name-field">Expense Name *
                        <input required maxLength={255} value={form.description} disabled={busy}
                            onChange={event => setForm(current => ({ ...current, description: event.target.value }))}/>
                    </label>
                    <div className="expense-category-field recurring-category-field">
                        {canViewCategories ? <ExpenseCategoryPicker categories={categories} value={form.category_id}
                            keepCategoryId={form.originalCategoryId} loading={loading && !data[categoriesPath]}
                            error={error && !data[categoriesPath] ? 'Unable to load categories.' : ''}
                            disabled={busy}
                            onSelect={value => setForm(current => ({ ...current, category_id: value }))}/>
                            : <label className="field">Category<input value={form.category_name || 'Current category'}
                                disabled readOnly/></label>}
                    </div>
                    <label className="field recurring-amount-field">Amount (PHP) *
                        <div className="income-amount-input"><span aria-hidden="true">₱</span><input
                            type="text" inputMode="decimal" autoComplete="off" maxLength={20} placeholder="0.00"
                            aria-required="true" aria-invalid={String(amountTouched && amountInvalid)}
                            aria-describedby="recurring-amount-help recurring-amount-error"
                            value={form.amount} disabled={busy}
                            onChange={event => {
                                setForm(current => ({ ...current, amount: event.target.value }));
                                if (errorMessage === invalidRecurringAmountMessage) setErrorMessage('');
                            }}
                            onFocus={() => {
                                setAmountTouched(false);
                                if (errorMessage === invalidRecurringAmountMessage) setErrorMessage('');
                            }}
                            onBlur={event => {
                                setAmountTouched(true);
                                setForm(current => ({ ...current, amount: formatExpenseAmountInput(event.target.value) }));
                            }}/></div>
                        <div className="recurring-field-support">
                            <small id="recurring-amount-help" className="muted">Amount payable per occurrence.</small>
                            <small id="recurring-amount-error"
                                className={amountError ? 'expense-amount-feedback is-error' : 'expense-amount-feedback'}
                                role={amountError ? 'alert' : undefined}
                                aria-live="polite">{amountError || '\u00a0'}</small>
                        </div>
                    </label>
                    <label className="field recurring-frequency-field">Frequency *
                        <select aria-describedby="recurring-frequency-help" required value={form.frequency} disabled={busy}
                            onChange={event => setForm(current => ({ ...current, frequency: event.target.value }))}>
                            {recurringFrequencies.map(frequency => <option key={frequency}>{frequency}</option>)}
                        </select>
                        <div className="recurring-field-support">
                            <small id="recurring-frequency-help" className="muted">How often the expense is due.</small>
                            <small className="expense-amount-feedback" aria-hidden="true">&nbsp;</small>
                        </div>
                    </label>
                    <label className="field recurring-due-field">Date Due *
                        <div className="recurring-date-control">
                            <input aria-label="Date Due" type="date" required value={form.next_due}
                                disabled={busy || Boolean(form.id && form.next_due <= clinicToday)}
                                onChange={event => setForm(current => ({ ...current, next_due: event.target.value }))}/>
                            <span className="recurring-date-display" aria-hidden="true">
                                {form.next_due ? formatPaymentDate(form.next_due) : 'Select a date'}
                            </span>
                        </div>
                        {form.id && form.next_due <= clinicToday && <small className="muted">Resolve the current occurrence before rescheduling.</small>}
                    </label>
                    <label className="field recurring-status-field">Status
                        <select value={form.active ? 'active' : 'inactive'} disabled={busy}
                            onChange={event => setForm(current => ({ ...current, active: event.target.value === 'active' }))}>
                            <option value="active">Active</option><option value="inactive">Inactive</option>
                        </select>
                    </label>
                    <label className="field recurring-payee-field">Payee / Supplier
                        <input maxLength={255} value={form.payee} disabled={busy}
                            onChange={event => setForm(current => ({ ...current, payee: event.target.value }))}/>
                    </label>
                    <label className="field recurring-notes-field">Notes (Optional)
                        <textarea rows={3} value={form.notes} disabled={busy}
                            onChange={event => setForm(current => ({ ...current, notes: event.target.value }))}/>
                    </label>
                </div>
                <p className={formError ? 'error expense-form-error' : 'expense-form-error'}
                    role={formError ? 'alert' : undefined} aria-live="polite">{formError || '\u00a0'}</p>
                <div className="formactions">
                    <button className="btn outline" type="button" disabled={busy} onClick={closeForm}>Cancel</button>
                    <button className="btn" type="submit" disabled={busy || (!canViewCategories && !form.id)}>
                        {busy ? 'Saving…' : form.id ? 'Save Changes' : 'Save Recurring Expense'}
                    </button>
                </div>
            </form>
        </Modal>}
        {selected && <Modal title="Recurring schedule details" close={() => setSelected(null)} className="recurring-details-modal">
            {errorMessage && <p className="error" role="alert">{errorMessage}</p>}
            <div className="recurring-detail-heading">
                <div><h3>{selected.description}</h3><p className="muted">{selected.category_name} · {selected.frequency}</p></div>
                <Status value={statusFor(selected)}/>
            </div>
            <dl className="recurring-detail-grid">
                <div><dt>Amount</dt><dd>{paymentPeso(paymentCents(selected.amount))}</dd></div>
                <div><dt>Next due</dt><dd>{formatPaymentDate(selected.next_due)}</dd></div>
                <div><dt>Payee / supplier</dt><dd>{selected.payee || '—'}</dd></div>
                <div><dt>End date</dt><dd>{formatPaymentDate(selected.end_date)}</dd></div>
                {selected.notes && <div className="recurring-detail-notes"><dt>Notes</dt><dd>{selected.notes}</dd></div>}
            </dl>
            <section className="recurring-history">
                <div className="pagehead"><h3>Payment history</h3><span>{canViewExpenses ? scheduleHistory(selected).length : 'Restricted'}</span></div>
                {!canViewExpenses ? <p className="muted">Your account does not have permission to view expense transactions.</p>
                    : scheduleHistory(selected).length ? <div className="tablewrap"><table>
                        <thead><tr><th scope="col">Occurrence</th><th scope="col">Paid on</th><th scope="col">Amount</th><th scope="col">Method</th><th scope="col">Details</th></tr></thead>
                        <tbody>{scheduleHistory(selected).map(expense => <tr key={expense.id}>
                            <td>{formatPaymentDate(expense.recurring_due_date)}</td>
                            <td>{formatPaymentDate(expense.transaction_date)}</td>
                            <td>{paymentPeso(paymentCents(expense.amount))}</td>
                            <td>{expense.payment_method || '—'}</td>
                            <td><button className="btn outline" type="button" onClick={() => {
                                setExpensePreview(false);
                                setExpenseDetail(expense.id);
                            }}>View</button></td>
                        </tr>)}</tbody>
                    </table></div> : <p className="empty">No payments have been recorded for this schedule.</p>}
            </section>
            <div className="formactions">
                <button className="btn outline" type="button" onClick={() => setSelected(null)}>Close</button>
                {writable && selected.archived !== true && <>
                    <button className="btn outline" type="button" disabled={busy} onClick={() => { setSelected(null); startForm(selected); }}>Edit schedule</button>
                    <button className="btn outline" type="button" disabled={busy} onClick={() => changeStatus(selected)}>
                        {selected.active === false ? 'Resume schedule' : 'Pause schedule'}
                    </button>
                    <button className="btn outline" type="button" disabled={busy} onClick={() => archiveSchedule(selected)}>Archive</button>
                </>}
            </div>
        </Modal>}
        {expenseDetail && <ExpenseDetails key={expenseDetail} expenseId={expenseDetail} preview={expensePreview}
            setPreview={setExpensePreview} close={() => setExpenseDetail(null)}/>}
    </>;
}
