SET search_path TO spine_motion;

-- External identifiers are scoped to a source and entity. They are never inferred from clinic IDs.
CREATE TABLE IF NOT EXISTS import_record_mappings (
    source VARCHAR(64) NOT NULL,
    record_type VARCHAR(32) NOT NULL,
    source_id VARCHAR(128) NOT NULL,
    record_id BIGINT NOT NULL CHECK (record_id > 0),
    created_at TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP,
    PRIMARY KEY (source, record_type, source_id)
);
REVOKE ALL ON TABLE import_record_mappings FROM PUBLIC;

CREATE INDEX IF NOT EXISTS audit_import_fingerprint_idx
    ON audit_log(record_type, (new_value->>'fingerprint')) WHERE action='IMPORT';

-- A filename in an old spreadsheet records provenance, separate from a downloadable receipt.
ALTER TABLE expenses ADD COLUMN IF NOT EXISTS source_receipt_name VARCHAR(255);
