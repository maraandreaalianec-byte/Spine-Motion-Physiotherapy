SET search_path TO spine_motion;

-- Accounts can create a patient profile before clinical documentation is available.
ALTER TABLE patients ALTER COLUMN condition_name DROP NOT NULL;

ALTER TABLE users ADD COLUMN IF NOT EXISTS birth_date DATE;
ALTER TABLE users ADD COLUMN IF NOT EXISTS sex VARCHAR(255);
ALTER TABLE users ADD COLUMN IF NOT EXISTS mobile VARCHAR(255);
ALTER TABLE users ADD COLUMN IF NOT EXISTS email VARCHAR(255);
ALTER TABLE users ADD COLUMN IF NOT EXISTS address TEXT;
ALTER TABLE users ADD COLUMN IF NOT EXISTS managed_password_reset BOOLEAN NOT NULL DEFAULT false;
ALTER TABLE users ADD COLUMN IF NOT EXISTS session_version BIGINT NOT NULL DEFAULT 0;

-- Keep the original clinical author ID and display name after detaching the login.
ALTER TABLE notes ADD COLUMN IF NOT EXISTS former_recorded_by BIGINT;
ALTER TABLE note_amendments ADD COLUMN IF NOT EXISTS former_author_id BIGINT;
ALTER TABLE note_amendments ALTER COLUMN author_id DROP NOT NULL;
CREATE UNIQUE INDEX IF NOT EXISTS notes_one_documented_note_per_appointment
    ON notes(appointment_id)
    WHERE appointment_id IS NOT NULL AND (recorded_by IS NOT NULL OR former_recorded_by IS NOT NULL);
CREATE INDEX IF NOT EXISTS notes_recorded_by_idx ON notes(recorded_by);
CREATE INDEX IF NOT EXISTS note_amendments_author_idx ON note_amendments(author_id);
CREATE INDEX IF NOT EXISTS message_hides_user_idx ON message_hides(user_id);
CREATE INDEX IF NOT EXISTS reminders_created_by_idx ON reminders(created_by);

ALTER TABLE messages ADD COLUMN IF NOT EXISTS former_sender_name VARCHAR(255);
ALTER TABLE messages ADD COLUMN IF NOT EXISTS former_sender_role VARCHAR(255);
