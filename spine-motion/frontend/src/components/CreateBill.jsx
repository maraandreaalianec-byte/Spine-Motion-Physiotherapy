import React, { useEffect, useRef, useState } from 'react';
import { api, today } from '../services/api';
import { formatAppointmentTime } from '../services/appointmentDisplay';
import { formatLocalDateTime } from '../services/dateTimeFormatting';
import { billDiscount, billErrors, discountTypes, filterBillAppointments } from '../services/billForm';
import { formatPaymentDate, paymentCents, paymentDecimal, paymentPeso } from '../services/paymentForm';
import { Modal, useData } from './Common';
import { FinanceDetails, FinanceField } from './FinanceFields';
import SearchablePicker from './SearchablePicker';

const choicesPath = '/records/bills/appointments';
const getQuote = (id, options) => api(choicesPath + '/' + encodeURIComponent(id), options);

export default function CreateBill({ close, onSaved }) {
    const [draft, setDraft] = useState(() => {
        const date = today();
        return { appointment_id: '', bill_date: date, due_date: date, discount: '', discount_type: '', discount_source: '' };
    });
    const [quote, setQuote] = useState(null);
    const [quoteLoading, setQuoteLoading] = useState(false);
    const [quoteError, setQuoteError] = useState('');
    const [requestError, setRequestError] = useState('');
    const [serverError, setServerError] = useState(null);
    const [attempted, setAttempted] = useState(false);
    const [confirmation, setConfirmation] = useState(null);
    const [busy, setBusy] = useState(false);
    const inFlight = useRef(false);
    const { data, loading, error: choicesError, refresh: refreshChoices } = useData([choicesPath]);

    const selected = quote && String(quote.id) === draft.appointment_id ? quote : null;
    const errors = billErrors(draft, selected);
    const rate = paymentCents(selected?.service_rate);
    const discount = billDiscount(draft.discount);
    const hasDiscount = discount > 0n;
    const net = rate !== null && discount !== null && !errors.discount ? rate - discount : null;
    const dateAndTime = row => formatLocalDateTime(row.visit_date, row.visit_time);
    const options = (data[choicesPath] || []).map(row => ({
        id: row.id, name: row.patient_name,
        detail: '#' + row.id + ' \u00b7 ' + dateAndTime(row) + ' \u00b7 ' + row.service_name,
    }));
    const summary = [
        ['Service Availed', selected?.service_name || '\u2014'],
        ['Applicable Service Rate', paymentPeso(rate)],
        ['Service Subtotal', paymentPeso(rate)],
        ['Discount Amount', paymentPeso(discount)],
        ...(hasDiscount && draft.discount_type ? [['Discount Type', draft.discount_type]] : []),
        ...(hasDiscount && draft.discount_type === 'Others' && draft.discount_source.trim()
            ? [['Discount Source / Description', draft.discount_source.trim()]] : []),
        ['Total Amount Due', paymentPeso(net)],
    ];

    useEffect(() => {
        if (!draft.appointment_id) return undefined;
        let live = true;
        const controller = new AbortController();
        setQuoteLoading(true);
        getQuote(draft.appointment_id, { signal: controller.signal }).then(latest => {
            if (live) setQuote(latest);
        }).catch(error => {
            if (live) setQuoteError(error.message);
        }).finally(() => {
            if (live) setQuoteLoading(false);
        });
        return () => {
            live = false;
            controller.abort();
        };
    }, [draft.appointment_id]);

    function change(field, value) {
        const zero = field === 'discount' && billDiscount(value) === 0n;
        const clearSource = zero || (field === 'discount_type' && value !== 'Others');
        setDraft(current => ({
            ...current,
            [field]: value,
            ...(zero ? { discount_type: '' } : {}),
            ...(clearSource ? { discount_source: '' } : {}),
        }));
        if (field === 'appointment_id') {
            setQuote(null);
            setQuoteError('');
        }
        setServerError(current => current?.field === field || field === 'appointment_id'
            || (zero && current?.field === 'discount_type') || (clearSource && current?.field === 'discount_source')
            ? null : current);
        setRequestError('');
    }

    function fieldError(field) {
        if (field === 'appointment_id' && quoteError) return quoteError;
        if (serverError?.field === field) return serverError.message;
        if (field === 'discount' && errors.discount) return errors.discount;
        if (attempted && !(field === 'appointment_id' && quoteLoading)) return errors[field];
        return undefined;
    }

    function inputProps(field) {
        const id = 'bill-' + field;
        const error = fieldError(field);
        return {
            id, value: draft[field], onChange: event => change(field, event.target.value),
            disabled: busy, 'aria-invalid': !!error || undefined,
            'aria-describedby': [
                field === 'discount_source' && id + '-help', error && id + '-error',
            ].filter(Boolean).join(' ') || undefined,
        };
    }

    async function review(event) {
        event.preventDefault();
        if (inFlight.current) return;
        setAttempted(true);
        setServerError(null);
        setRequestError('');
        if (Object.keys(billErrors(draft, selected && { ...selected, service_rate: null })).length) return;
        inFlight.current = true;
        setBusy(true);
        try {
            const latest = await getQuote(draft.appointment_id);
            setQuote(latest);
            if (['service_id', 'service_name', 'patient_id'].some(key => latest[key] !== selected[key])
                || paymentCents(latest.service_rate) !== rate) {
                setRequestError('The service or rate changed. Review the updated bill total before confirming.');
                return;
            }
            if (Object.keys(billErrors(draft, latest)).length) return;
            setConfirmation({
                patient: latest.patient_name,
                summary,
                payload: {
                    ...draft, patient_id: latest.patient_id, discount: paymentDecimal(discount),
                    discount_type: hasDiscount ? draft.discount_type : null,
                    discount_source: hasDiscount && draft.discount_type === 'Others' ? draft.discount_source.trim() : null,
                    expected_service_rate: paymentDecimal(rate), expected_service_id: latest.service_id,
                },
            });
        } catch (error) {
            if (error.field === 'appointment_id') {
                setQuote(null);
                setQuoteError(error.message);
                refreshChoices();
            } else setRequestError(error.message);
        } finally {
            inFlight.current = false;
            setBusy(false);
        }
    }

    async function save() {
        if (inFlight.current || !confirmation) return;
        inFlight.current = true;
        setBusy(true);
        try {
            await api('/records/bills', { method: 'POST', body: JSON.stringify(confirmation.payload) });
            onSaved();
        } catch (error) {
            setConfirmation(null);
            if (error.field === 'service_rate') {
                setRequestError(error.message);
                try {
                    setQuote(await getQuote(draft.appointment_id));
                } catch (refreshError) {
                    setQuote(null);
                    setQuoteError(refreshError.message);
                }
            } else if (error.field === 'appointment_id') {
                setQuote(null);
                setQuoteError(error.message);
                refreshChoices();
            } else if (error.field) {
                setServerError({ field: error.field, message: error.message });
            } else setRequestError(error.message);
        } finally {
            inFlight.current = false;
            setBusy(false);
        }
    }

    function cancel() {
        if (inFlight.current) return;
        if (confirmation) setConfirmation(null);
        else close();
    }

    if (confirmation) return <Modal title="Confirm Bill" className="payment-modal" close={cancel}>
        <p>Are you sure you want to create this bill?</p>
        <FinanceDetails values={[
            ['Patient Name', confirmation.patient], ['Appointment ID', '#' + confirmation.payload.appointment_id],
            ...confirmation.summary,
            ['Bill Date', formatPaymentDate(confirmation.payload.bill_date)],
            ['Due Date', formatPaymentDate(confirmation.payload.due_date)],
        ]}/>
        <div className="formactions">
            <button type="button" className="btn outline" disabled={busy} onClick={cancel}>Cancel</button>
            <button type="button" className="btn" disabled={busy} onClick={save}>{busy ? 'Saving bill...' : 'Confirm Bill'}</button>
        </div>
    </Modal>;

    return <Modal title="Create Bill" className="payment-modal" close={cancel}>
        <form className="stack" onSubmit={review} noValidate>
            <section className="payment-section" aria-labelledby="bill-appointment-heading">
                <h3 id="bill-appointment-heading">Appointment Information</h3>
                <SearchablePicker label="Completed Appointment" placeholder="Search or select a completed appointment..."
                    value={draft.appointment_id} selectedLabel={selected ? selected.patient_name + ' \u00b7 #' + selected.id
                        : draft.appointment_id ? '#' + draft.appointment_id : ''}
                    items={options} search={filterBillAppointments} onSelect={id => {
                        if (id !== draft.appointment_id) change('appointment_id', id);
                    }} onOpen={refreshChoices} loading={loading} disabled={busy}
                    required error={choicesError || undefined} validationError={fieldError('appointment_id')}
                    empty="No completed appointments are available for billing." noMatches="No matching appointments found."/>
                {choicesError && <button type="button" className="btn outline" disabled={loading || busy} onClick={refreshChoices}>Retry appointments</button>}
                {quoteLoading && <p className="muted" role="status">Loading appointment...</p>}
                {selected && <FinanceDetails values={[
                    ['Patient Name', selected.patient_name], ['Appointment ID', '#' + selected.id],
                    ['Appointment Date', formatPaymentDate(selected.visit_date)],
                    ['Appointment Time', formatAppointmentTime(selected.visit_time)],
                    ['Service Availed', selected.service_name], ['Service Rate (PHP)', paymentPeso(rate)],
                ]}/>}
            </section>
            <section className="payment-section" aria-labelledby="bill-dates-heading">
                <h3 id="bill-dates-heading">Bill Details</h3>
                <div className="formgrid">
                    <FinanceField id="bill-bill_date" label="Bill Date *" error={fieldError('bill_date')}>
                        <input {...inputProps('bill_date')} type="date" required/>
                    </FinanceField>
                    <FinanceField id="bill-due_date" label="Due Date *" error={fieldError('due_date')}>
                        <input {...inputProps('due_date')} type="date" min={draft.bill_date || undefined} required/>
                    </FinanceField>
                </div>
            </section>
            <section className="payment-section" aria-labelledby="bill-discount-heading">
                <h3 id="bill-discount-heading">Discount Details</h3>
                <div className="formgrid">
                    <FinanceField id="bill-discount" label={'Discount Amount (PHP) \u2014 Optional'} error={fieldError('discount')}>
                        <input {...inputProps('discount')} type="text" inputMode="decimal" maxLength={16}
                            placeholder="Enter discount amount (e.g., 100.00)"/>
                    </FinanceField>
                    <FinanceField id="bill-discount_type" label="Discount Type" error={fieldError('discount_type')}>
                        <select {...inputProps('discount_type')} disabled={busy || !hasDiscount} required={hasDiscount}>
                            <option value="">Select discount type...</option>
                            {discountTypes.map(type => <option key={type} value={type}>{type === 'Others' ? 'Others...' : type}</option>)}
                        </select>
                    </FinanceField>
                    {hasDiscount && draft.discount_type === 'Others' && <FinanceField id="bill-discount_source"
                        label="Discount Source / Description *" error={fieldError('discount_source')}
                        helper="Specify the reason or source of the discount." wide>
                        <input {...inputProps('discount_source')} type="text" maxLength={255}
                            placeholder="Enter where the discount came from..." required/>
                    </FinanceField>}
                </div>
            </section>
            <section className="payment-section payment-summary" aria-labelledby="bill-summary-heading">
                <h3 id="bill-summary-heading">Bill Summary</h3>
                <FinanceDetails values={summary}/>
            </section>
            {requestError && <p className="error" role="alert">{requestError}</p>}
            <div className="formactions">
                <button type="button" className="btn outline" disabled={busy} onClick={cancel}>Cancel</button>
                <button className="btn" disabled={busy || quoteLoading}>{busy ? 'Checking bill...' : 'Save Bill'}</button>
            </div>
        </form>
    </Modal>;
}
