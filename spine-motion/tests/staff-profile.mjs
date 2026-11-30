import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { formatAccountRole, getUserInitials, profilePictureError } from '../frontend/src/services/profile.js';

assert.equal(getUserInitials('Alex Morgan'), 'AM');
assert.equal(getUserInitials(' alex '), 'A');
assert.equal(formatAccountRole('STAFF'), 'Staff');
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
const page = await readFile(new URL('../frontend/src/pages/StaffProfile.jsx', import.meta.url), 'utf8');
const backend = await readFile(new URL('../backend/src/main/java/ph/spinemotion/ClinicApi.java', import.meta.url), 'utf8');
const styles = await readFile(new URL('../frontend/src/styles/global.css', import.meta.url), 'utf8');
assert.match(app, /user\.role === 'STAFF'[\s\S]*StaffProfile/);
assert.match(app, /user\.role === 'STAFF'[\s\S]*Navigate to="\/profile"/);
assert.match(layout, /staff \? <NavLink to="\/profile"/);
assert.match(layout, /!staff && <NavLink to="\/password"/);
for (const label of ['Full Name', 'Username', 'Email Address', 'Contact Number', 'Account Role']) {
    assert.ok(page.includes(label), `Missing profile field: ${label}`);
}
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

console.log('PASS: staff profile routing, account fields, image validation, responsive avatar styling, and password feedback');
