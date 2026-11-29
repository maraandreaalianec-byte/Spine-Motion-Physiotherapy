import { appointmentDateValue, appointmentTimeValue } from './appointmentDisplay.js';

export function resolveAppointmentServiceId(serviceName, services) {
    const name = serviceName.trim().toLowerCase();
    if (!name) {
        throw new Error('Select a service.');
    }

    const matches = services.filter(service =>
        String(service.name || '').trim().toLowerCase() === name
    );
    if (matches.length === 0) {
        throw new Error(`${serviceName} needs to be added in Services and rates with an approved rate before scheduling.`);
    }
    if (matches.length > 1) {
        throw new Error(`Duplicate ${serviceName} records exist in Services and rates. Resolve them before scheduling.`);
    }
    return String(matches[0].id);
}

export function appointmentPayload(values, services, currentAppointment) {
    const serviceName = String(values.service_id || '');
    const serviceId = currentAppointment && serviceName === currentAppointment.service_name
        ? String(currentAppointment.service_id)
        : resolveAppointmentServiceId(serviceName, services);
    const payload = { ...values, service_id: serviceId };
    if (!currentAppointment) return payload;
    return Object.fromEntries(Object.entries(payload).filter(([key, value]) => {
        const previous = currentAppointment[key];
        if (key === 'visit_date') return appointmentDateValue(value) !== appointmentDateValue(previous);
        if (key === 'visit_time') return appointmentTimeValue(value) !== appointmentTimeValue(previous);
        return String(value ?? '') !== String(previous ?? '');
    }));
}
