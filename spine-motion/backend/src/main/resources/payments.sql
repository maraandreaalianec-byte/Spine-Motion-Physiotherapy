SET search_path TO spine_motion;

-- Historic IDs and payment fields stay intact. Freeze the available receipt labels once.
ALTER TABLE payments ADD COLUMN IF NOT EXISTS request_id UUID;
ALTER TABLE payments ADD COLUMN IF NOT EXISTS receipt_patient_name VARCHAR(255);
ALTER TABLE payments ADD COLUMN IF NOT EXISTS receipt_service_name VARCHAR(255);
UPDATE payments p
SET receipt_patient_name=COALESCE(p.receipt_patient_name, person.name),
    receipt_service_name=COALESCE(p.receipt_service_name, b.service_name_snapshot, a.service_name_snapshot, s.name)
FROM bills b LEFT JOIN patients person ON person.id=b.patient_id
JOIN appointments a ON a.id=b.appointment_id
JOIN services s ON s.id=COALESCE(b.service_id, a.service_id)
WHERE p.bill_id=b.id
  AND (p.receipt_service_name IS NULL OR (p.receipt_patient_name IS NULL AND person.name IS NOT NULL));

CREATE UNIQUE INDEX IF NOT EXISTS payments_request_id_unique ON payments(request_id);
CREATE INDEX IF NOT EXISTS payments_bill_id_idx ON payments(bill_id);
CREATE INDEX IF NOT EXISTS audit_payment_creation_idx ON audit_log(record_id, id)
    WHERE record_type='payments' AND action='CREATE';

-- Preserve existing references, including historical duplicates.
CREATE INDEX IF NOT EXISTS payments_reference_lookup_idx
    ON payments (lower(method), lower(btrim(reference_no))) WHERE reference_no IS NOT NULL;
