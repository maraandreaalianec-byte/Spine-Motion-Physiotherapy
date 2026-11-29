SET search_path TO spine_motion;

ALTER TABLE messages ADD COLUMN IF NOT EXISTS sender_id BIGINT REFERENCES users(id) ON DELETE SET NULL;
ALTER TABLE messages ADD COLUMN IF NOT EXISTS sender_side VARCHAR(7) CHECK (sender_side IN ('PATIENT','CLINIC'));
ALTER TABLE messages ADD COLUMN IF NOT EXISTS revision INTEGER NOT NULL DEFAULT 0;
ALTER TABLE messages ADD COLUMN IF NOT EXISTS edited_at TIMESTAMPTZ;
ALTER TABLE messages ADD COLUMN IF NOT EXISTS deleted_at TIMESTAMPTZ;
ALTER TABLE messages ADD COLUMN IF NOT EXISTS deleted_by BIGINT REFERENCES users(id) ON DELETE SET NULL;

-- Older messages only recorded a username. Do not assign ownership to accounts created
-- after the message, or to patient accounts linked to a different patient.
UPDATE messages m SET sender_id=u.id, sender_side=CASE WHEN u.role='PATIENT' THEN 'PATIENT' ELSE 'CLINIC' END
FROM users u
WHERE m.sender_side IS NULL AND m.sender=u.username AND u.created_at <= m.created_at
  AND (u.role IN ('OWNER','STAFF') OR (u.role='PATIENT' AND u.patient_id=m.patient_id))
  AND NOT EXISTS (
    SELECT 1 FROM audit_log a
    WHERE a.record_type='users' AND a.record_id=u.id AND a.action='UPDATE'
      AND a.created_at >= m.created_at
      AND a.new_value->>'username'=m.sender
      AND a.old_value->>'username' IS DISTINCT FROM a.new_value->>'username'
  );
UPDATE messages SET sender_side='CLINIC' WHERE sender_side IS NULL;

CREATE TABLE IF NOT EXISTS message_hides (
  id BIGINT GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  user_id BIGINT REFERENCES users(id) ON DELETE SET NULL,
  message_id BIGINT NOT NULL REFERENCES messages(id),
  hidden_at TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP,
  UNIQUE (user_id, message_id)
);

CREATE TABLE IF NOT EXISTS message_revisions (
  message_id BIGINT NOT NULL REFERENCES messages(id),
  revision INTEGER NOT NULL,
  previous_message TEXT NOT NULL,
  editor_id BIGINT REFERENCES users(id) ON DELETE SET NULL,
  revised_at TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP,
  PRIMARY KEY (message_id, revision)
);

CREATE INDEX IF NOT EXISTS messages_patient_thread_idx ON messages(patient_id, id);
CREATE INDEX IF NOT EXISTS messages_sender_idx ON messages(sender_id);
CREATE INDEX IF NOT EXISTS messages_deleted_by_idx ON messages(deleted_by);
CREATE INDEX IF NOT EXISTS messages_unseen_idx ON messages(patient_id, sender_side) WHERE seen_at IS NULL AND deleted_at IS NULL;
CREATE INDEX IF NOT EXISTS messages_pending_delivery_idx ON messages(sender_side, id) WHERE delivered_at IS NULL AND deleted_at IS NULL;
CREATE INDEX IF NOT EXISTS message_hides_message_idx ON message_hides(message_id);
CREATE INDEX IF NOT EXISTS message_revisions_editor_idx ON message_revisions(editor_id);

-- These tables are read and written only by the clinic's PostgreSQL service connection.
ALTER TABLE message_hides ENABLE ROW LEVEL SECURITY;
ALTER TABLE message_revisions ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON TABLE message_hides, message_revisions FROM PUBLIC;
