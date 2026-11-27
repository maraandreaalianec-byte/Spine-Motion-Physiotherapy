import React, { useState } from 'react';
import { NavLink, useLocation } from 'react-router-dom';
import { canView, canViewReports } from '../services/permissions';
export default function Layout({ user, onLogout, children }) {
    const [open, setOpen] = useState(false);
    const { pathname } = useLocation();
    const patient = user.role === 'PATIENT',
        owner = user.role === 'OWNER';
    const groups = patient
        ? {
              'Patient portal': [
                  ['/', '⌂', 'Home'],
                  ['/appointments', '▦', 'My appointments'],
                  ['/programs', '♧', 'My exercises'],
                  ['/messages', '✉', 'Messages'],
                  ['/bills', '▤', 'My bills'],
                  ['/payments', '₱', 'My payments'],
                  ['/patients', '◉', 'My profile'],
              ],
          }
        : {
              'Clinic operations': [
                  ['/', '⌂', 'Clinic Dashboard'],
                  ['/patients', '◉', 'Patient records'],
                  ['/appointments', '▦', 'Appointments'],
                  ['/notes', '▤', 'Treatment notes'],
                  ['/programs', '♧', 'Exercise programs'],
                  ['/exercises', '＋', 'Exercise library'],
                  ['/messages', '✉', 'Messages'],
              ],
              Finance: [
                  ['/bills', '▤', 'Billing and payments'],
                  ['/payments', '₱', 'Payment history'],
                  ['/services', '◇', 'Services and rates'],
                  ['/income', '↗', 'Income'],
                  ['/expenses', '↘', 'Expenses'],
                  ['/categories', '≡', 'Expense categories'],
                  ['/recurring', '↻', 'Recurring expenses'],
                  ['/reports', '▥', 'Financial reports'],
              ],
              Administration: [
                  ['/alerts', '!', 'Alerts'],
                  ['/reminders', '◷', 'Reminder settings'],
                  ...(owner ? [
                      ['/imports', '⇧', 'Import records'],
                      ['/users', '◉', 'User management'],
                      ['/permissions', '⚙', 'Staff permissions'],
                      ['/audit', '≣', 'Audit log'],
                  ] : []),
              ],
          };
    const visibleGroups = Object.entries(groups).map(([label, items]) => [label,
        items.filter(([path]) => path === '/' || path === '/reports' && canViewReports(user)
            || ['/imports', '/permissions', '/audit'].includes(path) && owner
            || path !== '/reports' && canView(user, path.slice(1)))
    ]).filter(([, items]) => items.length);
    return (
        <div className="shell">
            <aside className={open ? 'open' : ''}>
                <div className="brand">
                    <img src="/favicon.png" alt="Spine & Motion Logo" className="clinic-logo" />
                    <div>
                        <b>Spine & Motion</b>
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
                                    <span className="ico">{ico}</span>
                                    {text}
                                </NavLink>
                            ))}
                        </React.Fragment>
                    ))}
                </nav>
                <div className="sidefoot">
                    <b>{user.name}</b>
                    <p style={{ opacity: 0.8, fontSize: 12 }}>{user.role}</p>
                    <NavLink to="/password" onClick={() => setOpen(false)}>
                        Change password
                    </NavLink>
                    <button className="btn secondary" onClick={onLogout}>
                        Sign out
                    </button>
                </div>
            </aside>
            <div className="workspace">
                <header className="top">
                    <button className="btn outline menu-toggle" onClick={() => setOpen(!open)}>
                        ☰ Menu
                    </button>
                    <div>
                        <small>
                            Spine & Motion /{' '}
                            {pathname === '/' ? 'Overview' : pathname.slice(1).replaceAll('-', ' ')}
                        </small>
                    </div>
                    <b>{patient ? 'Patient portal' : 'Clinic workspace'}</b>
                </header>
                <main className="content">{children}</main>
            </div>
        </div>
    );
}
