import { appointmentDateValue, appointmentTimeValue } from './appointmentDisplay.js';

export function resolveAppointmentServiceId(serviceId, services) {
    const id = String(serviceId ?? '');
    if (!id) throw new Error('Select a service.');
    if (!services.some(service => service.active !== false && String(service.id) === id)) {
        throw new Error('Select a service configured in Services and rates.');
    }
    return id;
}

export function appointmentPayload(values, services, currentAppointment) {
    const selectedId = String(values.service_id ?? '');
    const serviceId = currentAppointment && selectedId === String(currentAppointment.service_id)
        ? selectedId : resolveAppointmentServiceId(selectedId, services);
    const payload = { ...values, service_id: serviceId };
    if (String(currentAppointment?.service_id ?? '') !== serviceId) {
        const rate = services.find(service => String(service.id) === serviceId)?.rate;
        if (rate != null) payload.expected_service_rate = String(rate);
    }
    if (!currentAppointment) return payload;
    return Object.fromEntries(Object.entries(payload).filter(([key, value]) => {
        const previous = currentAppointment[key];
        if (key === 'visit_date') return appointmentDateValue(value) !== appointmentDateValue(previous);
        if (key === 'visit_time') return appointmentTimeValue(value) !== appointmentTimeValue(previous);
        return String(value ?? '') !== String(previous ?? '');
    }));
}
