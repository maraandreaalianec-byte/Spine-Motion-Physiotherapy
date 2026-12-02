import React from 'react';
import { clinicName, signature } from '../services/reminderTemplates';

export default function ReminderText({ message = '', className }) {
    if (!message.endsWith(signature)) return <p className={className}>{message}</p>;
    return <p className={className}>
        {message.slice(0, -signature.length)}{'Thank you,\n'}<strong>{clinicName}</strong>{' Clinic'}
    </p>;
}
