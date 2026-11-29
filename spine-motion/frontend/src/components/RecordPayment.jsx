import React, { useEffect, useRef, useState } from 'react';
import { api, today } from '../services/api';
import modules from '../services/modules.json';
import {
    filterPaymentBills, formatPaymentDate, paymentBillLabel, paymentCents, paymentDecimal, paymentErrors,
    paymentMethodLabel, paymentPeso, paymentReferenceRule,
} from '../services/paymentForm';
import { Modal, useData } from './Common';
import SearchablePicker from './SearchablePicker';

const billsPath = '/records/payments/bills';
const methods = modules.payments.fields.find(field => field.key === 'method').ref.split(',');
const getBill = (billId, options) => api(billsPath + '/' + encodeURIComponent(billId), options);

function Details({ values }) {
    return <dl className="payment-details">
        {values.map(([label, value]) => <div key={label}>
            <dt>{label}</dt><dd>{value}</dd>
        </div>)}
    </dl>;
}

function PaymentField({ id, label, error, children, helper, wide }) {
    return <div className={wide ? 'field wide' : 'field'}>
        <label htmlFor={id}>{label}</label>
        {children}
        {helper && <small className="muted" id={id + '-help'}>{helper}</small>}
        {error && <small className="error" id={id + '-error'}>{error}</small>}
    </div>;
}

export default function RecordPayment({ close, onSaved }) {
    const [draft, setDraft] = useState(() => ({ bill_id: '', amount: '', payment_date: today(), method: '', reference_no: '' }));
    const [bill, setBill] = useState(null);
    const [billError, setBillError] = useState('');
    const [billLoading, setBillLoading] = useState(false);
    const [attempted, setAttempted] = useState(false);
    const [serverFieldError, setServerFieldError] = useState(null);
    const [requestError, setRequestError] = useState('');
    const [confirmation, setConfirmation] = useState(null);
    const [busy, setBusy] = useState(false);
    const submitting = useRef(false);
    const unresolved = useRef(null);
    const { data, error: optionsError, loading: optionsLoading, refresh: refreshBills } = useData([billsPath]);
    const clinicToday = today();
    const selected = bill && String(bill.id) === draft.bill_id ? bill : null;
    const options = (data[billsPath] || []).map(row => ({
        id: row.id, name: row.patient_name || (row.patient_id ? 'Patient #' + row.patient_id : 'Patient unavailable'),
        detail: ['#' + row.id, formatPaymentDate(row.bill_date), paymentPeso(paymentCents(row.balance)) + ' outstanding'].join(' · '),
    }));
    const errors = paymentErrors(draft, selected, methods, clinicToday);
    const referenceRule = paymentReferenceRule(draft.method);
    const balance = paymentCents(selected?.balance);
    const amount = paymentCents(draft.amount);
    const remaining = balance !== null && balance > 0n && !errors.amount ? balance - amount : null;
    const billLabel = selected ? paymentBillLabel(selected) + ' · ' + formatPaymentDate(selected.bill_date)
        : options.find(row => String(row.id) === draft.bill_id)?.name || (draft.bill_id ? '#' + draft.bill_id : '');

    useEffect(() => {
        if (!draft.bill_id) return undefined;
        let live = true;
        const controller = new AbortController();
        setBillLoading(true);
        setBillError('');
        getBill(draft.bill_id, { signal: controller.signal }).then(latest => {
            if (live) setBill(latest);
        }).catch(error => {
            if (live) setBillError(error.message);
        }).finally(() => {
            if (live) setBillLoading(false);
        });
        return () => {
            live = false;
            controller.abort();
        };
    }, [draft.bill_id]);

    function change(field, value) {
        const methodChanged = field === 'method' && draft.method !== value;
        setDraft(current => ({
            ...current,
            [field]: value,
            ...(methodChanged ? { reference_no: '' } : {}),
        }));
        if (field === 'bill_id') {
            setBill(null);
            setBillError('');
        }
        setServerFieldError(current => current?.field === field || field === 'bill_id'
            || (methodChanged && current?.field === 'reference_no') ? null : current);
        setRequestError('');
    }

    function fieldError(field) {
        if (field === 'bill_id' && billError) return billError;
        if (serverFieldError?.field === field) return serverFieldError.message;
        if (field === 'amount' && errors.amount && draft.amount.trim()) return errors.amount;
        if (attempted && !(field === 'bill_id' && billLoading)) return errors[field];
        return undefined;
    }

    function inputProps(field, required = true, helper) {
        const id = 'payment-' + field;
        const error = fieldError(field);
        return {
            id, required, 'aria-invalid': !!error || undefined,
            'aria-describedby': [helper && id + '-help', error && id + '-error'].filter(Boolean).join(' ') || undefined,
            value: draft[field], onChange: event => change(field, event.target.value), disabled: busy,
        };
    }

    async function review(event) {
        event.preventDefault();
        if (submitting.current) return;
        setAttempted(true);
        setServerFieldError(null);
        setRequestError('');
        const fingerprint = JSON.stringify(draft);
        if (unresolved.current?.fingerprint === fingerprint) {
            setConfirmation(unresolved.current);
            return;
        }
        if (Object.keys(errors).length) return;
        submitting.current = true;
        setBusy(true);
        try {
            const latest = await getBill(draft.bill_id);
            setBill(latest);
            if (Object.keys(paymentErrors(draft, latest, methods, today())).length) return;
            const latestBalance = paymentCents(latest.balance);
            const entered = paymentCents(draft.amount);
            setConfirmation({
                fingerprint, bill: latest, remaining: latestBalance - entered,
                payload: { ...draft, patient_id: latest.patient_id, amount: paymentDecimal(entered),
                    reference_no: referenceRule ? draft.reference_no.trim() || null : null,
                    expected_balance: paymentDecimal(latestBalance),
                    request_id: crypto.randomUUID() },
            });
        } catch (error) {
            setRequestError(error.message);
        } finally {
            submitting.current = false;
            setBusy(false);
        }
    }

    async function confirmPayment() {
        if (submitting.current || !confirmation) return;
        submitting.current = true;
        setBusy(true);
        setRequestError('');
        try {
            const result = await api('/records/payments', { method: 'POST', body: JSON.stringify(confirmation.payload) });
            unresolved.current = null;
            onSaved(result);
        } catch (error) {
            if (!error.status || error.status >= 500) {
                unresolved.current = confirmation;
                setRequestError(error.message + ' Use Confirm Payment to safely retry this request.');
            } else {
                unresolved.current = null;
                setConfirmation(null);
                if (error.field) setServerFieldError({ field: error.field, message: error.message });
                else setRequestError(error.message);
                if (error.field === 'amount' || error.field === 'bill_id' || error.status === 409) {
                    try {
                        setBill(await getBill(draft.bill_id));
                        refreshBills();
                    } catch (refreshError) {
                        setBill(null);
                        setBillError(refreshError.message);
                    }
                }
            }
        } finally {
            submitting.current = false;
            setBusy(false);
        }
    }

    function cancel() {
        if (submitting.current) return;
        if (confirmation) {
            setConfirmation(null);
            setRequestError(unresolved.current
                ? 'This payment is awaiting confirmation. Check Payment History before starting a different payment.'
                : '');
        } else close();
    }

    if (confirmation) return <Modal title="Confirm Payment" className="payment-modal" close={cancel}>
        <p>Are you sure you want to record this payment?</p>
        <Details values={[
            ['Patient Name', confirmation.bill.patient_name || '—'],
            ['Bill ID', '#' + confirmation.bill.id],
            ['Payment Amount', paymentPeso(paymentCents(confirmation.payload.amount))],
            ['Payment Date', formatPaymentDate(confirmation.payload.payment_date)],
            ['Payment Method', paymentMethodLabel(confirmation.payload.method)],
            ...(confirmation.payload.reference_no ? [['Reference Number', confirmation.payload.reference_no]] : []),
            ['Remaining Balance After Payment', paymentPeso(confirmation.remaining)],
        ]}/>
        {requestError && <p className="error" role="alert">{requestError}</p>}
        <div className="formactions">
            <button type="button" className="btn outline" disabled={busy} onClick={cancel}>Cancel</button>
            <button type="button" className="btn" disabled={busy} onClick={confirmPayment}>
                {busy ? 'Recording payment…' : 'Confirm Payment'}
            </button>
        </div>
    </Modal>;

    const details = selected ? [
        ['Total Bill Amount', paymentPeso(paymentCents(selected.amount))],
        ['Previously Paid', paymentPeso(paymentCents(selected.paid))],
        ['Outstanding Balance', paymentPeso(balance)],
    ] : [];
    return <Modal title="Record Payment" className="payment-modal" close={cancel}>
        <form className="stack" onSubmit={review} noValidate>
            <section className="payment-section" aria-labelledby="payment-bill-heading">
                <h3 id="payment-bill-heading">Bill Information</h3>
                <SearchablePicker label="Bill / Patient" placeholder="Search or select a bill..." value={draft.bill_id}
                    selectedLabel={billLabel} items={options} search={filterPaymentBills}
                    empty="No bills with an outstanding balance." noMatches="No matching bills found."
                    required disabled={busy} loading={optionsLoading} error={optionsError || undefined}
                    onOpen={refreshBills} onSelect={id => { if (id !== draft.bill_id) change('bill_id', id); }}
                    validationError={fieldError('bill_id')}/>
                {optionsError && <button type="button" className="btn outline" disabled={busy || optionsLoading} onClick={refreshBills}>Retry bills</button>}
                {billLoading && <p className="muted" role="status">Loading selected bill…</p>}
                {selected && <Details values={[
                    ['Patient Name', selected.patient_name || '—'], ['Bill ID', '#' + selected.id],
                    ['Billing Date', formatPaymentDate(selected.bill_date)], ...details,
                ]}/>}
            </section>
            <section className="payment-section" aria-labelledby="payment-fields-heading">
                <h3 id="payment-fields-heading">Payment Details</h3>
                <div className="formgrid">
                    <PaymentField id="payment-amount" label="Payment Amount (PHP) *" error={fieldError('amount')}
                        helper={balance > 0n ? 'Maximum payment ' + paymentPeso(balance) : undefined}>
                        <input {...inputProps('amount')} type="text" inputMode="decimal" maxLength={16} placeholder="0.00"/>
                    </PaymentField>
                    <PaymentField id="payment-payment_date" label="Payment Date *" error={fieldError('payment_date')}>
                        <input {...inputProps('payment_date')} type="date" max={clinicToday}/>
                    </PaymentField>
                    <PaymentField id="payment-method" label="Payment Method *" error={fieldError('method')} wide={!referenceRule}>
                        <select {...inputProps('method')}>
                            <option value="">Select a payment method</option>
                            {methods.map(method => <option value={method} key={method}>{paymentMethodLabel(method)}</option>)}
                        </select>
                    </PaymentField>
                    {referenceRule && <PaymentField id="payment-reference_no"
                        label={referenceRule.missing ? 'Reference Number *' : 'Reference Number'}
                        error={fieldError('reference_no')} helper={referenceRule.helper}>
                        <input {...inputProps('reference_no', !!referenceRule.missing, referenceRule.helper)}
                            type="text" maxLength={255} placeholder={referenceRule.placeholder}/>
                    </PaymentField>}
                </div>
            </section>
            <section className="payment-section payment-summary" aria-labelledby="payment-summary-heading">
                <h3 id="payment-summary-heading">Payment Summary</h3>
                <Details values={[
                    ...details,
                    ['Entered Payment Amount', paymentPeso(amount)],
                    ['Remaining Balance After Payment', paymentPeso(remaining)],
                    ['Projected Payment Status', remaining == null ? '—' : remaining === 0n ? 'Paid' : 'Partially paid'],
                ]}/>
            </section>
            {requestError && <p className="error" role="alert">{requestError}</p>}
            <div className="formactions">
                <button type="button" className="btn outline" disabled={busy} onClick={cancel}>Cancel</button>
                <button className="btn" disabled={busy || billLoading}>{busy ? 'Checking balance…' : 'Save Payment'}</button>
            </div>
        </form>
    </Modal>;
}
