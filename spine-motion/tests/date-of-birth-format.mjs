import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { formatConsentDate, formatDateOfBirth } from '../frontend/src/services/dateFormatting.js';

assert.equal(formatDateOfBirth('1990-04-09'), 'Apr 09, 1990');
assert.equal(formatDateOfBirth('2000-02-29'), 'Feb 29, 2000');
assert.equal(formatDateOfBirth('2026-11-29T00:00:00.000Z'), 'Nov 29, 2026');
assert.equal(formatDateOfBirth('2026-11-29 08:15:30+08:00'), 'Nov 29, 2026');
assert.equal(formatDateOfBirth('1900-02-29'), '—');
assert.equal(formatDateOfBirth('2026-13-01'), '—');
assert.equal(formatDateOfBirth('not a date'), '—');
assert.equal(formatDateOfBirth(null), '—');
assert.equal(formatDateOfBirth(''), '—');

assert.equal(formatConsentDate('1990-04-09'), 'Apr 09, 1990');
assert.equal(formatConsentDate('2026-11-29T16:30:00.000Z'), 'Nov 30, 2026');
assert.equal(formatConsentDate('2026-11-30T00:30:00+08:00'), 'Nov 30, 2026');
assert.equal(formatConsentDate('2026-11-29 16:30:00'), 'Nov 30, 2026');
assert.equal(formatConsentDate('2026-02-29T00:00:00Z'), '—');
assert.equal(formatConsentDate('2026-11-29T25:00:00Z'), '—');
assert.equal(formatConsentDate('invalid'), '—');
assert.equal(formatConsentDate(null), '—');
assert.equal(formatConsentDate(''), '—');

const recordsSource = await readFile(new URL('../frontend/src/pages/Records.jsx', import.meta.url), 'utf8');
assert.match(recordsSource, /module === 'patients' && f\.key === 'birth_date'[\s\S]*?formatDateOfBirth\(detail\.birth_date\)/);
assert.match(recordsSource, /module === 'patients' && f\.key === 'consent_date'[\s\S]*?formatConsentDate\(detail\.consent_date\)/);
assert.match(recordsSource, /module === 'patients' && f\.key === 'consent_date'[\s\S]*?formatConsentDate\(r\[f\.key\]\)/);
const profileSource = await readFile(new URL('../frontend/src/pages/Profile.jsx', import.meta.url), 'utf8');
assert.match(profileSource, /tab === 'patients' && f\.key === 'consent_date'[\s\S]*?formatConsentDate\(r\[f\.key\]\)/);

console.log('PASS: DOB date-only preservation and consent date PHT conversion, leap dates, and invalid/missing values');
