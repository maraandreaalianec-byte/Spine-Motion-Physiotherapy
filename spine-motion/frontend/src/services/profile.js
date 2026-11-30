const PROFILE_PICTURE_TYPES = new Set(['image/jpeg', 'image/png', 'image/webp', 'image/jpg']);
const PROFILE_PICTURE_EXTENSIONS = new Set(['jpg', 'jpeg', 'png', 'webp']);
const MAX_PROFILE_PICTURE_BYTES = 5 * 1024 * 1024;

export function getUserInitials(name) {
    return String(name ?? '')
        .trim()
        .split(/\s+/)
        .slice(0, 2)
        .map(part => Array.from(part)[0]?.toUpperCase() || '')
        .join('') || '?';
}

export function formatAccountRole(role) {
    const value = String(role || '').trim().toLowerCase();
    return value ? value.charAt(0).toUpperCase() + value.slice(1) : 'Account';
}

export function profilePictureError(file) {
    if (!file || file.size === 0) return 'Choose a profile picture.';
    if (file.size > MAX_PROFILE_PICTURE_BYTES) return 'Profile picture must be 5 MB or smaller.';
    const extension = String(file.name || '').split('.').pop().toLowerCase();
    const mimeType = String(file.type || '').toLowerCase();
    if ((mimeType && !PROFILE_PICTURE_TYPES.has(mimeType))
        || (!mimeType && !PROFILE_PICTURE_EXTENSIONS.has(extension))) {
        return 'Unsupported image format. Use JPG, JPEG, PNG, or WebP.';
    }
    return '';
}
