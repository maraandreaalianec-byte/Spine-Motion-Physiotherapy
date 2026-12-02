SET search_path TO spine_motion;

ALTER TABLE reminders ADD COLUMN IF NOT EXISTS active BOOLEAN NOT NULL DEFAULT true;
ALTER TABLE reminders ADD COLUMN IF NOT EXISTS updated_at TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP;
ALTER TABLE reminders ALTER COLUMN channel SET DEFAULT 'In-App';
ALTER TABLE reminders ADD COLUMN IF NOT EXISTS appointment_specific BOOLEAN NOT NULL DEFAULT false;
ALTER TABLE reminders ADD COLUMN IF NOT EXISTS target_patient_id BIGINT REFERENCES patients(id) ON DELETE SET NULL;
ALTER TABLE reminders ADD COLUMN IF NOT EXISTS target_appointment_id BIGINT REFERENCES appointments(id) ON DELETE SET NULL;
ALTER TABLE reminders ADD COLUMN IF NOT EXISTS created_by BIGINT REFERENCES users(id) ON DELETE SET NULL;
CREATE UNIQUE INDEX IF NOT EXISTS reminders_target_timing ON reminders(target_appointment_id, target_patient_id, minutes_before)
    WHERE appointment_specific;
ALTER TABLE reminders
    DROP CONSTRAINT IF EXISTS reminders_general_scope_check,
    ADD CONSTRAINT reminders_general_scope_check
        CHECK (appointment_specific OR (target_appointment_id IS NULL AND target_patient_id IS NULL));
-- Enforce new writes while retaining historical rows until approved retirement.
ALTER TABLE reminders
    DROP CONSTRAINT IF EXISTS reminders_in_app_channel_check,
    ADD CONSTRAINT reminders_in_app_channel_check CHECK (channel='In-App') NOT VALID;

ALTER TABLE appointment_reminder_deliveries ADD COLUMN IF NOT EXISTS patient_id BIGINT REFERENCES patients(id);
ALTER TABLE appointment_reminder_deliveries ADD COLUMN IF NOT EXISTS channel VARCHAR(10);
ALTER TABLE appointment_reminder_deliveries ALTER COLUMN channel SET DEFAULT 'In-App';
ALTER TABLE appointment_reminder_deliveries
    DROP CONSTRAINT IF EXISTS appointment_reminder_deliveries_status_check,
    ADD CONSTRAINT appointment_reminder_deliveries_status_check
    CHECK (channel IS NOT DISTINCT FROM 'In-App'
      AND status IN ('Scheduled','Processing','Failed','Skipped','Cancelled','Available','Read')) NOT VALID;
-- scheduled_for retains the appointment start for the existing unique key.
ALTER TABLE appointment_reminder_deliveries ADD COLUMN IF NOT EXISTS due_at TIMESTAMPTZ;
ALTER TABLE appointment_reminder_deliveries ADD COLUMN IF NOT EXISTS attempts INTEGER NOT NULL DEFAULT 0;
ALTER TABLE appointment_reminder_deliveries ADD COLUMN IF NOT EXISTS created_at TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP;
ALTER TABLE appointment_reminder_deliveries ADD COLUMN IF NOT EXISTS updated_at TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP;
ALTER TABLE appointment_reminder_deliveries ADD COLUMN IF NOT EXISTS notification_body TEXT;
ALTER TABLE appointment_reminder_deliveries ADD COLUMN IF NOT EXISTS notification_template TEXT;
ALTER TABLE appointment_reminder_deliveries ADD COLUMN IF NOT EXISTS available_at TIMESTAMPTZ;
ALTER TABLE appointment_reminder_deliveries ADD COLUMN IF NOT EXISTS read_at TIMESTAMPTZ;
UPDATE appointment_reminder_deliveries d
SET due_at=d.scheduled_for-r.minutes_before*INTERVAL '1 minute', channel='In-App',
    patient_id=a.patient_id,
    attempts=CASE WHEN d.attempted_at IS NOT NULL THEN 1 ELSE 0 END,
    status=CASE WHEN d.status='Queued' THEN 'Scheduled' ELSE d.status END
FROM reminders r, appointments a
WHERE d.due_at IS NULL AND r.id=d.reminder_id AND a.id=d.appointment_id AND r.channel='In-App'
  AND (d.channel IS NULL OR d.channel='In-App')
  AND d.status IN ('Queued','Scheduled','Processing','Failed','Skipped','Cancelled','Available','Read');

CREATE INDEX IF NOT EXISTS appointment_reminders_in_app_due ON appointment_reminder_deliveries
    (due_at, id) WHERE channel='In-App' AND status='Scheduled';
CREATE INDEX IF NOT EXISTS appointment_reminders_rule ON appointment_reminder_deliveries(reminder_id);
CREATE INDEX IF NOT EXISTS appointment_reminders_patient ON appointment_reminder_deliveries(patient_id);
CREATE INDEX IF NOT EXISTS appointment_reminders_in_app_feed ON appointment_reminder_deliveries(patient_id, available_at DESC, id DESC)
    WHERE channel='In-App' AND status IN ('Available','Read');
CREATE INDEX IF NOT EXISTS appointments_reminder_schedule ON appointments(visit_date, visit_time)
    WHERE status='Scheduled';

