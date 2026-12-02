-- Manual only. See README for inventory, backup, approval, and rollout order.
-- Set the approval flag and reviewed counts in this same database session.
BEGIN;
SET LOCAL lock_timeout='5s';
SET LOCAL statement_timeout='60s';
LOCK TABLE spine_motion.reminders, spine_motion.appointment_reminder_deliveries IN ACCESS EXCLUSIVE MODE;

DO $approval$
DECLARE
    rules bigint;
    deliveries bigint;
    tests bigint := 0;
    preferences bigint := 0;
BEGIN
    IF current_setting('spine_motion.reminder_retirement_approved', true) IS DISTINCT FROM 'yes' THEN
        RAISE EXCEPTION 'Reminder retirement needs explicit approval and an independently verified backup';
    END IF;

    SELECT count(*) INTO rules FROM spine_motion.reminders WHERE channel IN ('Email','SMS');
    SELECT count(*) INTO deliveries FROM spine_motion.appointment_reminder_deliveries d
        JOIN spine_motion.reminders r ON r.id=d.reminder_id
        WHERE COALESCE(d.channel,r.channel) IN ('Email','SMS');
    IF to_regclass('spine_motion.reminder_test_deliveries') IS NOT NULL THEN
        LOCK TABLE spine_motion.reminder_test_deliveries IN ACCESS EXCLUSIVE MODE;
        SELECT count(*) INTO tests FROM spine_motion.reminder_test_deliveries;
    END IF;
    IF to_regclass('spine_motion.patient_reminder_preferences') IS NOT NULL THEN
        LOCK TABLE spine_motion.patient_reminder_preferences IN ACCESS EXCLUSIVE MODE;
        SELECT count(*) INTO preferences FROM spine_motion.patient_reminder_preferences;
    END IF;
    IF rules IS DISTINCT FROM current_setting('spine_motion.retire_rules_count', true)::bigint
        OR deliveries IS DISTINCT FROM current_setting('spine_motion.retire_deliveries_count', true)::bigint
        OR tests IS DISTINCT FROM current_setting('spine_motion.retire_tests_count', true)::bigint
        OR preferences IS DISTINCT FROM current_setting('spine_motion.retire_preferences_count', true)::bigint THEN
        RAISE EXCEPTION 'Reminder inventory changed. Verify counts again before retiring the records';
    END IF;
    IF EXISTS (
        SELECT 1 FROM pg_constraint
        WHERE contype='f' AND confrelid IN ('spine_motion.reminders'::regclass,
            'spine_motion.appointment_reminder_deliveries'::regclass,
            to_regclass('spine_motion.reminder_test_deliveries'), to_regclass('spine_motion.patient_reminder_preferences'))
          AND NOT (confrelid='spine_motion.reminders'::regclass
            AND conrelid='spine_motion.appointment_reminder_deliveries'::regclass
            AND conname='appointment_reminder_deliveries_reminder_id_fkey')
    ) OR EXISTS (
        SELECT 1 FROM pg_trigger WHERE NOT tgisinternal
          AND tgrelid IN ('spine_motion.reminders'::regclass,'spine_motion.appointment_reminder_deliveries'::regclass,
            to_regclass('spine_motion.reminder_test_deliveries'), to_regclass('spine_motion.patient_reminder_preferences'))
    ) THEN
        RAISE EXCEPTION 'An extra foreign key or trigger needs review before retirement';
    END IF;
    IF EXISTS (
        SELECT 1 FROM spine_motion.appointment_reminder_deliveries d
        JOIN spine_motion.reminders r ON r.id=d.reminder_id
        WHERE r.channel IN ('Email','SMS') AND COALESCE(d.channel,r.channel) NOT IN ('Email','SMS')
    ) THEN
        RAISE EXCEPTION 'An external rule owns a non-external delivery. Review the relationship before retirement';
    END IF;
END
$approval$;

CREATE SCHEMA IF NOT EXISTS spine_motion_reminder_archive;
REVOKE ALL ON SCHEMA spine_motion_reminder_archive FROM PUBLIC;
CREATE TABLE IF NOT EXISTS spine_motion_reminder_archive.retired_records (
    source_table text NOT NULL,
    record_key text NOT NULL,
    original_row jsonb NOT NULL,
    retired_at timestamptz NOT NULL DEFAULT CURRENT_TIMESTAMP,
    PRIMARY KEY (source_table, record_key)
);
ALTER TABLE spine_motion_reminder_archive.retired_records ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON TABLE spine_motion_reminder_archive.retired_records FROM PUBLIC;

DO $archive$
DECLARE
    role_name text;
BEGIN
    FOREACH role_name IN ARRAY ARRAY['anon','authenticated','service_role'] LOOP
        IF to_regrole(role_name) IS NOT NULL THEN
            EXECUTE format('REVOKE ALL ON SCHEMA spine_motion_reminder_archive FROM %I', role_name);
            EXECUTE format('REVOKE ALL ON TABLE spine_motion_reminder_archive.retired_records FROM %I', role_name);
        END IF;
    END LOOP;

    IF to_regclass('spine_motion.reminder_test_deliveries') IS NOT NULL THEN
        INSERT INTO spine_motion_reminder_archive.retired_records(source_table,record_key,original_row)
        SELECT 'reminder_test_deliveries',t.id::text,to_jsonb(t) FROM spine_motion.reminder_test_deliveries t;
    END IF;
    IF to_regclass('spine_motion.patient_reminder_preferences') IS NOT NULL THEN
        INSERT INTO spine_motion_reminder_archive.retired_records(source_table,record_key,original_row)
        SELECT 'patient_reminder_preferences',p.patient_id::text,to_jsonb(p) FROM spine_motion.patient_reminder_preferences p;
    END IF;
END
$archive$;

-- Move rows with their original status and ID, so queued attempts are retired
-- and their audit references can still be reconciled by an archive custodian.
WITH retired AS (
    DELETE FROM spine_motion.appointment_reminder_deliveries d USING spine_motion.reminders r
    WHERE d.reminder_id=r.id AND COALESCE(d.channel,r.channel) IN ('Email','SMS')
    RETURNING d.*
)
INSERT INTO spine_motion_reminder_archive.retired_records(source_table,record_key,original_row)
SELECT 'appointment_reminder_deliveries',d.id::text,to_jsonb(d) FROM retired d;

WITH retired AS (
    DELETE FROM spine_motion.reminders r WHERE r.channel IN ('Email','SMS')
      AND NOT EXISTS (SELECT 1 FROM spine_motion.appointment_reminder_deliveries d WHERE d.reminder_id=r.id)
    RETURNING r.*
)
INSERT INTO spine_motion_reminder_archive.retired_records(source_table,record_key,original_row)
SELECT 'reminders',r.id::text,to_jsonb(r) FROM retired r;

ALTER TABLE spine_motion.reminders VALIDATE CONSTRAINT reminders_in_app_channel_check;
ALTER TABLE spine_motion.appointment_reminder_deliveries VALIDATE CONSTRAINT appointment_reminder_deliveries_status_check;
DROP TABLE IF EXISTS spine_motion.reminder_test_deliveries RESTRICT;
DROP TABLE IF EXISTS spine_motion.patient_reminder_preferences RESTRICT;
DROP INDEX IF EXISTS spine_motion.appointment_reminders_due RESTRICT;
DROP INDEX IF EXISTS spine_motion.reminder_deliveries_queued RESTRICT;
ALTER TABLE spine_motion.reminders DROP COLUMN IF EXISTS subject RESTRICT, DROP COLUMN IF EXISTS pair_id RESTRICT;
ALTER TABLE spine_motion.appointment_reminder_deliveries
    DROP COLUMN IF EXISTS next_attempt_at RESTRICT,
    DROP COLUMN IF EXISTS sent_at RESTRICT,
    DROP COLUMN IF EXISTS provider_id RESTRICT,
    DROP COLUMN IF EXISTS retryable RESTRICT;

SELECT source_table,count(*) AS archived_records
FROM spine_motion_reminder_archive.retired_records GROUP BY source_table ORDER BY source_table;
COMMIT;
