SET search_path TO spine_motion;

ALTER TABLE services ADD COLUMN IF NOT EXISTS active BOOLEAN NOT NULL DEFAULT TRUE;
ALTER TABLE services ADD COLUMN IF NOT EXISTS updated_at TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP;
ALTER TABLE appointments ADD COLUMN IF NOT EXISTS service_name_snapshot VARCHAR(255);
ALTER TABLE appointments ADD COLUMN IF NOT EXISTS service_rate NUMERIC(14,2) CHECK (service_rate >= 0);

-- Freeze the best available baseline once. Issued bills keep their original amounts.
WITH baseline AS (
    SELECT a.id, COALESCE(b.service_name_snapshot, s.name) AS service_name,
           COALESCE(b.service_rate, b.amount + COALESCE(b.discount, 0), s.rate) AS rate
    FROM appointments a JOIN services s ON s.id=a.service_id
    LEFT JOIN bills b ON b.appointment_id=a.id AND (b.service_id=a.service_id OR b.service_id IS NULL)
    WHERE a.service_rate IS NULL
)
UPDATE appointments a SET service_name_snapshot=baseline.service_name, service_rate=baseline.rate
FROM baseline WHERE a.id=baseline.id AND baseline.rate BETWEEN 0 AND 999999999999.99;
