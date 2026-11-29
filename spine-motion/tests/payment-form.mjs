import assert from 'node:assert/strict';
import {
    filterPaymentBills, formatPaymentDate, paymentCents, paymentDecimal, paymentErrors, paymentMethodLabel, paymentPeso, paymentReferenceRule,
} from '../frontend/src/services/paymentForm.js';

assert.equal(paymentCents('1000.50'), 100050n);
assert.equal(paymentCents('1000.507'), null);
assert.equal(paymentCents('1e3'), null);
assert.equal(paymentDecimal(paymentCents('0.30') - paymentCents('0.10')), '0.20');
assert.equal(paymentPeso(250050n), '\u20B12,500.50');
assert.equal(paymentPeso(99999999999999n), '\u20B1999,999,999,999.99');
assert.equal(formatPaymentDate('2026-12-02'), 'December 2, 2026');
assert.equal(formatPaymentDate('2026-02-29'), '—');

const items = [{ id: 1, name: 'Maria Cadungog' }, { id: 25, name: 'Andrea Santos' }];
assert.deepEqual(filterPaymentBills(items, '#001'), [items[0]]);
assert.deepEqual(filterPaymentBills(items, '  saN  '), [items[1]]);
const bill = { balance: '1500.00', amount: '2500.00' };
const draft = { bill_id: '1', amount: '1000.50', payment_date: '2026-11-29', method: 'Cash', reference_no: '' };
const messages = changes => paymentErrors({ ...draft, ...changes }, bill, ['Cash', 'GCash', 'PayPal', 'Bank transfer', 'Maya', 'Online payment'], '2026-11-30');
assert.deepEqual(messages({}), {});
assert.equal(messages({ amount: '1500.01' }).amount, 'Payment cannot exceed the outstanding balance of \u20B11,500.00.');
assert.equal(messages({ amount: '' }).amount, 'Please enter a payment amount.');
assert.equal(messages({ amount: '-1' }).amount, 'Negative payment amounts are not allowed.');
assert.equal(messages({ amount: '0.00' }).amount, 'Payment amount must be greater than zero.');
assert.equal(messages({ amount: '1.500' }).amount, 'Please enter a valid payment amount.');
assert.equal(messages({ payment_date: '2026-12-01' }).payment_date, 'Payment date cannot be in the future.');
assert.equal(messages({ method: '' }).method, 'Please select a payment method.');
assert.equal(paymentReferenceRule('Cash'), null);
assert.equal(paymentMethodLabel('Bank transfer'), 'Bank Transfer');
assert.deepEqual(messages({ reference_no: '<stale cash entry>' }), {});
assert.equal(messages({ method: 'GCash' }).reference_no, 'Please enter the GCash reference number.');
assert.equal(messages({ method: 'PayPal', reference_no: '   ' }).reference_no, 'Please enter the PayPal transaction ID.');
assert.equal(messages({ method: 'Bank transfer' }).reference_no, 'Please enter the bank transfer reference number.');
assert.equal(messages({ method: 'GCash', reference_no: 'MAYA\nID' }).reference_no, 'Please enter a valid transaction reference number.');
assert.equal(messages({ method: 'PayPal', reference_no: '<not-a-reference>' }).reference_no, 'Please enter a valid transaction reference number.');
assert.equal(messages({ method: 'Bank transfer', reference_no: 'A'.repeat(256) }).reference_no, 'Please enter a valid transaction reference number.');
assert.deepEqual(messages({ method: 'GCash', reference_no: ' 00042301 ' }), {});
assert.deepEqual(messages({ method: 'PayPal', reference_no: '000A1Z15BC' }), {});
assert.deepEqual(messages({ method: 'Bank transfer', reference_no: 'UAE-0123/33' }), {});
assert.deepEqual(messages({ method: 'Maya' }), {});
assert.deepEqual(messages({ method: 'Online payment' }), {});
console.log('PASS: precise amounts, date-only formatting, invoice search, and method-specific reference validation.');
