import React from 'react';

export default function ServiceForm({ service, update, error, busy, save, cancel }) {
    return <form className="service-form" onSubmit={save}>
        {error && <p className="error" role="alert">{error}</p>}
        <section aria-labelledby="service-information-heading">
            <h3 id="service-information-heading">Service Information</h3>
            <div className="formgrid">
                <label className="field" htmlFor="name">Service Name *
                    <input id="name" required maxLength={255} placeholder="Enter service name..."
                        value={service.name} onChange={event => update('name', event.target.value)} disabled={busy}/>
                </label>
                <label className="field" htmlFor="rate">Rate (PHP) *
                    <input id="rate" required inputMode="decimal" pattern="[0-9]{1,12}(\.[0-9]{1,2})?"
                        title="Enter a nonnegative rate with up to two decimal places." placeholder="Enter rate..."
                        value={service.rate} onChange={event => update('rate', event.target.value)} disabled={busy}/>
                </label>
            </div>
        </section>
        <section className="service-form-details" aria-labelledby="service-details-heading">
            <h3 id="service-details-heading">Additional Details</h3>
            <label className="field" htmlFor="description">Description
                <textarea id="description" rows={4} placeholder="Enter service description..."
                    value={service.description ?? ''} onChange={event => update('description', event.target.value)} disabled={busy}/>
            </label>
        </section>
        <div className="notice service-form-notice">
            <svg aria-hidden="true" viewBox="0 0 24 24" width="20" height="20" fill="none" stroke="currentColor" strokeWidth="1.7">
                <circle cx="12" cy="12" r="9"/><path d="M12 11v5m0-9v2"/>
            </svg>
            <span>This service will be automatically available in all service dropdowns (e.g. Appointments) and will be charged at the specified rate.</span>
        </div>
        <div className="formactions">
            <button type="button" className="btn outline" onClick={cancel} disabled={busy}>Cancel</button>
            <button type="submit" className="btn" disabled={busy}>{busy ? 'Saving…' : 'Save Service'}</button>
        </div>
    </form>;
}
