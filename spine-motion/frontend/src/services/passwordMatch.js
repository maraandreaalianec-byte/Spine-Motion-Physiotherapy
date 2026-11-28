export function getPasswordMatchState(password, confirmation) {
    if (!confirmation) return 'incomplete';
    return password === confirmation ? 'match' : 'mismatch';
}
