import React, { useEffect, useRef, useState } from 'react';
import SearchablePicker from './SearchablePicker';
import { FinanceField } from './FinanceFields';
import { formatPaymentDate, paymentMethodLabel, paymentPeso } from '../services/paymentForm';
import { formatExpenseAmountInput, invalidExpenseAmountMessage, parseExpenseAmount } from '../services/expenseAmount';
import { expenseCategoryStatus } from '../services/expenseCategoryStatus';
import modules from '../services/modules.json';

const methods = modules.expenses.fields.find(field => field.key === 'payment_method').ref.split(',');

export function ExpenseCategoryPicker({ categories, value, keepCategoryId, onSelect, loading, error, disabled }) {
    const items = categories.filter(category => expenseCategoryStatus(category) === 'Active'
        || String(category.id) === String(keepCategoryId));
    const selected = items.find(category => String(category.id) === String(value));
    return <SearchablePicker label="Category" required placeholder="Select expense category..."
        items={items} value={String(value ?? '')} selectedLabel={selected?.name || ''}
        search={(rows, query) => rows.filter(row => row.name.toLowerCase().includes(query.trim().toLowerCase()))}
        empty="No active expense categories are available." noMatches="No matching expense categories."
        loading={loading} error={error} disabled={disabled} onSelect={onSelect}/>;
}

export default function ExpenseForm({ form, categories, categoryLoading, categoryError, refreshCategories, addCategory,
    keepCategoryId, receipt, setReceipt, removeReceipt, setRemoveReceipt, busy, error, update, close, save }) {
    const fileInput = useRef(null);
    const [fileError, setFileError] = useState('');
    const [preview, setPreview] = useState('');
    const [amountTouched, setAmountTouched] = useState(false);
    const amount = parseExpenseAmount(form.amount);
    const amountInvalid = amount == null || amount <= 0n;
    const amountError = amountTouched && amountInvalid && error !== invalidExpenseAmountMessage
        ? invalidExpenseAmountMessage : '';
    useEffect(() => {
        if (!receipt || !/\.(?:jpe?g|png)$/i.test(receipt.name)) { setPreview(''); return undefined; }
        const url = URL.createObjectURL(receipt);
        setPreview(url);
        return () => URL.revokeObjectURL(url);
    }, [receipt]);

    function chooseFile(event) {
        const file = event.target.files?.[0];
        if (!file) return;
        event.target.value = '';
        if (!file.size || file.size > 5 * 1024 * 1024 || !/\.(?:pdf|jpe?g|png)$/i.test(file.name)) {
            setFileError('Choose a PDF, JPG, or PNG file up to 5 MB.');
            return;
        }
        setFileError('');
        setReceipt(file);
        setRemoveReceipt(false);
    }
    const input = (key, props) => <input id={'expense-' + key} disabled={busy} value={form[key] ?? ''}
        onChange={event => update(key, event.target.value)} {...props}/>;
    function submit(event) {
        setAmountTouched(true);
        save(event);
    }

    return <form className="finance-overlay expense-form" onSubmit={submit}>
        <p className="muted expense-intro">
            <svg viewBox="0 0 24 24" width="20" height="20" fill="none" stroke="currentColor" strokeWidth="1.6" aria-hidden="true">
                <path d="M3 7h16v13H3zm0 0 13-4v4m3 4h3v5h-6v-5z"/>
            </svg>
            {form.id ? 'Update the details of your clinic expense.' : 'Enter the details of your clinic expense.'}
        </p>
        {form.recurring_id && <p className="notice">Recurring occurrence due {formatPaymentDate(form.recurring_due_date)}</p>}
        <p className={error ? 'error expense-form-error' : 'expense-form-error'}
            role={error ? 'alert' : undefined} aria-live="polite">{error || '\u00a0'}</p>
        <section className="finance-overlay-section" aria-labelledby="expense-information">
            <h3 id="expense-information">Expense Information</h3>
            <div className="formgrid">
                <div className="expense-category-field">
                    <ExpenseCategoryPicker categories={categories} value={form.category_id} keepCategoryId={keepCategoryId}
                        loading={categoryLoading} error={categoryError} disabled={busy} onSelect={value => update('category_id', value)}/>
                    <div className="expense-category-actions">
                        {addCategory && <button type="button" className="btn outline" disabled={busy} onClick={addCategory}>+ Add category</button>}
                        {categoryError && refreshCategories && <button type="button" className="btn outline" onClick={refreshCategories}>Retry categories</button>}
                    </div>
                </div>
                <div className="field expense-amount-field">
                    <label htmlFor="expense-amount">Amount (PHP) *</label>
                    <div className="income-amount-input"><span aria-hidden="true">₱</span>
                        {input('amount', { type: 'text', inputMode: 'decimal', autoComplete: 'off', maxLength: 20,
                            'aria-required': 'true', 'aria-invalid': String(amountTouched && amountInvalid),
                            'aria-describedby': 'expense-amount-help expense-amount-error', placeholder: '0.00',
                            onBlur: event => update('amount', formatExpenseAmountInput(event.target.value)) })}
                    </div>
                    <small id="expense-amount-help" className="muted">Enter the total amount paid or incurred for this expense.</small>
                    <small id="expense-amount-error" className={amountError ? 'expense-amount-feedback is-error' : 'expense-amount-feedback'}
                        aria-live="polite">{amountError || '\u00a0'}</small>
                </div>
                <FinanceField id="expense-description" label="Description" wide>
                    <textarea id="expense-description" rows={3} maxLength={255} placeholder="Enter expense description..."
                        disabled={busy} value={form.description ?? ''} onChange={event => update('description', event.target.value)}/>
                </FinanceField>
            </div>
        </section>
        <section className="finance-overlay-section" aria-labelledby="expense-transaction">
            <h3 id="expense-transaction">Transaction Details</h3>
            <div className="formgrid">
                <FinanceField id="expense-payee" label="Payee *">
                    {input('payee', { required: true, maxLength: 255, placeholder: 'Enter supplier or recipient name...' })}
                </FinanceField>
                <FinanceField id="expense-transaction_date" label="Expense Date *">
                    {input('transaction_date', { required: true, type: 'date' })}
                </FinanceField>
                <FinanceField id="expense-payment_method" label="Payment Method">
                    <select id="expense-payment_method" disabled={busy} value={form.payment_method ?? ''}
                        onChange={event => update('payment_method', event.target.value)}>
                        <option value="">Select payment method</option>
                        {methods.map(method => <option key={method} value={method}>{paymentMethodLabel(method)}</option>)}
                    </select>
                </FinanceField>
                <FinanceField id="expense-reference_no" label="Reference Number">
                    {input('reference_no', { maxLength: 255, placeholder: 'Enter a reference number...' })}
                </FinanceField>
                <FinanceField id="expense-notes" label="Notes" wide>
                    <textarea id="expense-notes" rows={3} maxLength={2000} placeholder="Optional notes for this transaction..."
                        disabled={busy} value={form.notes ?? ''} onChange={event => update('notes', event.target.value)}/>
                </FinanceField>
            </div>
        </section>
        <section className="finance-overlay-section" aria-labelledby="expense-attachment">
            <h3 id="expense-attachment">Receipt Attachment</h3>
            <p className="muted">Upload a receipt or supporting document for this expense.</p>
            <div className="expense-upload">
                <svg viewBox="0 0 24 24" width="22" height="22" fill="none" stroke="currentColor" strokeWidth="1.6" aria-hidden="true">
                    <path d="M12 16V4m-4 4 4-4 4 4M4 15v5h16v-5"/>
                </svg>
                <div className="expense-upload-content">
                    <input ref={fileInput} type="file" accept=".pdf,.jpg,.jpeg,.png" hidden onChange={chooseFile}/>
                    <button type="button" className="btn outline" onClick={() => fileInput.current?.click()} disabled={busy}>Choose File</button>
                    <small className="muted">PDF, JPG, or PNG · Up to 5 MB</small>
                    {fileError && <p className="error" role="alert">{fileError}</p>}
                    {receipt ? <>
                        <p>{receipt.name}</p>{preview && <img className="expense-local-preview" src={preview} alt="Selected receipt preview"/>}
                        <button type="button" className="btn outline" disabled={busy} onClick={() => { setReceipt(null); setFileError(''); }}>Remove selected file</button>
                    </> : removeReceipt ? <>
                        <p>Attachment will be removed when you save.</p>
                        <button type="button" className="btn outline" disabled={busy} onClick={() => setRemoveReceipt(false)}>Keep attachment</button>
                    </> : form.receipt_name ? <>
                        <p>{form.receipt_name} · {form.has_receipt ? 'Saved attachment' : 'Legacy reference only'}</p>
                        <button type="button" className="btn outline" disabled={busy} onClick={() => setRemoveReceipt(true)}>Remove attachment</button>
                    </> : null}
                </div>
            </div>
        </section>
        <div className="expense-total">
            <div><h3>Total Expense</h3><p className="muted">This amount will be included in the clinic's expense records and applicable financial reports once saved.</p></div>
            <strong>{paymentPeso(amount != null && amount > 0n ? amount : 0n)}</strong>
        </div>
        <div className="formactions">
            <button type="button" className="btn outline" onClick={close} disabled={busy}>Cancel</button>
            <button type="submit" className="btn" disabled={busy}>{busy ? 'Saving…' : 'Save Expense'}</button>
        </div>
    </form>;
}
