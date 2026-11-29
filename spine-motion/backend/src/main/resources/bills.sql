SET search_path TO spine_motion;

ALTER TABLE bills ADD COLUMN IF NOT EXISTS service_id BIGINT REFERENCES services(id);
ALTER TABLE bills ADD COLUMN IF NOT EXISTS service_name_snapshot VARCHAR(255);
ALTER TABLE bills ADD COLUMN IF NOT EXISTS discount_type VARCHAR(30);
ALTER TABLE bills ADD COLUMN IF NOT EXISTS discount_source VARCHAR(255);

-- Existing rows keep their original amounts. New snapshots must reconcile to the issued total.
ALTER TABLE bills ADD COLUMN IF NOT EXISTS service_rate NUMERIC(14,2)
    CHECK (service_rate IS NULL OR (
        service_id IS NOT NULL AND service_name_snapshot IS NOT NULL AND service_rate >= 0
        AND amount IS NOT NULL AND amount >= 0 AND discount IS NOT NULL AND discount >= 0
        AND amount = service_rate - discount
        AND ((discount = 0 AND discount_type IS NULL AND discount_source IS NULL)
          OR (discount > 0 AND discount_type IS NOT NULL AND (
            (discount_type IN ('PhilHealth', 'Senior Citizen') AND discount_source IS NULL)
            OR (discount_type = 'Others' AND discount_source IS NOT NULL AND btrim(discount_source) <> '')
          )))
    ));
CREATE INDEX IF NOT EXISTS bills_service_id_idx ON bills(service_id);
