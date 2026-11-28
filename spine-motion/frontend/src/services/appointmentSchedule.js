export const CLINIC_TIME_ZONE = 'Asia/Manila';

function makeTimeSlots(openMinute, closeMinute) {
    const slots = [];
    for (let minutes = openMinute; minutes < closeMinute; minutes += 30) {
        const hour = Math.floor(minutes / 60);
        const minute = minutes % 60;
        const displayHour = hour % 12 || 12;
        const period = hour < 12 ? 'AM' : 'PM';
        slots.push({
            value: `${String(hour).padStart(2, '0')}:${String(minute).padStart(2, '0')}`,
            label: `${displayHour}:${String(minute).padStart(2, '0')} ${period}`,
        });
    }
    return slots;
}

export function clinicScheduleForDate(date) {
    if (!date) {
        return {
            day: '',
            closed: false,
            hours: 'Select an appointment date to see clinic hours.',
            times: [],
        };
    }

    const dateAtNoonUtc = new Date(`${date}T12:00:00.000Z`);
    if (Number.isNaN(dateAtNoonUtc.getTime())) {
        return {
            day: '',
            closed: false,
            hours: 'Select a valid appointment date to see clinic hours.',
            times: [],
        };
    }

    const day = new Intl.DateTimeFormat('en-US', {
        weekday: 'long',
        timeZone: CLINIC_TIME_ZONE,
    }).format(dateAtNoonUtc);

    if (day === 'Sunday') {
        return {
            day,
            closed: true,
            hours: 'Clinic is closed on Sundays.',
            times: [],
        };
    }

    const saturday = day === 'Saturday';
    const openMinute = saturday ? 9 * 60 : 18 * 60;
    const closeMinute = saturday ? 18 * 60 : 20 * 60;
    const hours = saturday ? '9:00 AM–6:00 PM' : '6:00 PM–8:00 PM';
    return {
        day,
        closed: false,
        hours: `${day} clinic hours: ${hours}.`,
        times: makeTimeSlots(openMinute, closeMinute),
    };
}

export function isClinicAppointmentTime(date, time) {
    const text = String(time || '');
    if (!/^\d{2}:\d{2}(?::00(?:\.0+)?)?$/.test(text)) return false;
    const value = text.slice(0, 5);
    return clinicScheduleForDate(date).times.some(slot => slot.value === value);
}

export function isSameAppointmentTime(left, right) {
    const normalize = time => String(time || '').replace(/\.0+$/, '').replace(/^(\d{2}:\d{2}):00$/, '$1');
    return normalize(left) === normalize(right);
}
