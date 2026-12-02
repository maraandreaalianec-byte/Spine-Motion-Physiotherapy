-- Aggregate-only inventory. Run with the Supabase application schema owner.
BEGIN TRANSACTION READ ONLY;
SET LOCAL search_path TO spine_motion, pg_catalog;

SELECT to_regnamespace('spine_motion') IS NOT NULL AS application_schema_present;

SELECT channel, active, count(*) AS rules
FROM (SELECT channel, COALESCE((to_jsonb(r)->>'active')::boolean, true) AS active FROM reminders r) states
GROUP BY channel, active ORDER BY channel, active;

SELECT channel, status, count(*) AS deliveries,
       count(*) FILTER (WHERE was_read) AS read_deliveries
FROM (
    SELECT COALESCE(to_jsonb(d)->>'channel', r.channel) AS channel, d.status,
           to_jsonb(d)->>'read_at' IS NOT NULL AS was_read
    FROM appointment_reminder_deliveries d JOIN reminders r ON r.id=d.reminder_id
) states GROUP BY channel, status ORDER BY channel, status;

SELECT count(DISTINCT i.id) AS in_app_rules_sharing_an_external_pair
FROM reminders i JOIN reminders e
  ON to_jsonb(i)->>'pair_id'=to_jsonb(e)->>'pair_id'
WHERE i.channel='In-App' AND e.channel IN ('Email','SMS');

SELECT count(*) FILTER (WHERE record_type='reminders') AS rule_audit_entries,
       count(*) FILTER (WHERE record_type='appointment_reminder_deliveries') AS delivery_audit_entries,
       count(*) FILTER (WHERE record_type='reminder_test_deliveries') AS external_test_audit_entries
FROM audit_log;

DO $inventory$
DECLARE
    name text;
    rows bigint;
BEGIN
    FOREACH name IN ARRAY ARRAY['reminder_test_deliveries','patient_reminder_preferences'] LOOP
        IF to_regclass(format('spine_motion.%I', name)) IS NOT NULL THEN
            EXECUTE format('SELECT count(*) FROM spine_motion.%I', name) INTO rows;
            RAISE NOTICE 'Optional table % has % rows', name, rows;
        ELSE
            RAISE NOTICE 'Optional table % is absent', name;
        END IF;
    END LOOP;
END
$inventory$;

SELECT c.table_name,c.column_name,c.data_type
FROM information_schema.columns c WHERE c.table_schema='spine_motion'
  AND c.table_name IN ('reminders','appointment_reminder_deliveries','reminder_test_deliveries','patient_reminder_preferences')
ORDER BY c.table_name,c.ordinal_position;

SELECT c.conrelid::regclass AS source_table,c.conname,pg_get_constraintdef(c.oid) AS definition
FROM pg_constraint c
WHERE c.conrelid IN (to_regclass('reminders'),to_regclass('appointment_reminder_deliveries'),
        to_regclass('reminder_test_deliveries'),to_regclass('patient_reminder_preferences'))
   OR c.confrelid IN (to_regclass('reminders'),to_regclass('appointment_reminder_deliveries'),
        to_regclass('reminder_test_deliveries'),to_regclass('patient_reminder_preferences'))
ORDER BY source_table,c.conname;

SELECT tablename,indexname FROM pg_indexes WHERE schemaname='spine_motion'
 AND tablename IN ('reminders','appointment_reminder_deliveries','reminder_test_deliveries','patient_reminder_preferences')
ORDER BY tablename,indexname;
SELECT event_object_table,trigger_name FROM information_schema.triggers WHERE event_object_schema='spine_motion'
 AND event_object_table IN ('reminders','appointment_reminder_deliveries','reminder_test_deliveries','patient_reminder_preferences');
SELECT view_schema,view_name,table_name FROM information_schema.view_table_usage WHERE table_schema='spine_motion'
 AND table_name IN ('reminders','appointment_reminder_deliveries','reminder_test_deliveries','patient_reminder_preferences');
SELECT nonquoted.routine_name FROM information_schema.routines nonquoted
WHERE nonquoted.routine_schema='spine_motion' AND nonquoted.routine_definition ~
 '(appointment_reminder_deliveries|patient_reminder_preferences|reminder_test_deliveries|\mreminders\M)';
ROLLBACK;
