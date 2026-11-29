import assert from 'node:assert/strict';
import { billChargeRows, billDiscount, billErrors, billingTotals, filterBillAppointments } from '../frontend/src/services/billForm.js';

const base = { appointment_id: '7', bill_date: '2026-11-30', due_date: '2026-11-30',
    discount: '', discount_type: '', discount_source: '' };
const quote = { service_rate: '1200.50' };
const validate = changes => billErrors({ ...base, ...changes }, quote);
assert.equal(billDiscount(''), 0n);
assert.equal(billDiscount('100.25'), 10025n);
assert.deepEqual(validate({}), {});
assert.equal(validate({ discount: '-1' }).discount, 'Discount cannot be negative.');
assert.equal(validate({ discount: '1.005' }).discount, 'Enter a valid discount with up to two decimal places.');
assert.equal(validate({ discount: '1200.51' }).discount, 'Discount cannot exceed the service subtotal.');
assert.equal(validate({ discount: '20' }).discount_type, 'Please select a discount type.');
assert.equal(validate({ discount: '20', discount_type: 'Others' }).discount_source, 'Please enter a discount source or description.');
assert.deepEqual(validate({ discount: '1200.50', discount_type: 'PhilHealth' }), {});
assert.deepEqual(validate({ discount: '20', discount_type: 'Others', discount_source: '  Approved promotion  ' }), {});
assert.deepEqual(validate({ discount: '0', discount_type: 'Others' }), {});
assert.equal(validate({ due_date: '2026-11-29' }).due_date, 'Due date cannot be earlier than the bill date.');
assert.equal(validate({ bill_date: '2026-02-29' }).bill_date, 'Please select a valid bill date.');
const options = [{ id: 7, name: 'QA Santos' }, { id: 15, name: 'QA Reyes' }];
assert.deepEqual(filterBillAppointments(options, '#007'), [options[0]]);
assert.deepEqual(filterBillAppointments(options, ' SaN '), [options[0]]);
const bill = { service_name: 'Fictional service', service_subtotal: '1200.50', discount: '200.25', amount: '1000.25', balance: '600.00' };
assert.equal(billChargeRows(bill).at(-1)[1], '\u20B11,000.25');
assert.deepEqual(billingTotals([bill, { service_subtotal: '0.30', discount: '0.10', amount: '0.20', balance: '0.20' }]), {
    gross: 120080n, discount: 20035n, net: 100045n, outstanding: 60020n,
});
console.log('PASS: precise billing, discount rules, appointment search, and financial summary totals.');
