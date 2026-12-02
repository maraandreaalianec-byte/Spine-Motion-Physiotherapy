-- Aggregate integrity checks for the application schema. No clinical data is returned.
BEGIN TRANSACTION READ ONLY;
SET LOCAL search_path TO spine_motion, pg_catalog;

SELECT current_schema() AS clinic_schema, current_setting('server_version') AS postgres_version;
SELECT ssl FROM pg_stat_ssl WHERE pid=pg_backend_pid();

SELECT count(*) AS app_tables, count(*) FILTER (WHERE relrowsecurity) AS tables_with_rls
FROM pg_class WHERE relnamespace='spine_motion'::regnamespace AND relkind IN ('r','p');

SELECT count(*) AS clinic_foreign_keys, count(*) FILTER (WHERE NOT convalidated) AS unvalidated_foreign_keys
FROM pg_constraint WHERE connamespace='spine_motion'::regnamespace AND contype='f';

SELECT count(*) AS patient_accounts_without_matching_patient
FROM users u LEFT JOIN patients p ON p.id=u.patient_id
WHERE u.role='PATIENT' AND p.id IS NULL;

SELECT count(*) AS active_accounts_for_archived_patients
FROM users u JOIN patients p ON p.id=u.patient_id
WHERE u.role='PATIENT' AND u.active AND p.archived_at IS NOT NULL;

SELECT count(*) AS appointments_without_patient_or_service
FROM appointments a LEFT JOIN patients p ON p.id=a.patient_id LEFT JOIN services s ON s.id=a.service_id
WHERE p.id IS NULL OR s.id IS NULL;

SELECT count(*) AS mismatched_treatment_notes
FROM notes n JOIN appointments a ON a.id=n.appointment_id WHERE n.patient_id IS DISTINCT FROM a.patient_id;

SELECT count(*) AS mismatched_bills
FROM bills b JOIN appointments a ON a.id=b.appointment_id WHERE b.patient_id IS DISTINCT FROM a.patient_id;

SELECT count(*) AS payments_without_exactly_one_income
FROM payments p WHERE (SELECT count(*) FROM income i WHERE i.payment_id=p.id)<>1;

SELECT count(*) AS payment_income_amount_or_date_mismatches
FROM income i JOIN payments p ON p.id=i.payment_id
WHERE i.amount IS DISTINCT FROM p.amount OR i.transaction_date IS DISTINCT FROM p.payment_date;

SELECT count(*) AS overpaid_bills FROM bills b
WHERE b.amount < (SELECT COALESCE(sum(p.amount),0) FROM payments p WHERE p.bill_id=b.id);

SELECT count(*) AS mismatched_reminder_recipients
FROM appointment_reminder_deliveries d JOIN appointments a ON a.id=d.appointment_id
WHERE d.status IN ('Scheduled','Processing','Available','Read') AND d.patient_id IS DISTINCT FROM a.patient_id;

SELECT count(*) AS import_audit_entries FROM audit_log WHERE action='IMPORT';
ROLLBACK;
