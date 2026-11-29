import React, { useEffect, useRef, useState } from 'react';
import { activatePatient, api, login, register, today } from '../services/api';
import { getPasswordMatchState } from '../services/passwordMatch';

function Brand() {
    return (
        <div
            className="entry-brand"
            style={{
                display: "flex",
                alignItems: "center",
                gap: "10px"
            }}
        >
            <img
                src="/favicon.png"
                alt="Spine & Motion Logo"
                style={{
                    width: "45px",
                    height: "45px",
                    objectFit: "contain",
                    flexShrink: 0
                }}
            />

            <span>
                <strong>Spine &amp; Motion</strong>
                <small>PHYSIOTHERAPY</small>
            </span>
        </div>
    );
}


function Portrait({ clinic = false }) {
    return (
        <svg className="role-art" viewBox="0 0 180 180" aria-hidden="true">
            <circle cx="90" cy="90" r="77" fill="#F5F6F2" stroke="currentColor" strokeWidth="2.6" />
            <path
                d="M35 145c4-24 23-39 44-43h22c22 4 40 19 44 43a77 77 0 0 1-110 0Z"
                fill={clinic ? '#445C42' : '#7A984F'}
                stroke="currentColor"
                strokeWidth="2.5"
            />
            <path
                d="M78 91v13l12 13 12-13V91"
                fill="#FCFCFB"
                stroke="currentColor"
                strokeWidth="2.5"
            />
            <path
                d="M59 67c0-25 14-36 31-36 20 0 32 14 32 36v10c-2 18-15 28-32 28S60 93 59 77Z"
                fill="#FCFCFB"
                stroke="currentColor"
                strokeWidth="2.5"
            />
            <path
                d={
                    clinic
                        ? 'M59 68c-8-25 5-39 25-40 11-7 28-2 35 10 8 10 6 20 3 30-4-10-8-17-15-22-13 10-26 13-48 12Z'
                        : 'M58 76c-7-5-9-20-5-30 6-19 25-25 39-19 18-5 32 10 34 25 2 10-1 18-5 23l-6-24c-20 6-32 3-42-5-5 8-9 19-15 30Z'
                }
                fill="currentColor"
            />
            <g stroke="currentColor" strokeWidth="2.5" fill="none" strokeLinecap="round">
                <path d="M75 69h3M102 69h3M90 72l-2 9h4M81 89q9 8 18 0" />
                {clinic ? (
                    <>
                        <path d="M65 112l14 25 11-20 11 20 14-25" stroke="#FCFCFB" />
                        <path d="M116 133h16M124 125v16" stroke="#FCFCFB" />
                    </>
                ) : (
                    <path d="M73 110q17 23 34 0" stroke="#FCFCFB" />
                )}
            </g>
        </svg>
    );
}
export default function Auth({ onLogin }) {
    const [portal, setPortal] = useState(null),
        [mode, setMode] = useState('login'),
        [err, setErr] = useState(''),
        [busy, setBusy] = useState(false),
        [show, setShow] = useState(false),
        [registrationPassword, setRegistrationPassword] = useState(''),
        [confirmationPassword, setConfirmationPassword] = useState('');
    const [activation, setActivation] = useState(null);
    const activationRequest = useRef(false);
    useEffect(() => {
        let active = true;
        api('/activation').then(result => {
            if (active && result.activationRequired) {
                setPortal('patient');
                setActivation(result);
            }
        }).catch(() => {
            // An existing activation session can also be resumed by signing in again.
        });
        return () => { active = false; };
    }, []);
    function choose(p) {
        setPortal(p);
        setMode('login');
        setErr('');
        setShow(false);
        setRegistrationPassword('');
        setConfirmationPassword('');
    }
    function switchMode(m) {
        setMode(m);
        setErr('');
        setShow(false);
        setRegistrationPassword('');
        setConfirmationPassword('');
    }
    async function submit(e) {
        e.preventDefault();
        if (busy) return;
        setBusy(true);
        setErr('');
        const f = new FormData(e.currentTarget);
        try {
            const result = await login(f.get('username'), f.get('password'), portal);
            if (result.activationRequired) {
                setShow(false);
                setActivation(result);
            } else {
                onLogin(result);
            }
        } catch (e) {
            setErr(e.message);
        } finally {
            setBusy(false);
        }
    }
    async function submitRegister(e) {
        e.preventDefault();
        if (busy) return;
        const f = new FormData(e.currentTarget);
        const password = String(f.get('password') || '');
        const confirmation = String(f.get('confirmPassword') || '');
        if (getPasswordMatchState(password, confirmation) !== 'match') return;
        setBusy(true);
        setErr('');
        try {
            const payload = Object.fromEntries(f.entries());
            payload.portal = portal;
            if (portal === 'patient') payload.consent = Boolean(f.get('consent'));
            onLogin(await register(payload));
        } catch (e) {
            setErr(e.message);
        } finally {
            setBusy(false);
        }
    }
    async function completeActivation(event) {
        event.preventDefault();
        if (activationRequest.current) return;
        const fields = Object.fromEntries(new FormData(event.currentTarget));
        if (fields.password.length < 12 || new TextEncoder().encode(fields.password).length > 72) {
            setErr('Use at least 12 characters and at most 72 UTF-8 bytes for the password.');
            return;
        }
        if (fields.password !== fields.confirmPassword) {
            setErr('Passwords do not match.');
            return;
        }
        activationRequest.current = true;
        setBusy(true);
        setErr('');
        try {
            onLogin(await activatePatient(fields));
        } catch (error) {
            if (error.status === 401) setActivation(null);
            setErr(error.message);
        } finally {
            activationRequest.current = false;
            setBusy(false);
        }
    }
    async function leaveActivation() {
        if (activationRequest.current) return;
        activationRequest.current = true;
        setBusy(true);
        setErr('');
        try {
            await api('/activation', { method: 'DELETE' });
            setActivation(null);
            switchMode('login');
        } catch (error) {
            setErr(error.message);
        } finally {
            activationRequest.current = false;
            setBusy(false);
        }
    }
    const passwordMatchState = getPasswordMatchState(registrationPassword, confirmationPassword);
    return (
        <div className="entry">
            <header className="entry-header">
                <Brand />
                <span className="entry-header-note">Clinic Management &amp; Patient Portal</span>
            </header>
            <main className={`entry-stage ${activation || (mode === 'register' && portal) ? 'registration-stage' : ''}`}>
                <div className="entry-backdrop" aria-hidden="true">
                    <div>
                        <span className="entry-eyebrow">CONNECTED PHYSIOTHERAPY CARE</span>
                        <h2>
                            Better care.
                            <br />
                            Clearer records.
                        </h2>
                        <p>
                            Appointments, patient care and clinic finances in one organized
                            workspace.
                        </p>
                    </div>
                    <div className="entry-ghost">
                        <div className="entry-ghost-bar" />
                        <div className="entry-ghost-grid">
                            <i />
                            <i />
                            <i />
                        </div>
                        <div className="entry-ghost-lines">
                            <i />
                            <i />
                            <i />
                            <i />
                        </div>
                    </div>
                </div>
                {activation ? (
                    <section className="entry-login entry-register" aria-labelledby="activation-heading">
                        <div className="entry-login-head">
                            <div className="entry-mini-art"><Portrait /></div>
                            <span className="entry-eyebrow">PATIENT PORTAL</span>
                            <h1 id="activation-heading">Create Your Password</h1>
                            <p>Welcome, {activation.name}!</p>
                            <p className="muted">Create a personal password before accessing your patient account.</p>
                        </div>
                        <form className="entry-form" onSubmit={completeActivation}>
                            {err && <p role="alert" className="error">{err}</p>}
                            <label className="field">
                                Activation code
                                <input name="code" autoComplete="one-time-code" autoCapitalize="none" spellCheck={false} required disabled={busy} />
                            </label>
                            <div className="entry-form-row password-fields">
                                <label className="field">
                                    New password
                                    <input name="password" type={show ? 'text' : 'password'} autoComplete="new-password"
                                        aria-describedby="activation-password-rules" minLength={12} required disabled={busy} />
                                </label>
                                <label className="field">
                                    Confirm new password
                                    <input name="confirmPassword" type={show ? 'text' : 'password'} autoComplete="new-password" required disabled={busy} />
                                </label>
                            </div>
                            <p className="muted" id="activation-password-rules">Use at least 12 characters. Both passwords must match and differ from 123456.</p>
                            <label className="entry-check">
                                <input type="checkbox" checked={show} disabled={busy} onChange={event => setShow(event.target.checked)} />
                                Show password
                            </label>
                            <button className="btn" disabled={busy}>{busy ? 'Saving password…' : 'Save Password & Continue'}</button>
                            <button className="btn outline" type="button" disabled={busy} onClick={leaveActivation}>Back to Sign In</button>
                        </form>
                    </section>
                ) : !portal ? (
                    <section className="role-dialog" aria-labelledby="role-heading">
                        <span className="entry-eyebrow">WELCOME TO SPINE &amp; MOTION</span>
                        <h1 id="role-heading">Which one are you?</h1>
                        <p className="entry-intro">
                            Choose how you would like to access the clinic.
                        </p>
                        <div className="role-options">
                            <div className="role-option">
                                <Portrait />
                                <button
                                    className="btn role-button"
                                    onClick={() => choose('patient')}
                                >
                                    I’m a patient <span aria-hidden="true">→</span>
                                </button>
                                <p>
                                    Book appointments, view exercises and stay connected with your
                                    therapist.
                                </p>
                            </div>
                            <div className="role-option">
                                <Portrait clinic />
                                <button
                                    className="btn role-button"
                                    onClick={() => choose('clinic')}
                                >
                                    I’m clinic personnel <span aria-hidden="true">→</span>
                                </button>
                                <p>
                                    For the physical therapist, clinic owner and authorized staff.
                                </p>
                            </div>
                        </div>
                        <div className="entry-footer-note">
                            Private clinic workspace · Authorized accounts only
                        </div>
                    </section>
                ) : mode === 'login' ? (
                    <section className="entry-login" aria-labelledby="login-heading">
                        <button className="entry-back" disabled={busy} onClick={() => choose(null)}>
                            ← Change account type
                        </button>
                        <div className="entry-login-head">
                            <div className="entry-mini-art">
                                <Portrait clinic={portal === 'clinic'} />
                            </div>
                            <span className="entry-eyebrow">
                                {portal === 'patient' ? 'PATIENT PORTAL' : 'CLINIC WORKSPACE'}
                            </span>
                            <h1 id="login-heading">Welcome back</h1>
                            <p className="muted">
                                Sign in to your {portal === 'patient' ? 'patient' : 'clinic'}{' '}
                                account.
                            </p>
                        </div>
                        <form onSubmit={submit} className="entry-form">
                            {err && (
                                <p role="alert" className="error">
                                    {err}
                                </p>
                            )}
                            <label className="field">
                                Username
                                <input
                                    name="username"
                                    autoComplete="username"
                                    required
                                    disabled={busy}
                                    placeholder="Enter your username"
                                />
                            </label>
                            <label className="field">
                                Password
                                <input
                                    name="password"
                                    type={show ? 'text' : 'password'}
                                    autoComplete="current-password"
                                    required
                                    disabled={busy}
                                    placeholder="Enter your password"
                                />
                            </label>
                            <label className="entry-check">
                                <input
                                    type="checkbox"
                                    checked={show}
                                    onChange={(e) => setShow(e.target.checked)}
                                />{' '}
                                Show password
                            </label>
                            <button className="btn" disabled={busy}>
                                {busy ? 'Signing in…' : 'Sign in'}
                            </button>
                            <button
                                type="button"
                                className="btn outline"
                                disabled={busy}
                                onClick={() => switchMode('register')}
                            >
                                Create an account
                            </button>
                            <p className="muted entry-help">
                                Forgot your password? Contact the clinic owner to reset it.
                            </p>
                        </form>
                    </section>
                ) : (
                    <section
                        className="entry-login entry-register"
                        aria-labelledby="register-heading"
                    >
                        <button
                            type="button"
                            className="entry-back"
                            disabled={busy}
                            onClick={() => switchMode('login')}
                        >
                            ← Back to sign in
                        </button>
                        <div className="entry-login-head">
                            <div className="entry-mini-art">
                                <Portrait clinic={portal === 'clinic'} />
                            </div>
                            <span className="entry-eyebrow">
                                {portal === 'patient' ? 'PATIENT PORTAL' : 'CLINIC WORKSPACE'}
                            </span>
                            <h1 id="register-heading">
                                {portal === 'patient'
                                    ? 'Create patient account'
                                    : 'Create staff account'}
                            </h1>
                            <p className="muted">
                                {portal === 'patient'
                                    ? 'Register your patient profile to book appointments and view records.'
                                    : 'Authorize a new staff account with clinic owner credentials.'}
                            </p>
                        </div>
                        <form onSubmit={submitRegister} className="entry-form">
                            {err && (
                                <p role="alert" className="error">
                                    {err}
                                </p>
                            )}
                            <label className="field">
                                Full name
                                <input
                                    name="name"
                                    autoComplete="name"
                                    required
                                    disabled={busy}
                                    placeholder={
                                        portal === 'patient'
                                            ? 'Enter your full name'
                                            : 'Enter staff full name'
                                    }
                                />
                            </label>
                            {portal === 'patient' && (
                                <>
                                    <div className="entry-form-row">
                                        <label className="field">
                                            Date of birth
                                            <input
                                                name="birth_date"
                                                type="date"
                                                max={today()}
                                                required
                                                disabled={busy}
                                            />
                                        </label>
                                        <label className="field">
                                            Sex
                                            <select name="sex" defaultValue="" disabled={busy}>
                                                <option value="">Select…</option>
                                                <option value="Female">Female</option>
                                                <option value="Male">Male</option>
                                                <option value="Other">Other</option>
                                            </select>
                                        </label>
                                    </div>
                                    <div className="entry-form-row">
                                        <label className="field">
                                            Mobile number
                                            <input
                                                name="mobile"
                                                autoComplete="tel"
                                                required
                                                disabled={busy}
                                                placeholder="0917 123 4567"
                                            />
                                        </label>
                                        <label className="field">
                                            Email
                                            <input
                                                name="email"
                                                type="email"
                                                autoComplete="email"
                                                disabled={busy}
                                                placeholder="Optional"
                                            />
                                        </label>
                                    </div>
                                    <label className="field">
                                        Condition / reason for visit
                                        <input
                                            name="condition_name"
                                            required
                                            disabled={busy}
                                            placeholder="e.g. Lower back pain"
                                        />
                                    </label>
                                    <label className="field">
                                        Address
                                        <textarea
                                            name="address"
                                            rows={2}
                                            disabled={busy}
                                            placeholder="Optional"
                                        />
                                    </label>
                                </>
                            )}
                            <label className="field">
                                Username
                                <input
                                    name="username"
                                    autoComplete="username"
                                    required
                                    disabled={busy}
                                    placeholder="Choose a username"
                                />
                            </label>
                            <div className="entry-form-row password-fields">
                                <label className="field">
                                    Password
                                    <input
                                        name="password"
                                        type={show ? 'text' : 'password'}
                                        autoComplete="new-password"
                                        minLength={12}
                                        required
                                        disabled={busy}
                                        placeholder="At least 12 characters"
                                        value={registrationPassword}
                                        onChange={event => setRegistrationPassword(event.target.value)}
                                    />
                                </label>
                                <label className="field password-confirmation">
                                    Confirm password
                                    <input
                                        name="confirmPassword"
                                        type={show ? 'text' : 'password'}
                                        autoComplete="new-password"
                                        minLength={12}
                                        required
                                        disabled={busy}
                                        placeholder="Re-enter password"
                                        value={confirmationPassword}
                                        onChange={event => setConfirmationPassword(event.target.value)}
                                        className={passwordMatchState === 'mismatch'
                                            ? 'password-mismatch'
                                            : passwordMatchState === 'match' ? 'password-match' : ''}
                                        aria-invalid={passwordMatchState === 'mismatch'}
                                        aria-describedby={passwordMatchState === 'incomplete'
                                            ? undefined
                                            : 'confirm-password-feedback'}
                                    />
                                    <small
                                        id="confirm-password-feedback"
                                        className={'password-feedback ' + passwordMatchState}
                                        aria-live="polite"
                                    >
                                        {passwordMatchState === 'mismatch'
                                            ? 'Passwords do not match.'
                                            : passwordMatchState === 'match'
                                                ? <><span aria-hidden="true">✓</span> Passwords match.</>
                                                : null}
                                    </small>
                                </label>
                            </div>
                            <label className="entry-check">
                                <input
                                    type="checkbox"
                                    checked={show}
                                    onChange={(e) => setShow(e.target.checked)}
                                />{' '}
                                Show password
                            </label>
                            {portal === 'patient' ? (
                                <label className="entry-check">
                                    <input
                                        type="checkbox"
                                        name="consent"
                                        required
                                        disabled={busy}
                                    />
                                    <span>
                                        I agree to the collection and processing of my clinic
                                        records under the Data Privacy Act of 2012.
                                    </span>
                                </label>
                            ) : (
                                <div className="entry-auth-box">
                                    <strong>Clinic owner authorization</strong>
                                    <p className="muted">
                                        An active clinic owner must approve new staff accounts.
                                    </p>
                                    <div className="entry-form-row">
                                        <label className="field">
                                            Owner username
                                            <input
                                                name="ownerUsername"
                                                autoComplete="off"
                                                required
                                                disabled={busy}
                                                placeholder="Enter owner username"
                                            />
                                        </label>
                                        <label className="field">
                                            Owner password
                                            <input
                                                name="ownerPassword"
                                                type={show ? 'text' : 'password'}
                                                autoComplete="off"
                                                required
                                                disabled={busy}
                                                placeholder="Enter owner password"
                                            />
                                        </label>
                                    </div>
                                </div>
                            )}
                            <button className="btn" disabled={busy}>
                                {busy ? 'Creating account…' : 'Create account'}
                            </button>
                        </form>
                    </section>
                )}
            </main>
            <footer className="entry-site-footer">
                Spine &amp; Motion Physiotherapy · Palo, Leyte, Philippines
            </footer>
        </div>
    );
}
