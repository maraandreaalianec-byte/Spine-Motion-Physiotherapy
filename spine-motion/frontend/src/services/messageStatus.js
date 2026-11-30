export function messageStatus(message) {
    if (message.seen_at) return 'Seen';
    if (message.delivered_at) return 'Delivered';
    return 'Sent';
}

export function isIncomingMessage(message, role) {
    const currentSide = role === 'PATIENT' ? 'PATIENT' : 'CLINIC';
    return message.sender_side !== currentSide;
}

export function messageSenderRole(message, currentRole) {
    const senderRole = String(message.sender_role || '').toUpperCase();
    if (['OWNER', 'STAFF', 'PATIENT'].includes(senderRole)) return senderRole;
    if (message.owned && ['OWNER', 'STAFF', 'PATIENT'].includes(currentRole)) return currentRole;
    return message.sender_side === 'PATIENT' ? 'PATIENT' : null;
}

export function mergeMessageUpdates(current, incoming) {
    const byId = new Map(current.map(message => [String(message.id), message]));
    for (const message of incoming) {
        const key = String(message.id);
        const previous = byId.get(key);
        byId.set(key, {
            ...previous,
            ...message,
            delivered_at: previous?.delivered_at || message.delivered_at || null,
            seen_at: previous?.seen_at || message.seen_at || null,
        });
    }
    return [...byId.values()].sort((left, right) => Number(left.id) - Number(right.id));
}
