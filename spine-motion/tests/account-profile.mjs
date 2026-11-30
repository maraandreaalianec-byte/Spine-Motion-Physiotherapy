import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { formatAccountRole, getUserInitials, profilePictureError } from '../frontend/src/services/profile.js';

assert.equal(getUserInitials('Alex Morgan'), 'AM');
assert.equal(getUserInitials(' alex '), 'A');
assert.equal(getUserInitials('  Maria   Andrea Santos '), 'MA');
assert.equal(getUserInitials('Juan Dela Cruz'), 'JD');
assert.equal(getUserInitials('Sharmaine Aura M. Lago'), 'SA');
assert.equal(getUserInitials(null), '?');
assert.equal(formatAccountRole('STAFF'), 'Staff');
assert.equal(formatAccountRole('PATIENT'), 'Patient');
assert.equal(formatAccountRole('OWNER'), 'Owner');
assert.equal(profilePictureError({ name: 'portrait.webp', type: 'image/webp', size: 5 * 1024 * 1024 }), '');
assert.equal(profilePictureError({ name: 'portrait.jpeg', type: '', size: 120 }), '');
assert.equal(profilePictureError({ name: 'portrait.gif', type: 'image/gif', size: 120 }),
    'Unsupported image format. Use JPG, JPEG, PNG, or WebP.');
assert.equal(profilePictureError({ name: 'portrait.png', type: 'image/png', size: 5 * 1024 * 1024 + 1 }),
    'Profile picture must be 5 MB or smaller.');
assert.equal(profilePictureError({ name: 'empty.png', type: 'image/png', size: 0 }),
    'Choose a profile picture.');

const app = await readFile(new URL('../frontend/src/App.jsx', import.meta.url), 'utf8');
const layout = await readFile(new URL('../frontend/src/components/Layout.jsx', import.meta.url), 'utf8');
const page = await readFile(new URL('../frontend/src/pages/AccountProfile.jsx', import.meta.url), 'utf8');
const backend = await readFile(new URL('../backend/src/main/java/ph/spinemotion/ClinicApi.java', import.meta.url), 'utf8');
const styles = await readFile(new URL('../frontend/src/styles/global.css', import.meta.url), 'utf8');
assert.match(app, /m === 'patients' && patient[\s\S]*<AccountProfile user=\{user\}[\s\S]*<Records/);
assert.match(app, /path="\/profile" element=\{patient[\s\S]*Navigate to="\/patients"/);
assert.match(app, /path="\/password" element=\{<Navigate to=\{patient \? '\/patients' : '\/profile'\}/);
assert.match(layout, /const profilePath = patient \? '\/patients' : '\/profile'/);
assert.match(layout, /<NavLink to=\{profilePath\} className="sidefoot-profile"/);
assert.doesNotMatch(layout, /Change password/);
for (const label of ['Full Name', 'Username', 'Email Address', 'Contact Number', 'Account Role']) {
    assert.ok(page.includes(label), `Missing profile field: ${label}`);
}
assert.match(page, /patientRecord\?\.email/);
assert.match(page, /patientRecord\?\.mobile/);
for (const message of [
    'Current password is incorrect.',
    'Passwords do not match.',
    'Passwords match.',
    'New password must be different from your current password.',
    'Password changed successfully.',
]) {
    assert.ok(page.includes(message) || backend.includes(message), `Missing password feedback: ${message}`);
}
assert.match(page, /aria-label=\{`\$\{visible \? 'Hide' : 'Show'\}/);
assert.match(styles, /\.staff-profile-grid[\s\S]*@media \(max-width: 760px\)/);
assert.match(styles, /\.user-avatar img[\s\S]*object-fit: cover/);

console.log('PASS: shared role profile routing, patient record integration, account fields, image validation, and password feedback');
