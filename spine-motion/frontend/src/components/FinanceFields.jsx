import React from 'react';

export function FinanceDetails({ values }) {
    return <dl className="payment-details">
        {values.map(([label, value]) => <div key={label}>
            <dt>{label}</dt><dd>{value}</dd>
        </div>)}
    </dl>;
}

export function FinanceField({ id, label, error, children, helper, wide }) {
    return <div className={wide ? 'field wide' : 'field'}>
        <label htmlFor={id}>{label}</label>
        {children}
        {helper && <small className="muted" id={id + '-help'}>{helper}</small>}
        {error && <small className="error" id={id + '-error'}>{error}</small>}
    </div>;
}

