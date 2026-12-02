export const timingOptions = [2880, 1440, 720, 120, 60, 30, 15];
export const clinicName = 'Spine & Motion Physiotherapy';
export const signature = 'Thank you,\n' + clinicName + ' Clinic';

export function reminderTiming(minutes) {
    const n = Number(minutes);
    if (n % 60) return n + ' minute' + (n === 1 ? '' : 's') + ' before';
    const hours = n / 60;
    return hours + ' hour' + (hours === 1 ? '' : 's') + ' before';
}

export function renderNotification(text, values) {
    const message = renderReminder(text, values)
        .replace(/^(?:[\t ]*Thank you,[\t ]*\r?\n)?[\t ]*(?:\*\*)?Spine & Motion Physiotherapy(?:\*\*)?(?:[\t ]+Clinic)?[\t ]*(?:\r?\n|$)/gim, '')
        .trim();
    return message ? message + '\n\n' + signature : '';
}

export function renderReminder(text, values) {
    return String(text ?? '').replace(/^Dear[ \t]*,/i, 'Dear {{patient_name}},')
        .replace(/(?<!\{)(?:\{\{\s*([a-z_]+)\s*}}|\{(date|time)})(?!})/g, (token, key, legacy) => {
            const field = key || (legacy === 'date' ? 'appointment_date' : 'appointment_time');
            return Object.hasOwn(values, field) ? values[field] : token;
        }).trim();
}

