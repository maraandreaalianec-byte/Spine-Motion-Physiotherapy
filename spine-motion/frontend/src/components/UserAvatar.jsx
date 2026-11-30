import React, { useState } from 'react';
import { getUserInitials } from '../services/profile';

export default function UserAvatar({ user, previewUrl = '', size = '', accountId, clinic = false }) {
    const path = accountId == null ? '/api/profile-picture' : '/api/profile-pictures/' + encodeURIComponent(accountId);
    const imageUrl = previewUrl || (clinic ? '/favicon.png' : user?.profile_picture_updated_at
        ? `${path}?v=${encodeURIComponent(String(user.profile_picture_updated_at))}`
        : '');
    const [failedUrl, setFailedUrl] = useState('');

    return <span className={`user-avatar${size ? ` user-avatar-${size}` : ''}${clinic ? ' user-avatar-clinic' : ''}`} aria-hidden="true">
        {getUserInitials(user?.name)}
        {imageUrl && failedUrl !== imageUrl && <img key={imageUrl} src={imageUrl} alt=""
            onError={() => setFailedUrl(imageUrl)} />}
    </span>;
}
