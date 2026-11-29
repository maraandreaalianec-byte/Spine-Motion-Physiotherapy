import { formatPaymentDate, paymentCents, paymentPeso } from './paymentForm.js';
import { filterPatientReferences } from './patientSearch.js';

export const discountTypes = ['PhilHealth', 'Senior Citizen', 'Others'];

export function billDiscount(value) {
    const amount = value.trim();
    if (!amount) return 0n;
    return /^-?[0-9]{1,12}(\.[0-9]{1,2})?$/.test(amount) ? paymentCents(amount) : null;
}

export function billErrors(draft, quote) {
    const errors = {};
    if (!draft.appointment_id) errors.appointment_id = 'Please select a completed appointment.';
    else if (!quote) errors.appointment_id = 'Load the completed appointment before creating its bill.';
    for (const [field, label] of [['bill_date', 'bill date'], ['due_date', 'due date']]) {
        const day = draft[field];
        if (!/^\d{4}-\d{2}-\d{2}$/.test(day) || formatPaymentDate(day) === '\u2014') {
            errors[field] = 'Please select a valid ' + label + '.';
        }
    }
    if (!errors.bill_date && !errors.due_date && draft.due_date < draft.bill_date) {
        errors.due_date = 'Due date cannot be earlier than the bill date.';
    }
    const discount = billDiscount(draft.discount);
    const rate = paymentCents(quote?.service_rate);
    if (discount === null) errors.discount = 'Enter a valid discount with up to two decimal places.';
    else if (discount < 0n) errors.discount = 'Discount cannot be negative.';
    else if (rate !== null && discount > rate) errors.discount = 'Discount cannot exceed the service subtotal.';
    if (discount > 0n && !errors.discount) {
        if (!discountTypes.includes(draft.discount_type)) errors.discount_type = 'Please select a discount type.';
        if (draft.discount_type === 'Others') {
            const reason = draft.discount_source.trim();
            if (!reason) errors.discount_source = 'Please enter a discount source or description.';
            else if (reason.length > 255 || /[\p{Cc}\p{Cf}]/u.test(reason)) {
                errors.discount_source = 'Enter a valid discount source of up to 255 characters.';
            }
        }
    }
    return errors;
}

export function filterBillAppointments(items, query) {
    return filterPatientReferences(items, query.replace(/^(#?\s*)0+(?=\d)/, '$1'));
}

export function billChargeRows(bill) {
    return [
        ['Service Availed', bill.service_name || '\u2014'],
        ['Original Service Subtotal', paymentPeso(paymentCents(bill.service_subtotal))],
        ['Discount Amount', paymentPeso(paymentCents(bill.discount ?? 0))],
        ...(bill.discount_type ? [['Discount Type', bill.discount_type]] : []),
        ...(bill.discount_source ? [['Discount Source / Description', bill.discount_source]] : []),
        ['Total Bill After Discount', paymentPeso(paymentCents(bill.amount))],
    ];
}

export function billingTotals(bills) {
    return bills.reduce((totals, bill) => {
        for (const [label, field] of [
            ['gross', 'service_subtotal'], ['discount', 'discount'], ['net', 'amount'], ['outstanding', 'balance'],
        ]) {
            totals[label] += paymentCents(bill[field]) ?? 0n;
        }
        return totals;
    }, { gross: 0n, discount: 0n, net: 0n, outstanding: 0n });
}
