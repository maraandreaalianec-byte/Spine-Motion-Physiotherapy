import assert from 'node:assert/strict';
import { activatePatient, api, checkHealth, login, register } from '../frontend/src/services/api.js';

let queue = [];
let calls = [];
const events = [];
globalThis.window = { dispatchEvent: event => events.push(event.type) };
globalThis.fetch = async (url, options) => {
    calls.push({ url, options });
    const next = queue.shift();
    assert.ok(next, `Unexpected request ${url}`);
    if (next.error) throw next.error;
    return new Response(JSON.stringify(next.body), { status: next.status || 200 });
};
const ready = { backend: true, database: true, schema: true, ready: true };
queue = [{ body: ready }];
assert.deepEqual(await checkHealth(), ready);
queue = [{ status: 503, body: { backend: true, database: false, schema: false, ready: false } }];
await assert.rejects(checkHealth, /PostgreSQL is unavailable/);
queue = [{ status: 503, body: { backend: true, database: true, schema: false, ready: false } }];
await assert.rejects(checkHealth, /schema is not ready/);
queue = [{ error: new Error('network') }];
await assert.rejects(checkHealth, /Cannot reach/);
queue = [{ status: 401, body: { message: 'Please sign in' } }];
await assert.rejects(() => api('/me'), error => error.status === 401);
assert.ok(events.includes('clinic-session-expired'));
const user = { id: 12, role: 'PATIENT', patient_id: 34 };
for (const action of [() => login('test', 'fictional-password', 'patient'), () => register({ username: 'test' }), () => activatePatient({})]) {
    queue = [{ body: { token: 'test-token' } }, { body: user }, { body: user }];
    calls = [];
    assert.deepEqual(await action(), user);
    assert.deepEqual(calls.map(call => call.url), ['/api/csrf', calls[1].url, '/api/me']);
    assert.equal(calls[1].options.headers['X-CSRF-TOKEN'], 'test-token');
    assert.equal(calls[1].options.credentials, 'same-origin');
}
const activation = { activationRequired: true, name: 'Fictional Patient' };
calls = [];
queue = [{ body: { token: 'test-token' } }, { body: activation }];
assert.deepEqual(await login('Fictional Patient', '123456', 'patient'), activation);
assert.deepEqual(calls.map(call => call.url), ['/api/csrf', '/api/login']);
const previousEvents = events.length;
queue = [{ body: { token: 'test-token' } }, { status: 401, body: { message: 'Activation session expired' } }];
await assert.rejects(() => activatePatient({}), /Activation session expired/);
assert.equal(events.length, previousEvents);
console.log('PASS: health status distinctions, network errors, session expiry, CSRF, login and registration session confirmation (mock HTTP).');
