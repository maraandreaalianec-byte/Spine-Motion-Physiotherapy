import assert from 'node:assert/strict';
import { getPasswordMatchState } from '../frontend/src/services/passwordMatch.js';

assert.equal(getPasswordMatchState('', ''), 'incomplete');
assert.equal(getPasswordMatchState('long-secure-password', ''), 'incomplete');
assert.equal(getPasswordMatchState('', 'long-secure-password'), 'mismatch');
assert.equal(getPasswordMatchState('long-secure-password', 'long-secure-password'), 'match');
assert.equal(getPasswordMatchState('long-secure-password', 'Long-secure-password'), 'mismatch');
assert.equal(getPasswordMatchState('password-one', 'password-two'), 'mismatch');

console.log('PASS: password matching, mismatch, empty confirmation, and case-sensitive validation');
