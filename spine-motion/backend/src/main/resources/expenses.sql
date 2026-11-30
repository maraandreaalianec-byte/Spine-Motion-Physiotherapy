SET search_path TO spine_motion;

ALTER TABLE categories ADD COLUMN IF NOT EXISTS active BOOLEAN NOT NULL DEFAULT TRUE;
ALTER TABLE categories ADD COLUMN IF NOT EXISTS status VARCHAR(32);
UPDATE categories
SET status = CASE WHEN active THEN 'Active' ELSE 'Inactive' END
WHERE status IS NULL;
ALTER TABLE categories ALTER COLUMN status SET DEFAULT 'Active';
ALTER TABLE categories ALTER COLUMN status SET NOT NULL;
DO '
BEGIN
    UPDATE categories SET status = ''Inactive'', active = FALSE
    WHERE status IN (''Draft'', ''Pending Review'', ''Suspended'', ''Retired'');
    IF EXISTS (
        SELECT 1 FROM pg_constraint
        WHERE conname = ''categories_status_allowed_check''
          AND conrelid = ''spine_motion.categories''::regclass
          AND position(''Overdue'' in pg_get_constraintdef(oid)) = 0
    ) THEN
        ALTER TABLE categories DROP CONSTRAINT categories_status_allowed_check;
    END IF;
    IF NOT EXISTS (
        SELECT 1 FROM pg_constraint
        WHERE conname = ''categories_status_allowed_check''
          AND conrelid = ''spine_motion.categories''::regclass
    ) THEN
        ALTER TABLE categories ADD CONSTRAINT categories_status_allowed_check
            CHECK (status IN (''Active'', ''Overdue'', ''Due Soon'', ''Upcoming'',
                              ''Inactive'', ''Ended'', ''Archived''));
    END IF;
END
';
CREATE OR REPLACE FUNCTION spine_motion.sync_expense_category_status() RETURNS trigger
LANGUAGE plpgsql SET search_path = spine_motion, pg_catalog AS '
BEGIN
    IF TG_OP = ''INSERT'' THEN
        IF NEW.status IS NULL THEN
            NEW.status := CASE WHEN COALESCE(NEW.active, TRUE) THEN ''Active'' ELSE ''Inactive'' END;
        ELSIF NEW.status = ''Active'' AND NEW.active IS FALSE THEN
            NEW.status := ''Inactive'';
        END IF;
        NEW.active := NEW.status = ''Active'';
    ELSIF NEW.status IS DISTINCT FROM OLD.status THEN
        NEW.active := NEW.status = ''Active'';
    ELSIF NEW.active IS DISTINCT FROM OLD.active THEN
        NEW.status := CASE WHEN NEW.active THEN ''Active'' ELSE ''Inactive'' END;
    END IF;
    RETURN NEW;
END';
CREATE OR REPLACE TRIGGER expense_category_status_sync BEFORE INSERT OR UPDATE ON categories
    FOR EACH ROW EXECUTE FUNCTION spine_motion.sync_expense_category_status();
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
ALTER TABLE expenses ADD COLUMN IF NOT EXISTS notes TEXT;
CREATE UNIQUE INDEX IF NOT EXISTS expenses_request_id_idx ON expenses(request_id);
CREATE UNIQUE INDEX IF NOT EXISTS expenses_recurring_occurrence_idx ON expenses(recurring_id, recurring_due_date);
CREATE INDEX IF NOT EXISTS expenses_category_id_idx ON expenses(category_id);
CREATE INDEX IF NOT EXISTS recurring_category_id_idx ON recurring(category_id);

ALTER TABLE recurring ADD COLUMN IF NOT EXISTS first_due DATE;
ALTER TABLE recurring ADD COLUMN IF NOT EXISTS anchor_day SMALLINT;
ALTER TABLE recurring ADD COLUMN IF NOT EXISTS end_date DATE;
ALTER TABLE recurring ADD COLUMN IF NOT EXISTS payee VARCHAR(255);
ALTER TABLE recurring ADD COLUMN IF NOT EXISTS notes TEXT;
ALTER TABLE recurring ADD COLUMN IF NOT EXISTS active BOOLEAN NOT NULL DEFAULT TRUE;
ALTER TABLE recurring ADD COLUMN IF NOT EXISTS archived BOOLEAN NOT NULL DEFAULT FALSE;
ALTER TABLE recurring ADD COLUMN IF NOT EXISTS archived_on DATE;
UPDATE recurring r
SET first_due = COALESCE(
        (SELECT MIN(e.recurring_due_date) FROM expenses e WHERE e.recurring_id=r.id),
        r.next_due
    )
WHERE first_due IS NULL;
UPDATE recurring r
SET anchor_day = EXTRACT(DAY FROM r.first_due)::SMALLINT
WHERE anchor_day IS NULL;
ALTER TABLE recurring ALTER COLUMN first_due SET NOT NULL;
ALTER TABLE recurring ALTER COLUMN anchor_day SET NOT NULL;
ALTER TABLE recurring ALTER COLUMN anchor_day SET DEFAULT 1;
UPDATE recurring SET frequency='Annually' WHERE frequency='Yearly';

CREATE TABLE IF NOT EXISTS recurring_pause_periods (
    id BIGINT GENERATED BY DEFAULT AS IDENTITY PRIMARY KEY,
    recurring_id BIGINT NOT NULL REFERENCES recurring(id) ON DELETE CASCADE,
    paused_on DATE NOT NULL,
    resumed_on DATE,
    CHECK (resumed_on IS NULL OR resumed_on >= paused_on)
);
CREATE INDEX IF NOT EXISTS recurring_pause_periods_schedule_idx
    ON recurring_pause_periods(recurring_id, paused_on, resumed_on);
CREATE UNIQUE INDEX IF NOT EXISTS recurring_pause_periods_open_idx
    ON recurring_pause_periods(recurring_id) WHERE resumed_on IS NULL;

ALTER TABLE expense_receipts ADD COLUMN IF NOT EXISTS content_type VARCHAR(40);
ALTER TABLE expense_receipts ADD COLUMN IF NOT EXISTS uploaded_at TIMESTAMPTZ;
CREATE INDEX IF NOT EXISTS audit_expense_creation_idx ON audit_log(record_id, id)
    WHERE record_type='expenses' AND action='CREATE';
