import React, { useState, useEffect, useCallback, useRef } from 'react';
import { Routes, Route, Navigate, useLocation, useNavigate } from 'react-router-dom';
import { api, logout, checkHealth } from './services/api';
import modules from './services/modules.json';
import Layout from './components/Layout';
import Messages from './pages/Messages';
import Dashboard from './pages/Dashboard';
import Records from './pages/Records';
import Reminders from './pages/Reminders';
import Expenses from './pages/Expenses';
import ExpenseCategories from './pages/ExpenseCategories';
import RecurringExpenses from './pages/RecurringExpenses';
import TreatmentNotes from './pages/TreatmentNotes';
import Reports from './pages/Reports';
import Profile from './pages/Profile';
import AccountProfile from './pages/AccountProfile';
import { Audit, Imports, StaffPermissions } from './pages/Admin';
import UserManagement from './pages/UserManagement';
import Auth from './pages/Auth';
import { canView, canViewReports } from './services/permissions';
export default function App() {
    // Track the signed-in user and check whether a session already exists.
    const [user, setUser] = useState(null), [ready, setReady] = useState(false);
    const [connectionError, setConnectionError] = useState('');
    const nav = useNavigate();
    const { pathname } = useLocation();
    const pendingAccess = useRef(null);
    const refreshAccess = useCallback((replacePending = false) => {
        const pending = pendingAccess.current;
        if (pending && !replacePending) return pending.promise;
        pending?.controller.abort();
        const controller = new AbortController();
        const request = { controller };
        request.promise = api('/me', { signal: controller.signal }).then(account => {
            if (!controller.signal.aborted) {
                setUser(current => current?.id === account.id ? account : current);
            }
        }).catch(error => {
            if (!controller.signal.aborted) throw error;
        }).finally(() => {
            if (pendingAccess.current === request) pendingAccess.current = null;
        });
        pendingAccess.current = request;
        return request.promise;
    }, []);

    useEffect(() => {
        let active = true;
        const expired = () => {
            pendingAccess.current?.controller.abort();
            pendingAccess.current = null;
            setUser(null);
        };
        window.addEventListener('clinic-session-expired', expired);
        // Refresh permission changes when the window becomes active, without polling
        // and extending the inactivity timeout in the background.
        const refreshUser = () => { refreshAccess().catch(() => {}); };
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
            pendingAccess.current?.controller.abort();
            pendingAccess.current = null;
            window.removeEventListener('clinic-session-expired', expired);
            window.removeEventListener('focus', refreshUser);
            window.removeEventListener('clinic-permissions-changed', refreshUser);
        };
    }, [refreshAccess]);
    useEffect(() => {
        if (ready && user?.role === 'STAFF' && ['/notes', '/programs'].includes(pathname.replace(/\/$/, ''))) {
            window.dispatchEvent(new Event('clinic-permissions-changed'));
        }
    }, [ready, user?.id, user?.role, pathname]);
    if (!ready)
        return <p className="empty">Opening clinic workspace…</p>;
    if (!user) {
        return <>
            {connectionError && <div role="alert" className="connection-warning">{connectionError} <button type="button" onClick={() => window.location.reload()}>Retry connection</button></div>}
            <Auth onLogin={u => {
                pendingAccess.current?.controller.abort();
                pendingAccess.current = null;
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
    const accessKey = JSON.stringify([user.id, user.role, user.permissions, user.clinical_notes_access]);
    const refreshAccount = () => refreshAccess(true);
    return <Layout key={accessKey} user={user} onLogout={async () => {
        pendingAccess.current?.controller.abort();
        pendingAccess.current = null;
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
            {allowed.filter(m => m !== 'categories').map(m => <Route
                key={m}
                path={'/' + m}
                element={m === 'messages' ? <Messages user={user}/> : m === 'notes'
                    ? <TreatmentNotes user={user} refreshAccess={refreshAccount}/>
                    : m === 'expenses' ? <Expenses user={user}/>
                    : m === 'recurring' ? <RecurringExpenses user={user}/>
                    : m === 'reminders' ? <Reminders user={user}/>
                    : m === 'users' ? <UserManagement user={user} refreshAccount={refreshAccount}/>
                    : m === 'patients' && patient
                        ? <>
                            <AccountProfile user={user} onProfileUpdated={refreshAccount}/>
                            <Records key={m} module={m} user={user} refreshAccess={refreshAccount}/>
                        </>
                        : <Records key={m} module={m} user={user} refreshAccess={refreshAccount}/>}
            />)}
            {canView(user, 'categories') && <Route path="/categories" element={<ExpenseCategories user={user}/>}/>}
            {!patient && canView(user, 'patients') && <Route path="/patients/:id" element={<Profile user={user}/>}/>}
            <Route path="/profile" element={patient
                ? <Navigate to="/patients" replace/>
                : <AccountProfile user={user} onProfileUpdated={refreshAccount}/>}/>
            <Route path="/password" element={<Navigate to={patient ? '/patients' : '/profile'} replace/>}/>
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
