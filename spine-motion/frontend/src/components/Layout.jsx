import React, { useState } from 'react';
import { NavLink, useLocation } from 'react-router-dom';
import { canView, canViewReports } from '../services/permissions';
import { formatAccountRole, getUserInitials } from '../services/profile';
import UserAvatar from './UserAvatar';

const ICON_PATHS = {
    home: 'M3 10.5 12 3l9 7.5V20a1 1 0 0 1-1 1h-5v-6H9v6H4a1 1 0 0 1-1-1v-9.5Z',
    patients: 'M16 21v-2a4 4 0 0 0-4-4H6a4 4 0 0 0-4 4v2M9 11a4 4 0 1 0 0-8 4 4 0 0 0 0 8Zm13 10v-2a4 4 0 0 0-3-3.87M16 3.13a4 4 0 0 1 0 7.75',
    calendar: 'M8 2v4M16 2v4M3 10h18M5 4h14a2 2 0 0 1 2 2v14a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2V6a2 2 0 0 1 2-2Z',
    notes: 'M14 2H6a2 2 0 0 0-2 2v16a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2V8l-6-6Zm0 0v6h6M8 13h8M8 17h5',
    programs: 'M9 11l3 3L22 4M21 12v7a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2V5a2 2 0 0 1 2-2h11',
    exercises: 'M12 20V10M18 20V4M6 20v-4',
    messages: 'M21 15a2 2 0 0 1-2 2H7l-4 4V5a2 2 0 0 1 2-2h14a2 2 0 0 1 2 2v10Z',
    bills: 'M4 3h16a1 1 0 0 1 1 1v17l-3-2-3 2-3-2-3 2-3-2-3 2V4a1 1 0 0 1 1-1Zm4 6h8M8 13h6',
    payments: 'M2 7h20v12a2 2 0 0 1-2 2H4a2 2 0 0 1-2-2V7Zm0 0V5a2 2 0 0 1 2-2h16a2 2 0 0 1 2 2v2M16 14h2',
    services: 'M12 2 2 7l10 5 10-5-10-5Zm0 15L2 12m20 0-10 5m10-5v5l-10 5-10-5v-5',
    income: 'M23 6l-9.5 9.5-5-5L1 18M17 6h6v6',
    expenses: 'M23 18l-9.5-9.5-5 5L1 6M17 18h6v-6',
    categories: 'M4 6h16M4 12h16M4 18h10',
    recurring: 'M21 12a9 9 0 0 0-9-9 9.75 9.75 0 0 0-6.74 2.74L3 8m0 0V3m0 5h5m-5 4a9 9 0 0 0 9 9 9.75 9.75 0 0 0 6.74-2.74L21 16m0 0v5m0-5h-5',
    reports: 'M3 3v18h18M7 16v-4M12 16V8M17 16v-6',
    alerts: 'M12 9v4m0 4h.01M10.29 3.86 1.82 18a2 2 0 0 0 1.71 3h16.94a2 2 0 0 0 1.71-3L13.71 3.86a2 2 0 0 0-3.42 0Z',
    reminders: 'M12 8v4l3 3m6-3a9 9 0 1 1-18 0 9 9 0 0 1 18 0Z',
    imports: 'M21 15v4a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2v-4M17 8l-5-5-5 5M12 3v12',
    settings: 'M12 15a3 3 0 1 0 0-6 3 3 0 0 0 0 6Zm7.4-2.4a1.65 1.65 0 0 0 .33 1.82l.06.06a2 2 0 1 1-2.83 2.83l-.06-.06a1.65 1.65 0 0 0-1.82-.33 1.65 1.65 0 0 0-1 1.51V21a2 2 0 1 1-4 0v-.09A1.65 1.65 0 0 0 9 19.4a1.65 1.65 0 0 0-1.82.33l-.06.06a2 2 0 1 1-2.83-2.83l.06-.06a1.65 1.65 0 0 0 .33-1.82 1.65 1.65 0 0 0-1.51-1H3a2 2 0 1 1 0-4h.09A1.65 1.65 0 0 0 4.6 9a1.65 1.65 0 0 0-.33-1.82l-.06-.06a2 2 0 1 1 2.83-2.83l.06.06a1.65 1.65 0 0 0 1.82.33H9a1.65 1.65 0 0 0 1-1.51V3a2 2 0 1 1 4 0v.09a1.65 1.65 0 0 0 1 1.51 1.65 1.65 0 0 0 1.82-.33l.06-.06a2 2 0 1 1 2.83 2.83l-.06.06a1.65 1.65 0 0 0-.33 1.82V9c.26.6.79 1 1.51 1H21a2 2 0 1 1 0 4h-.09a1.65 1.65 0 0 0-1.51 1Z',
    audit: 'M9 5H7a2 2 0 0 0-2 2v12a2 2 0 0 0 2 2h10a2 2 0 0 0 2-2V7a2 2 0 0 0-2-2h-2M9 5a2 2 0 0 0 2 2h2a2 2 0 0 0 2-2M9 5a2 2 0 0 1 2-2h2a2 2 0 0 1 2 2m-6 7h6m-6 4h4',
};

function NavIcon({ name }) {
    return (
        <svg className="ico" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.75"
            strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
            <path d={ICON_PATHS[name] || ICON_PATHS.home} />
        </svg>
    );
}

const ROUTE_TITLES = {
    '/': 'Overview',
    '/patients': 'Patient records',
    '/appointments': 'Appointments',
    '/notes': 'Treatment session notes',
    '/programs': 'Exercise programs',
    '/exercises': 'Exercise library',
    '/messages': 'Messages',
    '/bills': 'Billing & payments',
    '/payments': 'Payment history',
    '/services': 'Services & rates',
    '/income': 'Income',
    '/expenses': 'Expenses',
    '/categories': 'Expense categories',
    '/recurring': 'Recurring expenses',
    '/reports': 'Financial reports',
    '/alerts': 'Alerts',
    '/reminders': 'Reminder settings',
    '/imports': 'Import records',
    '/users': 'User management',
    '/permissions': 'Staff permissions',
    '/audit': 'Security & audit log',
    '/password': 'Change password',
    '/profile': 'Profile',
};

export default function Layout({ user, onLogout, children }) {
    const [open, setOpen] = useState(false);
    const { pathname } = useLocation();
    const patient = user.role === 'PATIENT',
        owner = user.role === 'OWNER',
        staff = user.role === 'STAFF';
    const groups = patient
        ? {
              'Patient portal': [
                  ['/', 'home', 'Home'],
                  ['/appointments', 'calendar', 'My appointments'],
                  ['/programs', 'programs', 'My exercises'],
                  ['/messages', 'messages', 'Messages'],
                  ['/bills', 'bills', 'My bills'],
                  ['/payments', 'payments', 'My payments'],
                  ['/patients', 'patients', 'My profile'],
              ],
          }
        : {
              'Clinic care': [
                  ['/', 'home', 'Clinic Dashboard'],
                  ['/appointments', 'calendar', 'Appointments'],
                  ['/patients', 'patients', 'Patient records'],
                  ['/notes', 'notes', 'Treatment notes'],
                  ['/programs', 'programs', 'Exercise programs'],
                  ['/exercises', 'exercises', 'Exercise library'],
                  ['/messages', 'messages', 'Messages'],
              ],
              Finance: [
                  ['/bills', 'bills', 'Billing and payments'],
                  ['/payments', 'payments', 'Payment history'],
                  ['/services', 'services', 'Services and rates'],
                  ['/income', 'income', 'Income'],
                  ['/expenses', 'expenses', 'Expenses'],
                  ['/categories', 'categories', 'Expense categories'],
                  ['/recurring', 'recurring', 'Recurring expenses'],
                  ['/reports', 'reports', 'Financial reports'],
              ],
              Administration: [
                  ['/alerts', 'alerts', 'Alerts'],
                  ['/reminders', 'reminders', 'Reminder settings'],
                  ...(owner ? [
                      ['/imports', 'imports', 'Import records'],
                      ['/users', 'patients', 'User management'],
                      ['/permissions', 'settings', 'Staff permissions'],
                      ['/audit', 'audit', 'Audit log'],
                  ] : []),
              ],
          };
    const visibleGroups = Object.entries(groups).map(([label, items]) => [label,
        items.filter(([path]) => path === '/' || path === '/reports' && canViewReports(user)
            || ['/imports', '/permissions', '/audit'].includes(path) && owner
            || path !== '/reports' && canView(user, path.slice(1)))
    ]).filter(([, items]) => items.length);
    const normalizedPath = pathname.startsWith('/patients/') ? '/patients' : pathname;
    const breadcrumbTitle = ROUTE_TITLES[normalizedPath] || pathname.slice(1).replaceAll('-', ' ');

    return (
        <div className="shell">
            <aside className={open ? 'open' : ''}>
                <div className="brand">
                    <img src="/favicon.png" alt="Spine & Motion Logo" className="clinic-logo" />
                    <div>
                        <b>Spine &amp; Motion</b>
                        <small>Physiotherapy</small>
                    </div>
                </div>
                <nav>
                    {visibleGroups.map(([label, items]) => (
                        <React.Fragment key={label}>
                            <div className="nav-label">{label}</div>
                            {items.map(([path, ico, text]) => (
                                <NavLink
                                    key={path}
                                    end={path === '/'}
                                    to={path}
                                    onClick={() => setOpen(false)}
                                >
                                    <NavIcon name={ico} />
                                    <span>{text}</span>
                                </NavLink>
                            ))}
                        </React.Fragment>
                    ))}
                </nav>
                <div className="sidefoot">
                    {staff ? <NavLink to="/profile" className="sidefoot-profile"
                        aria-label={`Profile for ${user.name}, ${formatAccountRole(user.role)} account`}
                        onClick={() => setOpen(false)}>
                        <UserAvatar user={user} />
                        <span className="sidefoot-profile-copy">
                            <b>{user.name}</b>
                            <span className="sidefoot-role">Profile · {formatAccountRole(user.role)}</span>
                        </span>
                    </NavLink> : <div className="sidefoot-user">
                        <span className="sidefoot-avatar" aria-hidden="true">{getUserInitials(user.name)}</span>
                        <div>
                            <b>{user.name}</b>
                            <p className="sidefoot-role">{user.role}</p>
                        </div>
                    </div>}
                    {!staff && <NavLink to="/password" onClick={() => setOpen(false)}>
                        Change password
                    </NavLink>}
                    <button className="btn secondary" onClick={onLogout}>
                        Sign out
                    </button>
                </div>
            </aside>
            <div className="workspace">
                <header className="top">
                    <div className="top-left">
                        <button className="btn outline menu-toggle" onClick={() => setOpen(!open)}>
                            ☰ Menu
                        </button>
                        <div className="top-breadcrumb">
                            <small>Spine &amp; Motion</small>
                            <span aria-hidden="true">/</span>
                            <strong>{breadcrumbTitle}</strong>
                        </div>
                    </div>
                    <div className="top-right">
                        <span className="clinic-hours-pill">Mon–Fri 6–8 PM · Sat 9 AM–6 PM</span>
                        <span className="portal-badge">{patient ? 'Patient portal' : 'Clinic workspace'}</span>
                    </div>
                </header>
                <main className="content">{children}</main>
            </div>
        </div>
    );
}
