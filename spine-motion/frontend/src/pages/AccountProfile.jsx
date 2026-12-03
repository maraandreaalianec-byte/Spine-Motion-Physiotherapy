import React, { useEffect, useRef, useState } from 'react';
import { Heading, useData } from '../components/Common';
import UserAvatar from '../components/UserAvatar';
import { api } from '../services/api';
import { getPasswordMatchState } from '../services/passwordMatch';
import { formatAccountRole, profilePictureError } from '../services/profile';
import { formatDateOfBirth } from '../services/dateFormatting';

function VisibilityIcon({ visible }) {
    return <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8"
        strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
        <path d="M2 12s3.6-7 10-7 10 7 10 7-3.6 7-10 7S2 12 2 12Z" />
        <circle cx="12" cy="12" r="3" />
        {visible && <path d="m4 4 16 16" />}
    </svg>;
}

function PasswordField({ id, label, value, onChange, visible, onToggle, autoComplete, className = '', disabled }) {
    return <div className="staff-profile-password-field">
        <label htmlFor={id}>{label}</label>
        <span className="staff-profile-password-control">
            <input id={id} type={visible ? 'text' : 'password'} value={value}
                onChange={event => onChange(event.target.value)} autoComplete={autoComplete}
                required disabled={disabled} minLength={autoComplete === 'new-password' ? 12 : undefined}
                maxLength={autoComplete === 'new-password' ? 72 : undefined} className={className} />
            <button type="button" className="profile-password-toggle"
                aria-label={`${visible ? 'Hide' : 'Show'} ${label.toLowerCase()}`}
                onClick={onToggle}>
                <VisibilityIcon visible={visible} />
            </button>
        </span>
    </div>;
}

export default function AccountProfile({ user, onProfileUpdated }) {
    const patientRecordsPath = '/records/patients';
    const { data: patientData } = useData(user.role === 'PATIENT' ? [patientRecordsPath] : []);
    const patientRecord = (patientData[patientRecordsPath] || [])[0];
    const pictureInput = useRef(null);
    const [selectedPicture, setSelectedPicture] = useState(null);
    const [previewUrl, setPreviewUrl] = useState('');
    const [pictureError, setPictureError] = useState('');
    const [pictureNotice, setPictureNotice] = useState('');
    const [pictureBusy, setPictureBusy] = useState(false);
    const [currentPassword, setCurrentPassword] = useState('');
    const [newPassword, setNewPassword] = useState('');
    const [confirmPassword, setConfirmPassword] = useState('');
    const [passwordError, setPasswordError] = useState('');
    const [passwordNotice, setPasswordNotice] = useState('');
    const [passwordBusy, setPasswordBusy] = useState(false);
    const [visiblePasswords, setVisiblePasswords] = useState([false, false, false]);
    const passwordMatchState = getPasswordMatchState(newPassword, confirmPassword);
    const passwordBytes = new TextEncoder().encode(newPassword).length;
    const passwordStrengthValid = newPassword.length >= 12 && passwordBytes <= 72;
    const passwordIsUnchanged = Boolean(currentPassword && newPassword && currentPassword === newPassword);

    useEffect(() => {
        if (!selectedPicture) {
            setPreviewUrl('');
            return undefined;
        }
        const url = URL.createObjectURL(selectedPicture);
        setPreviewUrl(url);
        return () => URL.revokeObjectURL(url);
    }, [selectedPicture]);

    function choosePicture(event) {
        const file = event.target.files?.[0];
        if (!file) return;
        const error = profilePictureError(file);
        setPictureNotice('');
        setPictureError(error);
        if (error) {
            setSelectedPicture(null);
            event.target.value = '';
            return;
        }
        setSelectedPicture(file);
    }

    function cancelPicturePreview() {
        setSelectedPicture(null);
        setPictureError('');
        if (pictureInput.current) pictureInput.current.value = '';
    }

    async function savePicture() {
        if (!selectedPicture || pictureBusy) return;
        setPictureBusy(true);
        setPictureError('');
        setPictureNotice('');
        try {
            const form = new FormData();
            form.append('picture', selectedPicture);
            await api('/profile-picture', { method: 'PUT', body: form });
            await onProfileUpdated();
            setSelectedPicture(null);
            if (pictureInput.current) pictureInput.current.value = '';
            setPictureNotice('Profile picture updated.');
        } catch (error) {
            setPictureError(error.message);
        } finally {
            setPictureBusy(false);
        }
    }

    async function removePicture() {
        setPictureBusy(true);
        setPictureError('');
        setPictureNotice('');
        try {
            await api('/profile-picture', { method: 'DELETE' });
            await onProfileUpdated();
            setPictureNotice('Profile picture removed.');
        } catch (error) {
            setPictureError(error.message);
        } finally {
            setPictureBusy(false);
        }
    }

    async function changePassword(event) {
        event.preventDefault();
        setPasswordError('');
        setPasswordNotice('');
        if (!currentPassword || !newPassword || !confirmPassword) {
            setPasswordError('Enter all password fields.');
            return;
        }
        if (passwordMatchState !== 'match') {
            setPasswordError('Passwords do not match.');
            return;
        }
        if (passwordIsUnchanged) {
            setPasswordError('New password must be different from your current password.');
            return;
        }
        if (!passwordStrengthValid) {
            setPasswordError('Use at least 12 characters and at most 72 UTF-8 bytes for the password.');
            return;
        }

        setPasswordBusy(true);
        try {
            await api('/password', {
                method: 'POST',
                body: JSON.stringify({
                    current: currentPassword,
                    password: newPassword,
                    confirmPassword,
                }),
            });
            setCurrentPassword('');
            setNewPassword('');
            setConfirmPassword('');
            setVisiblePasswords([false, false, false]);
            setPasswordNotice('Password changed successfully.');
        } catch (error) {
            setPasswordError(error.message);
        } finally {
            setPasswordBusy(false);
        }
    }

    function togglePassword(index) {
        setVisiblePasswords(current => current.map((visible, item) => item === index ? !visible : visible));
    }

    function updatePassword(setter, value) {
        setter(value);
        setPasswordError('');
        setPasswordNotice('');
    }

    const contactInformation = [
        ['Full Name', user.name || patientRecord?.name],
        ['Username', user.username],
        ['Email Address', patientRecord?.email || user.email || user.email_address],
        ['Contact Number', patientRecord?.mobile || user.mobile || user.contact_number || user.phone],
        ['Date of Birth', formatDateOfBirth(patientRecord?.birth_date || user.birth_date)],
        ['Sex', patientRecord?.sex || user.sex],
        ['Address', patientRecord?.address || user.address],
        ['Account Role', formatAccountRole(user.role)],
    ];

    return <>
        <Heading title="Profile" description="View your account details, manage your profile picture, and change your password." />
        <div className="staff-profile-grid">
            <section className="card staff-profile-picture-card" aria-labelledby="profile-picture-title">
                <div>
                    <h2 id="profile-picture-title">Profile Picture</h2>
                    <p className="muted">Choose a clear image to help identify your account.</p>
                </div>
                <UserAvatar user={user} previewUrl={previewUrl} size="large" />
                <input ref={pictureInput} className="staff-profile-file-input" type="file"
                    accept="image/jpeg,image/png,image/webp,.jpg,.jpeg,.png,.webp"
                    aria-label="Choose profile picture" onChange={choosePicture} />
                {selectedPicture && <p className="staff-profile-selected-file">{selectedPicture.name}</p>}
                <div className="staff-profile-picture-actions">
                    <button type="button" className="btn outline" disabled={pictureBusy}
                        onClick={() => pictureInput.current?.click()}>
                        {selectedPicture ? 'Choose another picture' : 'Change Profile Picture'}
                    </button>
                    {selectedPicture && <>
                        <button type="button" className="btn" disabled={pictureBusy} onClick={savePicture}>
                            {pictureBusy ? 'Saving…' : 'Save Picture'}
                        </button>
                        <button type="button" className="btn outline" disabled={pictureBusy}
                            onClick={cancelPicturePreview}>Cancel</button>
                    </>}
                    {!selectedPicture && user.profile_picture_updated_at && <button type="button"
                        className="btn outline" disabled={pictureBusy} onClick={removePicture}>
                        {pictureBusy ? 'Removing…' : 'Remove Picture'}
                    </button>}
                </div>
                <p className={`staff-profile-message ${pictureError ? 'error' : pictureNotice ? 'notice' : ''}`}
                    role={pictureError ? 'alert' : 'status'} aria-live="polite">
                    {pictureError || pictureNotice}
                </p>
                <small className="muted">JPG, JPEG, PNG, or WebP. Maximum file size: 5 MB.</small>
            </section>

            <section className="card staff-profile-information" aria-labelledby="personal-information-title">
                <h2 id="personal-information-title">Personal Information</h2>
                <dl>
                    {contactInformation.map(([label, value]) => <div className="staff-profile-information-row" key={label}>
                        <dt>{label}</dt>
                        <dd>{value || 'Not provided'}</dd>
                    </div>)}
                </dl>
                <p className="muted staff-profile-readonly-note">
                    Account details and role are read-only. Contact the clinic if they need correction.
                </p>
            </section>

            <section className="card staff-profile-password" aria-labelledby="change-password-title">
                <h2 id="change-password-title">Change Password</h2>
                <p className="muted">Use your current password to set a new password for your account.</p>
                <form className="staff-profile-password-form" onSubmit={changePassword}>
                    <PasswordField id="staff-current-password" label="Current Password"
                        value={currentPassword} onChange={value => updatePassword(setCurrentPassword, value)}
                        visible={visiblePasswords[0]} onToggle={() => togglePassword(0)}
                        autoComplete="current-password" disabled={passwordBusy} />
                    <PasswordField id="staff-new-password" label="New Password"
                        value={newPassword} onChange={value => updatePassword(setNewPassword, value)}
                        visible={visiblePasswords[1]} onToggle={() => togglePassword(1)}
                        autoComplete="new-password" disabled={passwordBusy} />
                    <p className={`staff-profile-feedback ${passwordIsUnchanged ? 'error' : 'muted'}`}
                        aria-live="polite">
                        {passwordIsUnchanged
                            ? 'New password must be different from your current password.'
                            : 'At least 12 characters and no more than 72 UTF-8 bytes.'}
                    </p>
                    <PasswordField id="staff-confirm-password" label="Confirm New Password"
                        value={confirmPassword} onChange={value => updatePassword(setConfirmPassword, value)}
                        visible={visiblePasswords[2]} onToggle={() => togglePassword(2)}
                        autoComplete="new-password"
                        disabled={passwordBusy}
                        className={passwordMatchState === 'mismatch'
                            ? 'password-mismatch'
                            : passwordMatchState === 'match' ? 'password-match' : ''} />
                    <p className={`staff-profile-feedback password-feedback ${passwordMatchState}`}
                        aria-live="polite">
                        {passwordMatchState === 'mismatch' ? 'Passwords do not match.'
                            : passwordMatchState === 'match' ? 'Passwords match.' : ''}
                    </p>
                    <div className="staff-profile-password-feedback">
                        {passwordError && <p className="error" role="alert">{passwordError}</p>}
                        {passwordNotice && <p className="notice" role="status">{passwordNotice}</p>}
                    </div>
                    <button className="btn" disabled={passwordBusy || !currentPassword || !newPassword
                        || !confirmPassword || passwordMatchState !== 'match' || passwordIsUnchanged
                        || !passwordStrengthValid}>
                        {passwordBusy ? 'Changing Password…' : 'Change Password'}
                    </button>
                </form>
            </section>
        </div>
    </>;
}
