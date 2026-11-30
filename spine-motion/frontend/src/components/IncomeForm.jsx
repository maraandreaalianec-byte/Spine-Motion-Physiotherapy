import React from 'react';
import { FinanceField } from './FinanceFields';

export default function IncomeForm({ form, sources, update, busy, error, save, close }) {
    const field = (key, props) => <input id={'income-' + key} required disabled={busy}
        value={form[key] ?? ''} onChange={event => update(key, event.target.value)} {...props}/>;

    return <form className="income-form finance-overlay" onSubmit={save}>
        <p className="muted">Record additional clinic income and maintain accurate financial records.</p>
        {error && <p className="error" role="alert">{error}</p>}
        <section className="finance-overlay-section" aria-labelledby="income-information">
            <h3 id="income-information">Income Information</h3>
            <div className="formgrid">
                <FinanceField id="income-description" label="Description *">
                    {field('description', { maxLength: 255, placeholder: 'Enter income description...' })}
                </FinanceField>
                <FinanceField id="income-amount" label="Amount (PHP) *">
                    <div className="income-amount-input"><span aria-hidden="true">₱</span>
                        {field('amount', { inputMode: 'decimal', pattern: '[0-9]{1,12}(\\.[0-9]{1,2})?', placeholder: '0.00',
                            title: 'Enter an amount greater than zero with up to two decimal places.' })}
                    </div>
                </FinanceField>
            </div>
        </section>
        <section className="finance-overlay-section" aria-labelledby="income-transaction">
            <h3 id="income-transaction">Transaction Details</h3>
            <div className="formgrid">
                <FinanceField id="income-transaction_date" label="Income Date *">
                    {field('transaction_date', { type: 'date' })}
                </FinanceField>
                <FinanceField id="income-source" label="Income Source *">
                    {field('source', { maxLength: 255, list: 'income-source-options', placeholder: 'Choose or enter a source...' })}
                    <datalist id="income-source-options">{sources.map(source => <option key={source} value={source}/>)}</datalist>
                </FinanceField>
            </div>
        </section>
        <div className="notice income-form-notice">
            <svg aria-hidden="true" viewBox="0 0 24 24" width="20" height="20" fill="none" stroke="currentColor" strokeWidth="1.7">
                <circle cx="12" cy="12" r="9"/><path d="M12 11v5m0-9v2"/>
            </svg>
            <span>Patient payments are automatically recorded as income. Use this form only for additional clinic income that has not already been recorded through Billing and Payments.</span>
        </div>
        <div className="formactions">
            <button type="button" className="btn outline" onClick={close} disabled={busy}>Cancel</button>
            <button type="submit" className="btn" disabled={busy}>{busy ? 'Saving…' : 'Save Income'}</button>
        </div>
    </form>;
}
