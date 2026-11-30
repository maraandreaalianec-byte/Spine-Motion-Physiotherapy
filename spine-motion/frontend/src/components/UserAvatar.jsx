import React, { useState } from 'react';
import { getUserInitials } from '../services/profile';

export default function UserAvatar({ user, previewUrl = '', size = '' }) {
    const imageUrl = previewUrl || (user.profile_picture_updated_at
        ? `/api/profile-picture?v=${encodeURIComponent(String(user.profile_picture_updated_at))}`
        : '');
    const [failedUrl, setFailedUrl] = useState('');

    return <span className={`user-avatar ${size ? `user-avatar-${size}` : ''}`.trim()} aria-hidden="true">
        {getUserInitials(user.name)}
        {imageUrl && failedUrl !== imageUrl && <img src={imageUrl} alt=""
            onError={() => setFailedUrl(imageUrl)} />}
    </span>;
}
