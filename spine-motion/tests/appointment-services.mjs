import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import {
    appointmentPayload,
    resolveAppointmentServiceId,
} from '../frontend/src/services/appointmentServices.js';

const configuredServices = [
    { id: 21, name: 'Physical Therapy' },
    { id: 22, name: 'Scoliosis Therapy' },
];
const request = appointmentPayload({
    patient_id: '4',
    service_id: 'Scoliosis Therapy',
    visit_date: '2026-11-28',
}, configuredServices);
assert.equal(request.service_id, '22');
assert.equal(request.patient_id, '4');

const physicalTherapyRequest = appointmentPayload({
    patient_id: '4',
    service_id: 'Physical Therapy',
}, configuredServices);
assert.equal(physicalTherapyRequest.service_id, '21');
assert.equal(physicalTherapyRequest.patient_id, '4');
assert.equal(appointmentPayload({ service_id: 'Schroth Therapy' }, [
    ...configuredServices, { id: 23, name: 'Schroth Therapy' },
]).service_id, '23');
assert.deepEqual(appointmentPayload({ service_id: 'Legacy service', visit_date: '2026-11-28', visit_time: '17:30', meeting_link: '' }, [],
    { service_id: 99, service_name: 'Legacy service', visit_date: '2026-11-28T00:00:00+08:00', visit_time: '17:30:00',
        meeting_link: 'https://meet.example.com/old' }), { meeting_link: '' });
assert.equal(appointmentPayload({ service_id: 'Physical Therapy' }, configuredServices,
    { service_id: 99, service_name: 'Legacy service' }).service_id, '21');

assert.throws(
    () => resolveAppointmentServiceId('Physical Therapy', configuredServices.slice(1)),
    /add.*Services and rates/i,
);
assert.throws(
    () => resolveAppointmentServiceId('Physical Therapy', [
        ...configuredServices,
        { id: 23, name: 'physical therapy ' },
    ]),
    /Duplicate/i,
);
assert.throws(
    () => appointmentPayload({ service_id: '' }, configuredServices),
    /Select a service/,
);

const moduleDefinitions = JSON.parse(await readFile(
    new URL('../frontend/src/services/modules.json', import.meta.url), 'utf8',
));
assert.equal(moduleDefinitions.appointments.fields.find(field => field.key === 'service_id').required, true);

const recordsSource = await readFile(new URL('../frontend/src/pages/Records.jsx', import.meta.url), 'utf8');
assert.match(recordsSource, /<option value="">Select a service<\/option>/);
assert.match(recordsSource, /id={f\.key} required={f\.required}/);
assert.match(recordsSource, /v = appointmentPayload\(v, refs\.services \|\| \[\], current\)/);
assert.match(recordsSource, /!canView\(user, 'services'\)/);
assert.match(recordsSource, /Your account needs View access to Services and rates/);
assert.match(recordsSource, /Object\.prototype\.hasOwnProperty\.call\(data, '\/records\/services'\)/);
assert.match(recordsSource, /Services and rates data is unavailable/);
assert.match(recordsSource, /body: JSON\.stringify\(v\)/);
assert.match(recordsSource, /\$\{formatAppointmentDate\(o\.visit_date\)\} · \$\{o\.service_name\}/);
const calendarSource = await readFile(new URL('../frontend/src/components/Calendar.jsx', import.meta.url), 'utf8');
assert.match(calendarSource, /appointment\.service_name/);
const displaySource = await readFile(new URL('../frontend/src/components/Common.jsx', import.meta.url), 'utf8');
assert.match(displaySource, /field\.key === 'appointment_id' && match/);
assert.match(displaySource, /field\.key === 'service_id' && record\?\.service_name/);
console.log('PASS: appointment service choices, required selection, and service_id request mapping');
