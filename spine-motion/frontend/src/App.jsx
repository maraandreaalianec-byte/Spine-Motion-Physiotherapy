import React, { useState, useEffect } from 'react';
import { Routes, Route, Navigate, useNavigate } from 'react-router-dom';
import { api, logout, checkHealth } from './services/api';
import modules from './services/modules.json';
import Layout from './components/Layout';
import Messages from './pages/Messages';
import Dashboard from './pages/Dashboard';
import Records from './pages/Records';
import Reports from './pages/Reports';
import Profile from './pages/Profile';
import { Audit, Imports, Password, StaffPermissions } from './pages/Admin';
import Auth from './pages/Auth';
import { canView, canViewReports } from './services/permissions';
export default function App() {
    // Track the signed-in user and check whether a session already exists.
    const [user, setUser] = useState(null), [ready, setReady] = useState(false);
    const [connectionError, setConnectionError] = useState('');
    const nav = useNavigate();
    useEffect(() => {
        let active = true;
        const expired = () => {
            setUser(null);
        };
        window.addEventListener('clinic-session-expired', expired);
        // Refresh permission changes when the window becomes active, without polling
        // and extending the inactivity timeout in the background.
        const refreshUser = () => api('/me').then(value => {
            if (active) setUser(value);
        }).catch(() => {});
        window.addEventListener('focus', refreshUser);
        window.addEventListener('clinic-permissions-changed', refreshUser);
        checkHealth().then(() => api('/me')).then(value => {
            if (active) setUser(value);
        }).catch(error => {
            if (active && error.status !== 401) setConnectionError(error.message);
        }).finally(() => {
            if (active) setReady(true);
        });
        return () => {
            active = false;
            window.removeEventListener('clinic-session-expired', expired);
            window.removeEventListener('focus', refreshUser);
            window.removeEventListener('clinic-permissions-changed', refreshUser);
        };
    }, []);
    if (!ready)
        return <p className="empty">Opening clinic workspace…</p>;
    if (!user) {
        return <>
            {connectionError && <div role="alert" className="connection-warning">{connectionError} <button type="button" onClick={() => window.location.reload()}>Retry connection</button></div>}
            <Auth onLogin={u => {
                setConnectionError('');
                setUser(u);
                nav('/', { replace: true });
            }}/>
        </>;
    }
    const owner = user.role === 'OWNER', patient = user.role === 'PATIENT';
    // Available record pages depend on the authenticated user role.
    const allowed = Object.keys(modules).filter(module => canView(user, module));
    // Remount protected pages when a role or permission set changes.
    const accessKey = JSON.stringify([user.id, user.role, user.permissions]);
    return <Layout key={accessKey} user={user} onLogout={async () => {
        try {
            await logout();
            setUser(null);
            nav('/', { replace: true });
        }
        catch (e) {
            if (e.status === 401) {
                setUser(null);
                nav('/', { replace: true });
            } else alert(e.message);
        }
    }}>
        <Routes>
            <Route path="/" element={<Dashboard user={user}/>}/>
            {allowed.map(m => <Route
                key={m}
                path={'/' + m}
                element={m === 'messages' ? <Messages user={user}/> : <Records key={m} module={m} user={user}/>}
            />)}
            {!patient && canView(user, 'patients') && <Route path="/patients/:id" element={<Profile user={user}/>}/>}
            <Route path="/password" element={<Password />}/>
            {canViewReports(user) && <Route path="/reports" element={<Reports user={user}/>}/>}
            {owner && <>
                <Route path="/permissions" element={<StaffPermissions />}/>
                <Route path="/imports" element={<Imports />}/>
                <Route path="/audit" element={<Audit />}/>
            </>}
            <Route path="*" element={<Navigate to="/" replace/>}/>
        </Routes>
    </Layout>;
}
