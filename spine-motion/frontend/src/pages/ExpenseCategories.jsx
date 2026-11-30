import React, { useEffect, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import { Link } from 'react-router-dom';
import { Heading, Modal, Status, useData } from '../components/Common';
import { api } from '../services/api';
import { paymentCents, paymentPeso } from '../services/paymentForm';
import { expenseCategoryStatus, expenseCategoryStatuses } from '../services/expenseCategoryStatus';
import { canView, canViewReports, canWrite } from '../services/permissions';

const categoriesPath = '/records/categories';

export default function ExpenseCategories({ user }) {
    const writable = canWrite(user, 'categories');
    const owner = user.role === 'OWNER';
    const canViewExpenses = canView(user, 'expenses');
    const canViewRecurring = canView(user, 'recurring');
    const paths = [
        categoriesPath,
        ...(canViewExpenses ? ['/records/expenses'] : []),
        ...(canViewRecurring ? ['/records/recurring'] : []),
    ];
    const { data, error, loading, refresh } = useData(paths);
    const [query, setQuery] = useState('');
    const [filter, setFilter] = useState('all');
    const [form, setForm] = useState(null);
    const [viewTarget, setViewTarget] = useState(null);
    const [openMenuId, setOpenMenuId] = useState(null);
    const [menuPosition, setMenuPosition] = useState(null);
    const [deleteTarget, setDeleteTarget] = useState(null);
    const [formError, setFormError] = useState('');
    const [actionError, setActionError] = useState('');
    const [notice, setNotice] = useState('');
    const [busy, setBusy] = useState(false);
    const inFlight = useRef(false);
    const menuRef = useRef(null);
    const menuTriggerRef = useRef(null);
    const categories = data[categoriesPath] || [];
    const expenses = data['/records/expenses'] || [];
    const recurring = data['/records/recurring'] || [];
    const openCategory = categories.find(category => category.id === openMenuId);

    function closeCategoryMenu(returnFocus = false) {
        setOpenMenuId(null);
        setMenuPosition(null);
        if (returnFocus) menuTriggerRef.current?.focus();
    }

    function toggleCategoryMenu(category, event) {
        if (openMenuId === category.id) {
            closeCategoryMenu();
            return;
        }
        const bounds = event.currentTarget.getBoundingClientRect();
        const menuWidth = 160;
        const menuHeight = owner ? 126 : 90;
        const left = Math.max(8, Math.min(bounds.right - menuWidth, window.innerWidth - menuWidth - 8));
        const top = bounds.bottom + menuHeight + 8 <= window.innerHeight
            ? bounds.bottom + 4 : Math.max(8, bounds.top - menuHeight - 4);
        setMenuPosition({ top, left });
        setOpenMenuId(category.id);
    }

    useEffect(() => {
        if (openMenuId == null) return undefined;
        const handlePointerDown = event => {
            if (menuRef.current?.contains(event.target) || menuTriggerRef.current?.contains(event.target)) return;
            closeCategoryMenu();
        };
        const handleKeyDown = event => {
            if (event.key === 'Escape') closeCategoryMenu(true);
        };
        const closeOnScrollOrResize = () => closeCategoryMenu();
        document.addEventListener('pointerdown', handlePointerDown);
        document.addEventListener('keydown', handleKeyDown);
        window.addEventListener('scroll', closeOnScrollOrResize, true);
        window.addEventListener('resize', closeOnScrollOrResize);
        menuRef.current?.querySelector('[role="menuitem"]')?.focus();
        return () => {
            document.removeEventListener('pointerdown', handlePointerDown);
            document.removeEventListener('keydown', handleKeyDown);
            window.removeEventListener('scroll', closeOnScrollOrResize, true);
            window.removeEventListener('resize', closeOnScrollOrResize);
        };
    }, [openMenuId]);

    const usage = new Map();
    for (const category of categories) {
        usage.set(String(category.id), { expenseCount: 0, expenseTotal: 0n, recurringCount: 0 });
    }
    for (const expense of expenses) {
        const totals = usage.get(String(expense.category_id));
        if (!totals) continue;
        totals.expenseCount += 1;
        totals.expenseTotal += paymentCents(expense.amount) ?? 0n;
    }
    for (const schedule of recurring) {
        const totals = usage.get(String(schedule.category_id));
        if (totals) totals.recurringCount += 1;
    }

    const activeCount = categories.filter(category => expenseCategoryStatus(category) === 'Active').length;
    const inactiveCount = categories.length - activeCount;
    const normalizedQuery = query.trim().toLowerCase();
    const rows = categories
        .filter(category => !normalizedQuery || category.name.toLowerCase().includes(normalizedQuery))
        .filter(category => filter === 'all' || expenseCategoryStatus(category) === filter)
        .sort((left, right) => left.name.localeCompare(right.name));

    function openForm(category = null) {
        setNotice('');
        setActionError('');
        setFormError('');
        setForm(category
            ? { id: category.id, name: category.name, status: expenseCategoryStatus(category) }
            : { name: '', status: 'Active' });
    }

    function closeForm() {
        if (!inFlight.current) setForm(null);
    }

    async function saveCategory(event) {
        event.preventDefault();
        if (inFlight.current || !form) return;
        const name = form.name.trim();
        if (!name) {
            setFormError('Enter a category name.');
            return;
        }
        if (!expenseCategoryStatuses.includes(form.status)) {
            setFormError('Choose a valid expense category status.');
            return;
        }
        inFlight.current = true;
        setBusy(true);
        setFormError('');
        try {
            await api(categoriesPath + (form.id ? '/' + form.id : ''), {
                method: form.id ? 'PUT' : 'POST',
                body: JSON.stringify({ name, status: form.status }),
            });
            setForm(null);
            setNotice(form.id ? 'Category updated.' : 'Category added.');
            refresh();
        } catch (failure) {
            setFormError(failure.message);
        } finally {
            inFlight.current = false;
            setBusy(false);
        }
    }

    async function toggleCategory(category) {
        if (inFlight.current) return;
        const status = expenseCategoryStatus(category) === 'Active' ? 'Inactive' : 'Active';
        inFlight.current = true;
        setBusy(true);
        setActionError('');
        setNotice('');
        try {
            await api(`${categoriesPath}/${category.id}`, {
                method: 'PUT',
                body: JSON.stringify({ status }),
            });
            setNotice(status === 'Active' ? 'Category activated.' : 'Category deactivated.');
            refresh();
        } catch (failure) {
            setActionError(failure.message);
        } finally {
            inFlight.current = false;
            setBusy(false);
        }
    }

    async function deleteCategory() {
        if (inFlight.current || !deleteTarget) return;
        inFlight.current = true;
        setBusy(true);
        setActionError('');
        try {
            await api(`${categoriesPath}/${deleteTarget.id}`, { method: 'DELETE' });
            setNotice('Category deleted.');
            setDeleteTarget(null);
            refresh();
        } catch (failure) {
            setActionError(failure.message);
        } finally {
            inFlight.current = false;
            setBusy(false);
        }
    }

    return <div className="expense-categories-page">
        <Heading title="Expense categories" description="Keep clinic spending organized across expenses, recurring schedules, and financial reports.">
            {writable && <button className="btn category-primary" type="button" onClick={() => openForm()}>+ Add category</button>}
        </Heading>
        <nav className="category-shortcuts" aria-label="Finance shortcuts">
            {canViewExpenses && <Link to="/expenses">Expenses</Link>}
            {canViewRecurring && <Link to="/recurring">Recurring expenses</Link>}
            {canViewReports(user) && <Link to="/reports">Financial reports</Link>}
        </nav>
        {notice && <p className="notice" role="status">{notice}</p>}
        {actionError && <p className="error" role="alert">{actionError}</p>}
        {!error && !loading && <section className="category-summary" aria-label="Category summary">
            <article className="category-stat">
                <span>Total categories</span><strong>{categories.length}</strong><small>Across the clinic</small>
            </article>
            <article className="category-stat">
                <span>Active categories</span><strong>{activeCount}</strong><small>Available for new expenses</small>
            </article>
            <article className="category-stat">
                <span>Inactive categories</span><strong>{inactiveCount}</strong><small>Kept for financial history</small>
            </article>
        </section>}
        <section className="card category-list">
            <div className="category-list-heading">
                <div><h2>Category list</h2><p className="muted">Names and status stay consistent across clinic finance records.</p></div>
                <span className="category-result-count">{rows.length} of {categories.length}</span>
            </div>
            <div className="toolbar category-filters">
                <input aria-label="Search categories" placeholder="Search category names" value={query}
                    onChange={event => setQuery(event.target.value)}/>
                <select aria-label="Filter categories" value={filter} onChange={event => setFilter(event.target.value)}>
                    <option value="all">All statuses</option>
                    {expenseCategoryStatuses.map(status => <option key={status} value={status}>{status}</option>)}
                </select>
            </div>
            {error ? <div className="category-load-error" role="alert">
                <p>Unable to load expense categories or their finance summaries.</p>
                <p className="muted">{error}</p>
                <button type="button" className="btn outline" onClick={refresh}>Retry</button>
            </div> : loading ? <p className="empty">Loading expense categories…</p>
                : rows.length ? <div className="tablewrap category-table-wrap">
                    <table className="category-table">
                        <thead><tr>
                            <th scope="col">Category</th><th scope="col">Status</th>
                            <th scope="col">Expense activity</th><th scope="col">Recurring schedules</th>
                            <th scope="col">Actions</th>
                        </tr></thead>
                        <tbody>{rows.map(category => {
                            const totals = usage.get(String(category.id));
                            return <tr key={category.id}>
                                <td><strong className="category-name">{category.name}</strong></td>
                                <td><Status value={expenseCategoryStatus(category)}/></td>
                                <td>{canViewExpenses ? <span className="category-activity">
                                    <strong>{totals.expenseCount}</strong>
                                    <small>{paymentPeso(totals.expenseTotal)} recorded</small>
                                </span> : '—'}</td>
                                <td>{canViewRecurring ? totals.recurringCount : '—'}</td>
                                <td><div className="actions category-actions">
                                    <button type="button" className="btn outline" aria-label={`View ${category.name}`}
                                        onClick={() => setViewTarget(category)}>View</button>
                                    {(writable || owner) && <div className="category-action-menu">
                                        <button type="button" className="category-menu-trigger"
                                            aria-label={`More actions for ${category.name}`} aria-haspopup="menu"
                                            title="More category actions" aria-expanded={String(openMenuId === category.id)}
                                            aria-controls={openMenuId === category.id ? `category-menu-${category.id}` : undefined}
                                            ref={openMenuId === category.id ? menuTriggerRef : null} disabled={busy}
                                            onClick={event => toggleCategoryMenu(category, event)}>
                                            <span aria-hidden="true">⋯</span>
                                        </button>
                                    </div>}
                                </div></td>
                            </tr>;
                        })}</tbody>
                    </table>
                </div> : <div className="empty category-empty">
                    <h3>{categories.length ? 'No matching categories' : 'No expense categories yet'}</h3>
                    <p>{categories.length ? 'Try another search or status filter.' : 'Add a category to organize future clinic expenses.'}</p>
                    {!categories.length && writable && <button className="btn category-primary" type="button" onClick={() => openForm()}>
                        + Add category
                    </button>}
                </div>}
            <p className="category-history-note">Categories linked to expenses or recurring schedules are retained for financial history. Deactivate them instead of deleting.</p>
        </section>
        {openCategory && menuPosition && createPortal(<div id={`category-menu-${openCategory.id}`}
            ref={menuRef} className="category-menu-items category-menu-popover" role="menu"
            aria-label={`Actions for ${openCategory.name}`} style={{ top: menuPosition.top, left: menuPosition.left }}>
            {writable && <>
                <button type="button" role="menuitem" onClick={() => {
                    closeCategoryMenu();
                    openForm(openCategory);
                }}>Edit</button>
                <button type="button" role="menuitem" disabled={busy} onClick={() => {
                    closeCategoryMenu();
                    toggleCategory(openCategory);
                }}>{expenseCategoryStatus(openCategory) === 'Active' ? 'Deactivate' : 'Activate'}</button>
            </>}
            {owner && !(canViewExpenses && (usage.get(String(openCategory.id))?.expenseCount > 0)
                || canViewRecurring && (usage.get(String(openCategory.id))?.recurringCount > 0))
                && <button type="button" role="menuitem" className="danger-text" disabled={busy} onClick={() => {
                    closeCategoryMenu();
                    setActionError('');
                    setDeleteTarget(openCategory);
                }}>Delete</button>}
        </div>, document.body)}
        {viewTarget && <Modal title="Expense category details" close={() => setViewTarget(null)} className="category-modal">
            <div className="category-view-heading">
                <h3>{viewTarget.name}</h3>
                <Status value={expenseCategoryStatus(viewTarget)}/>
            </div>
            <dl className="category-view-details">
                {canViewExpenses && <>
                    <div><dt>Recorded expenses</dt><dd>{usage.get(String(viewTarget.id))?.expenseCount ?? 0}</dd></div>
                    <div><dt>Recorded spend</dt><dd>{paymentPeso(usage.get(String(viewTarget.id))?.expenseTotal ?? 0n)}</dd></div>
                </>}
                {canViewRecurring && <div><dt>Recurring schedules</dt><dd>{usage.get(String(viewTarget.id))?.recurringCount ?? 0}</dd></div>}
            </dl>
            <p className="muted category-modal-intro">Only Active categories can be selected for new expense transactions. Other statuses retain historical records.</p>
            <div className="formactions"><button type="button" className="btn outline" onClick={() => setViewTarget(null)}>Close</button></div>
        </Modal>}
        {form && <Modal title={form.id ? 'Edit expense category' : 'Add expense category'} close={closeForm} className="category-modal">
            <form onSubmit={saveCategory}>
                <p className="muted category-modal-intro">This name will be used in expense entry, recurring schedules, and financial reports.</p>
                {formError && <p className="error" role="alert">{formError}</p>}
                <label className="field category-name-field">Category name
                    <input autoFocus required maxLength={255} value={form.name} disabled={busy}
                        onChange={event => setForm(current => ({ ...current, name: event.target.value }))}/>
                </label>
                <label className="field category-status-field">Status
                    <select required value={form.status} disabled={busy}
                        onChange={event => setForm(current => ({ ...current, status: event.target.value }))}>
                        {expenseCategoryStatuses.map(status => <option key={status} value={status}>{status}</option>)}
                    </select>
                </label>
                <div className="formactions">
                    <button type="button" className="btn outline" onClick={closeForm} disabled={busy}>Cancel</button>
                    <button type="submit" className="btn category-primary" disabled={busy}>
                        {busy ? 'Saving…' : 'Save category'}
                    </button>
                </div>
            </form>
        </Modal>}
        {deleteTarget && <Modal title="Delete expense category" close={() => !busy && setDeleteTarget(null)} className="category-modal">
            <p>Delete <strong>{deleteTarget.name}</strong>?</p>
            <p className="muted category-modal-intro">This can only be removed when no expense or recurring schedule uses it.</p>
            {actionError && <p className="error" role="alert">{actionError}</p>}
            <div className="formactions">
                <button type="button" className="btn outline" disabled={busy} onClick={() => setDeleteTarget(null)}>Cancel</button>
                <button type="button" className="btn danger" disabled={busy} onClick={deleteCategory}>
                    {busy ? 'Deleting…' : 'Delete category'}
                </button>
            </div>
        </Modal>}
    </div>;
}
