SET search_path TO spine_motion;

-- Historical payments keep their original IDs and require no backfill.
ALTER TABLE payments ADD COLUMN IF NOT EXISTS request_id UUID;
CREATE UNIQUE INDEX IF NOT EXISTS payments_request_id_unique ON payments(request_id);
CREATE INDEX IF NOT EXISTS payments_bill_id_idx ON payments(bill_id);

-- Preserve existing references, including historical duplicates.
CREATE INDEX IF NOT EXISTS payments_reference_lookup_idx
    ON payments (lower(method), lower(btrim(reference_no))) WHERE reference_no IS NOT NULL;
