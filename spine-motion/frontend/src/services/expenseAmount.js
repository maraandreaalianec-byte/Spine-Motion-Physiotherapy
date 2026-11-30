import { paymentCents, paymentDecimal } from './paymentForm.js';

const expenseAmountPattern = /^(?:[0-9]{1,12}|[1-9][0-9]{0,2}(?:,[0-9]{3}){1,3})(?:\.[0-9]{1,2})?$/;
export const invalidExpenseAmountMessage = 'Please enter a valid expense amount greater than ₱0.00.';

export function parseExpenseAmount(value) {
    const raw = String(value ?? '').trim();
    if (!expenseAmountPattern.test(raw)) return null;
    return paymentCents(raw.replaceAll(',', ''));
}

export function formatExpenseAmountInput(value) {
    const cents = parseExpenseAmount(value);
    if (cents == null || cents <= 0n) return String(value ?? '');
    const [whole, fraction] = paymentDecimal(cents).split('.');
    return whole.replace(/\B(?=(\d{3})+(?!\d))/g, ',') + '.' + fraction;
}
