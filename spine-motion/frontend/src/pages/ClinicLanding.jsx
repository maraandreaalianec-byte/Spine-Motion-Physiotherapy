import React, { useLayoutEffect, useRef } from 'react';
import logo from '../assets/logo.png';
import doctorLagoPicture from '../assets/doc-lago-picture.png';
import '../styles/landing.css';

const services = [
    {
        name: 'Physical Therapy',
        description: 'Individualized care for pain, mobility limitations, and orthopedic concerns.',
        icon: 'heart',
    },
    {
        name: 'Scoliosis Therapy',
        description: 'Schroth-based physiotherapy support for scoliosis, posture, and spinal health.',
        icon: 'spine',
    },
];

const features = [
    {
        name: 'Personalized Physiotherapy',
        description: 'Patient-centered treatment designed around individual conditions, mobility needs, and recovery goals.',
        icon: 'heart',
    },
    {
        name: 'Specialized Spine Care',
        description: 'Focused support for spinal health, posture, and scoliosis through appropriate physiotherapy care.',
        icon: 'spine',
    },
    {
        name: 'Convenient Patient Access',
        description: 'Request appointments, communicate securely, and access assigned home exercise programs through the patient portal.',
        icon: 'calendar',
    },
];

const iconPaths = {
    arrow: 'M4 12h15m-6-6 6 6-6 6',
    calendar: 'M4 6h16v14H4zM8 4v4m8-4v4M4 10h16m-11 5 2 2 4-4',
    close: 'm6 6 12 12M18 6 6 18',
    heart: 'M20 5a5 5 0 0 0-8 1 5 5 0 0 0-8-1c-2 2-2 5-1 7l9 9 9-9c1-2 1-5-1-7ZM6 12h3l2-3 2 6 2-3h3',
    spine: 'M3 12h4l3-7 4 14 3-7h4',
};

function Icon({ name }) {
    return <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.65"
        strokeLinecap="round" strokeLinejoin="round" aria-hidden="true"><path d={iconPaths[name]}/></svg>;
}

export default function ClinicLanding({ authOpen, authTitle, authBusy, onOpenAuth, onDismissAuth, children }) {
    const dialogRef = useRef(null);
    const headerBookRef = useRef(null);
    const triggerRef = useRef(null);
    const contentRef = useRef(null);

    useLayoutEffect(() => {
        const dialog = dialogRef.current;
        if (authOpen) {
            if (!dialog.open) dialog.showModal();
            contentRef.current.scrollTop = 0;
            contentRef.current.querySelector('[data-auth-focus]')?.focus({ preventScroll: true });
        } else if (dialog.open) {
            dialog.close();
            (triggerRef.current?.isConnected ? triggerRef.current : headerBookRef.current)?.focus({ preventScroll: true });
        }
    }, [authOpen, authTitle]);

    function openRoles(event) {
        triggerRef.current = event.currentTarget;
        onOpenAuth();
    }

    return <div className="clinic-landing">
        <a className="landing-skip" href="#home">Skip to content</a>
        <header className="landing-header">
            <div className="landing-width landing-nav-layout">
                <a className="landing-brand" href="#home" aria-label="Spine & Motion Physiotherapy home">
                    <img src={logo} width="696" height="446" alt="Spine & Motion Physiotherapy"/>
                </a>
                <nav className="landing-nav" aria-label="Main navigation">
                    <a href="#home">Home</a>
                    <a href="#services">Our Services</a>
                    <a href="#why-choose-us">Why Choose Us</a>
                </nav>
                <button className="landing-action landing-action-primary landing-nav-book" ref={headerBookRef} type="button"
                    aria-haspopup="dialog" onClick={openRoles}>Book an Appointment</button>
            </div>
        </header>

        <main id="home" tabIndex={-1}>
            <section className="landing-width landing-hero" aria-labelledby="landing-title">
                <div className="landing-hero-copy">
                    <p className="landing-kicker">Personalized Physiotherapy &amp; Spine Care</p>
                    <h1 id="landing-title">Move Better,<br/><span>Live Better.</span></h1>
                    <p className="landing-lead">Experience personalized physiotherapy and spine care designed to support your recovery, improve mobility, and help you move with greater confidence.</p>
                    <div className="landing-actions">
                        <button className="landing-action landing-action-primary" type="button" aria-haspopup="dialog"
                            onClick={openRoles}>Book an Appointment <Icon name="arrow"/></button>
                        <a href="#services" className="landing-action landing-action-outline">Explore Our Services</a>
                    </div>
                </div>
                <figure className="landing-figure">
                    <div className="landing-glass">
                        <img src={doctorLagoPicture} alt="Sharmaine Aura M. Lago, PTRP — Physical Therapist"
                            width="837" height="967" className="landing-therapist-image" fetchpriority="high"/>
                    </div>
                    <div className="landing-figure-feature landing-figure-feature-treatment"><Icon name="heart"/>Personalized Treatment</div>
                    <div className="landing-figure-feature landing-figure-feature-spine"><Icon name="spine"/>Spine &amp; Posture Care</div>
                    <figcaption>
                        <strong>Sharmaine Aura M. Lago, PTRP</strong>
                        <span>Physical Therapist</span>
                    </figcaption>
                </figure>
            </section>

            <div className="landing-width landing-care">
                <section id="services" className="landing-services" aria-labelledby="landing-services-title">
                    <h2 id="landing-services-title">Our Services</h2>
                    <ul className="landing-service-list">
                        {services.map(service => <li key={service.name}>
                            <span className="landing-section-icon"><Icon name={service.icon}/></span>
                            <div><h3>{service.name}</h3><p>{service.description}</p></div>
                        </li>)}
                    </ul>
                </section>
                <section id="why-choose-us" className="landing-benefits" aria-labelledby="landing-benefits-title">
                    <h2 id="landing-benefits-title">Why Choose Us</h2>
                    <ul className="landing-benefit-list">
                        {features.map(feature => <li key={feature.name}>
                            <span className="landing-section-icon"><Icon name={feature.icon}/></span>
                            <h3>{feature.name}</h3><p>{feature.description}</p>
                        </li>)}
                    </ul>
                </section>
            </div>
        </main>

        <footer className="landing-width landing-footer">
            <strong>Spine &amp; Motion Physiotherapy</strong><span>Palo, Leyte, Philippines</span>
        </footer>

        <dialog className="landing-role-dialog" ref={dialogRef} aria-labelledby={authTitle}
            aria-describedby={authTitle === 'role-heading' ? 'role-intro' : undefined}
            onCancel={event => { event.preventDefault(); onDismissAuth(); }}
            onClick={event => { if (event.target === event.currentTarget) onDismissAuth(); }}>
            <button className="landing-role-close" type="button" aria-label="Close authentication"
                onClick={onDismissAuth} disabled={authBusy}><Icon name="close"/></button>
            <div className="landing-auth-content" ref={contentRef}>{children}</div>
        </dialog>
    </div>;
}
