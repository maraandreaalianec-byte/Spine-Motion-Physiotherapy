export const APPOINTMENT_SERVICE_NAMES = Object.freeze([
    'Physical Therapy',
    'Scoliosis Therapy',
]);

export function resolveAppointmentServiceId(serviceName, services) {
    if (!APPOINTMENT_SERVICE_NAMES.includes(serviceName)) {
        throw new Error('Select Physical Therapy or Scoliosis Therapy.');
    }

    const matches = services.filter(service =>
        String(service.name || '').trim().toLowerCase() === serviceName.toLowerCase()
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
    let serviceId;
    if (APPOINTMENT_SERVICE_NAMES.includes(serviceName)) {
        serviceId = resolveAppointmentServiceId(serviceName, services);
    } else if (currentAppointment && serviceName === String(currentAppointment.service_name || '')) {
        serviceId = String(currentAppointment.service_id);
    } else {
        throw new Error('Select Physical Therapy or Scoliosis Therapy.');
    }
    return { ...values, service_id: serviceId };
}
