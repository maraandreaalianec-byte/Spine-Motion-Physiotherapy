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

-- Missing migration objects appear as false or NULL without failing the audit.
SELECT to_regclass('import_record_mappings') IS NOT NULL AS import_mapping_table,
       to_regclass('audit_import_fingerprint_idx') IS NOT NULL AS import_fingerprint_index,
       to_regclass('notes_one_documented_note_per_appointment') IS NOT NULL AS documented_note_index;

WITH expected(table_name, column_name) AS (VALUES
    ('patients','condition_name'),
    ('users','birth_date'), ('users','sex'), ('users','mobile'), ('users','email'), ('users','address'),
    ('users','managed_password_reset'), ('users','session_version'),
    ('notes','former_recorded_by'), ('note_amendments','author_id'), ('note_amendments','former_author_id'),
    ('messages','former_sender_name'), ('messages','former_sender_role'),
    ('expenses','source_receipt_name'),
    ('import_record_mappings','source'), ('import_record_mappings','record_type'),
    ('import_record_mappings','source_id'), ('import_record_mappings','record_id'),
    ('import_record_mappings','created_at')
)
SELECT e.table_name, e.column_name, c.data_type, c.character_maximum_length, c.is_nullable, c.column_default
FROM expected e LEFT JOIN information_schema.columns c
  ON c.table_schema='spine_motion' AND c.table_name=e.table_name AND c.column_name=e.column_name
ORDER BY e.table_name,e.column_name;

SELECT conname, convalidated, pg_get_constraintdef(oid) AS definition
FROM pg_constraint WHERE conrelid=to_regclass('import_record_mappings')
ORDER BY conname;

SELECT c.relname AS index_name, i.indisvalid, pg_get_indexdef(i.indexrelid) AS definition
FROM pg_index i JOIN pg_class c ON c.oid=i.indexrelid
WHERE c.relnamespace='spine_motion'::regnamespace AND c.relname IN
    ('audit_import_fingerprint_idx','notes_one_documented_note_per_appointment','notes_recorded_by_idx',
     'note_amendments_author_idx','message_hides_user_idx','reminders_created_by_idx')
ORDER BY c.relname;

DO $audit$
DECLARE stale bigint;
BEGIN
    IF to_regclass('import_record_mappings') IS NULL THEN
        RAISE NOTICE 'Import mapping targets unavailable because the mapping table is absent.';
        RETURN;
    END IF;
    SELECT count(*) INTO stale FROM import_record_mappings m
    WHERE NOT CASE m.record_type
        WHEN 'patients' THEN EXISTS (SELECT 1 FROM patients WHERE id=m.record_id)
        WHEN 'appointments' THEN EXISTS (SELECT 1 FROM appointments WHERE id=m.record_id)
        WHEN 'notes' THEN EXISTS (SELECT 1 FROM notes WHERE id=m.record_id)
        WHEN 'bills' THEN EXISTS (SELECT 1 FROM bills WHERE id=m.record_id)
        WHEN 'payments' THEN EXISTS (SELECT 1 FROM payments WHERE id=m.record_id)
        WHEN 'expenses' THEN EXISTS (SELECT 1 FROM expenses WHERE id=m.record_id)
        WHEN 'services' THEN EXISTS (SELECT 1 FROM services WHERE id=m.record_id)
        WHEN 'categories' THEN EXISTS (SELECT 1 FROM categories WHERE id=m.record_id)
        WHEN 'programs' THEN EXISTS (SELECT 1 FROM programs WHERE id=m.record_id)
        WHEN 'income' THEN EXISTS (SELECT 1 FROM income WHERE id=m.record_id)
        ELSE false END;
    RAISE NOTICE 'Stale or unsupported import mapping targets: %', stale;
END
$audit$;
ROLLBACK;
