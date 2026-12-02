import assert from 'node:assert/strict';
import { reminderTiming, renderNotification, renderReminder, signature } from '../frontend/src/services/reminderTemplates.js';

assert.equal(reminderTiming(1440), '24 hours before');
assert.equal(reminderTiming('60.00'), '1 hour before');
assert.equal(reminderTiming(15), '15 minutes before');
assert.equal(renderReminder('Hello {{patient_name}}, {date} at {time}.', {
    patient_name: 'Sample Patient', appointment_date: 'December 5, 2026', appointment_time: '10:00 AM',
}), 'Hello Sample Patient, December 5, 2026 at 10:00 AM.');
assert.equal(renderReminder('Dear ,\nYour clinic visit is coming up.', { patient_name: 'Sample Patient' }),
    'Dear Sample Patient,\nYour clinic visit is coming up.');
assert.equal(renderReminder('Details: {{meeting_link}}', { meeting_link: '' }), 'Details:');
assert.equal(renderNotification('Dear {{patient_name}},\r\nThank you,\r\n**Spine & Motion Physiotherapy** Clinic\n' + signature,
    { patient_name: 'Chosen Patient' }), 'Dear Chosen Patient,\n\n' + signature);
assert.equal(renderNotification('Remember your visit.', {}), 'Remember your visit.\n\n' + signature);
console.log('PASS: readable reminder lead times and in-app template preview.');
