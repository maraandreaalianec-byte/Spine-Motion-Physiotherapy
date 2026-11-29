import React, { useState } from 'react';

export default function StaffAccessNotice({ moduleName, authorization, refreshAccess }) {
    const [refreshing, setRefreshing] = useState(false);
    const [error, setError] = useState('');

    async function refresh() {
        if (refreshing) return;
        setRefreshing(true);
        setError('');
        try {
            await refreshAccess();
        } catch {
            setError('Unable to refresh access. Please try again.');
        } finally {
            setRefreshing(false);
        }
    }

    return <div className="notice staff-access-notice">
        <p>You have view-only access to {moduleName}. Contact the clinic owner to request {authorization} authorization.</p>
        <button type="button" className="btn outline" disabled={refreshing} onClick={refresh}>
            {refreshing ? 'Refreshing access…' : 'Refresh access'}
        </button>
        {error && <p className="staff-access-error" role="alert">{error}</p>}
    </div>;
}
