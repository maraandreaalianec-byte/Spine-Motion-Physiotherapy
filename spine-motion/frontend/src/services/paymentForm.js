import { formatDateOfBirth } from './dateFormatting.js';
import { filterPatientReferences, normalizePatientSearch } from './patientSearch.js';

const dateFormat = new Intl.DateTimeFormat('en-PH', { dateStyle: 'long', timeZone: 'UTC' });
const wholePesos = new Intl.NumberFormat('en-PH');

export function formatPaymentDate(value) {
    if (formatDateOfBirth(value) === '—' || String(value).trim().startsWith('0000-')) return '—';
    return dateFormat.format(new Date(String(value).trim().slice(0, 10) + 'T00:00:00Z'));
}

export function paymentCents(value) {
    const match = /^(-?)(\d+)(?:\.(\d{1,2}))?$/.exec(String(value ?? '').trim());
    if (!match) return null;
    const exact = BigInt(match[2]) * 100n + BigInt((match[3] || '').padEnd(2, '0'));
    return match[1] ? -exact : exact;
}

export function paymentDecimal(cents) {
    return (cents / 100n) + '.' + String(cents % 100n).padStart(2, '0');
}

export function paymentPeso(cents) {
    if (cents == null) return '—';
    const units = cents < 0n ? -cents : cents;
    return (cents < 0n ? '-' : '') + '\u20B1' + wholePesos.format(units / 100n) + '.' + String(units % 100n).padStart(2, '0');
}

export function paymentBillLabel(record) {
    const name = record.patient_name || (record.patient_id ? 'Patient #' + record.patient_id : '');
    return ['#' + (record.bill_id ?? record.id), name].filter(Boolean).join(' · ');
}

export function filterPaymentBills(items, query) {
    const term = normalizePatientSearch(query);
    const paddedId = term.match(/^#?\s*0*(\d+)$/);
    return filterPatientReferences(items, paddedId ? paddedId[1] : term);
}

const requiredReferences = new Map([
    ['GCash', {
        placeholder: 'Enter GCash transaction reference number...',
        helper: 'Enter the reference number from the confirmed GCash transaction.',
        missing: 'Please enter the GCash reference number.',
    }],
    ['PayPal', {
        placeholder: 'Enter PayPal transaction ID...',
        helper: 'Enter the transaction ID from the confirmed PayPal payment.',
        missing: 'Please enter the PayPal transaction ID.',
    }],
    ['Bank transfer', {
        placeholder: 'Enter bank transfer reference number...',
        helper: 'Enter the transaction reference from the confirmed bank transfer.',
        missing: 'Please enter the bank transfer reference number.',
    }],
]);

const optionalReference = { placeholder: 'Enter the transaction reference if available' };

export function paymentReferenceRule(method) {
    if (!method || method === 'Cash') return null;
    return requiredReferences.get(method) || optionalReference;
}

export function paymentMethodLabel(method) {
    return method === 'Bank transfer' ? 'Bank Transfer' : method;
}

export function paymentErrors(draft, bill, methods, clinicToday) {
    const errors = {};
    if (!draft.bill_id) errors.bill_id = 'Please select a bill first.';
    else if (!bill) errors.bill_id = 'Load the selected bill before recording a payment.';
    else if ((paymentCents(bill.balance) ?? 0n) <= 0n || (paymentCents(bill.amount) ?? 0n) <= 0n) {
        errors.bill_id = 'This bill has no payable balance. Select another bill.';
    }
    const raw = draft.amount.trim();
    const amount = paymentCents(raw);
    const balance = paymentCents(bill?.balance);
    if (!raw) errors.amount = 'Please enter a payment amount.';
    else if (!/^-?[0-9]{1,12}(\.[0-9]{1,2})?$/.test(raw)) errors.amount = 'Please enter a valid payment amount.';
    else if (amount < 0n) errors.amount = 'Negative payment amounts are not allowed.';
    else if (amount === 0n) errors.amount = 'Payment amount must be greater than zero.';
    else if (balance !== null && balance > 0n && amount > balance) {
        errors.amount = 'Payment cannot exceed the outstanding balance of ' + paymentPeso(balance) + '.';
    }
    if (!draft.payment_date) errors.payment_date = 'Please select a payment date.';
    else if (!/^\d{4}-\d{2}-\d{2}$/.test(draft.payment_date) || formatPaymentDate(draft.payment_date) === '—') {
        errors.payment_date = 'Please select a valid payment date.';
    } else if (draft.payment_date > clinicToday) errors.payment_date = 'Payment date cannot be in the future.';
    if (!methods.includes(draft.method)) errors.method = 'Please select a payment method.';
    else {
        const rule = paymentReferenceRule(draft.method);
        const reference = draft.reference_no.trim();
        if (rule && (reference.length > 255 || /[\p{Cc}\p{Cf}]/u.test(reference)
            || (rule.missing && reference && !/^[A-Za-z0-9]+(?:[./_-][A-Za-z0-9]+)*$/.test(reference)))) {
            errors.reference_no = 'Please enter a valid transaction reference number.';
        } else if (rule?.missing && !reference) {
            errors.reference_no = rule.missing;
        }
    }
    return errors;
}
