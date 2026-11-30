SET search_path TO spine_motion;

ALTER TABLE categories ADD COLUMN IF NOT EXISTS active BOOLEAN NOT NULL DEFAULT TRUE;
CREATE INDEX IF NOT EXISTS categories_normalized_name_idx ON categories(lower(btrim(name)));
-- Enforce uniqueness for new names without renaming or merging pre-existing categories.
CREATE OR REPLACE FUNCTION spine_motion.check_expense_category_name() RETURNS trigger
LANGUAGE plpgsql SET search_path = spine_motion, pg_catalog AS '
DECLARE normalized text := lower(btrim(NEW.name));
BEGIN
    IF TG_OP = ''UPDATE'' THEN
        IF lower(btrim(OLD.name)) = normalized THEN RETURN NEW; END IF;
    END IF;
    PERFORM pg_advisory_xact_lock(hashtext(''spine_motion.categories''), hashtext(normalized));
    IF EXISTS (SELECT 1 FROM categories WHERE lower(btrim(name))=normalized AND id IS DISTINCT FROM NEW.id) THEN
        RAISE unique_violation USING MESSAGE = ''An expense category with this name already exists'';
    END IF;
    RETURN NEW;
END';
CREATE OR REPLACE TRIGGER expense_category_unique_name BEFORE INSERT OR UPDATE OF name ON categories
    FOR EACH ROW EXECUTE FUNCTION spine_motion.check_expense_category_name();

-- Mark even a pre-populated catalog as initialized, so deleting all unused categories cannot reseed it.
CREATE UNIQUE INDEX IF NOT EXISTS expense_category_initialization_idx ON audit_log(record_type, action)
    WHERE record_type='categories' AND action='INITIALIZE';
WITH initialization AS (
    INSERT INTO audit_log(actor,action,record_type) VALUES('system','INITIALIZE','categories')
    ON CONFLICT DO NOTHING RETURNING id
)
INSERT INTO categories(name)
SELECT defaults.name FROM initialization CROSS JOIN (VALUES
    ('Clinic Rent'), ('Utilities'), ('Medical Supplies'), ('Therapy Equipment'), ('Salaries and Wages'),
    ('Internet and Communication'), ('Equipment Maintenance'), ('Office Supplies'), ('Cleaning and Sanitation'),
    ('Marketing and Advertising'), ('Professional Development'), ('Transportation'), ('Miscellaneous')
) AS defaults(name) WHERE NOT EXISTS (SELECT 1 FROM categories);

ALTER TABLE expenses ADD COLUMN IF NOT EXISTS payment_method VARCHAR(40);
ALTER TABLE expenses ADD COLUMN IF NOT EXISTS reference_no VARCHAR(255);
ALTER TABLE expenses ADD COLUMN IF NOT EXISTS updated_at TIMESTAMPTZ;
ALTER TABLE expenses ADD COLUMN IF NOT EXISTS request_id UUID;
ALTER TABLE expenses ADD COLUMN IF NOT EXISTS request_hash BYTEA;
ALTER TABLE expenses ADD COLUMN IF NOT EXISTS recurring_id BIGINT REFERENCES recurring(id);
ALTER TABLE expenses ADD COLUMN IF NOT EXISTS recurring_due_date DATE;
CREATE UNIQUE INDEX IF NOT EXISTS expenses_request_id_idx ON expenses(request_id);
CREATE UNIQUE INDEX IF NOT EXISTS expenses_recurring_occurrence_idx ON expenses(recurring_id, recurring_due_date);
CREATE INDEX IF NOT EXISTS expenses_category_id_idx ON expenses(category_id);
CREATE INDEX IF NOT EXISTS recurring_category_id_idx ON recurring(category_id);

ALTER TABLE expense_receipts ADD COLUMN IF NOT EXISTS content_type VARCHAR(40);
ALTER TABLE expense_receipts ADD COLUMN IF NOT EXISTS uploaded_at TIMESTAMPTZ;
CREATE INDEX IF NOT EXISTS audit_expense_creation_idx ON audit_log(record_id, id)
    WHERE record_type='expenses' AND action='CREATE';
