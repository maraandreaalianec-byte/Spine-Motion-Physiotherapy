import test from 'node:test';
import assert from 'node:assert/strict';
import { formatExpenseAmountInput, parseExpenseAmount } from './expenseAmount.js';

test('expense amounts parse exact whole, decimal, and correctly grouped values', () => {
    assert.equal(parseExpenseAmount('500'), 50000n);
    assert.equal(parseExpenseAmount('500.5'), 50050n);
    assert.equal(parseExpenseAmount('1,500'), 150000n);
    assert.equal(parseExpenseAmount('12,500.75'), 1250075n);
    assert.equal(parseExpenseAmount('999,999,999,999.99'), 99999999999999n);
});

test('expense amounts reject malformed, negative, incomplete, and over-precision values', () => {
    for (const value of ['', '-1', '12.', '12,50.75', '1,0000', '1.001', '1,000,000,000,000', '₱500']) {
        assert.equal(parseExpenseAmount(value), null, `unexpectedly accepted ${value}`);
    }
    assert.equal(parseExpenseAmount('0'), 0n);
});

test('valid amounts gain grouping and two decimal places on blur', () => {
    assert.equal(formatExpenseAmountInput('500'), '500.00');
    assert.equal(formatExpenseAmountInput('500.5'), '500.50');
    assert.equal(formatExpenseAmountInput('1500'), '1,500.00');
    assert.equal(formatExpenseAmountInput('12500.75'), '12,500.75');
    assert.equal(formatExpenseAmountInput('12.'), '12.');
});
