-- Run in Supabase SQL Editor after starting the Java application.
-- These read-only checks deliberately exclude password hashes and medical details.
SELECT id, name, username, role, patient_id, active, created_at
FROM spine_motion.users
ORDER BY id DESC;

SELECT id, name, created_at
FROM spine_motion.patients
ORDER BY id DESC;

SELECT u.id AS user_id, u.username, u.role, p.id AS patient_id, p.name AS patient_name
FROM spine_motion.users u
LEFT JOIN spine_motion.patients p ON p.id = u.patient_id
WHERE u.role = 'PATIENT';

SELECT id, username, role, active
FROM spine_motion.users
WHERE role IN ('OWNER', 'STAFF');

SELECT actor, action, record_type, record_id, created_at
FROM spine_motion.audit_log
WHERE action IN ('REGISTER', 'REGISTER_PATIENT', 'LOGIN', 'LOGIN_FAILED', 'LOGIN_PORTAL_MISMATCH')
ORDER BY id DESC;

-- If schema initialization reports duplicate patient-account relationships,
-- review these rows with the owner. Never delete accounts automatically.
SELECT patient_id, COUNT(*) AS account_count
FROM spine_motion.users
WHERE role = 'PATIENT' AND patient_id IS NOT NULL
GROUP BY patient_id HAVING COUNT(*) > 1;

-- Application tables and schema checks.
SELECT table_name FROM information_schema.tables
WHERE table_schema = 'spine_motion' AND table_type = 'BASE TABLE'
ORDER BY table_name;

-- Record references and financial totals only; no clinical notes or passwords.
SELECT id, patient_id, service_id, visit_date, status FROM spine_motion.appointments ORDER BY id DESC;
SELECT id, patient_id, appointment_id, amount, due_date FROM spine_motion.bills ORDER BY id DESC;
SELECT id, bill_id, amount, payment_date FROM spine_motion.payments ORDER BY id DESC;
SELECT id, amount, transaction_date, payment_id FROM spine_motion.income ORDER BY id DESC;
SELECT id, category_id, amount, transaction_date FROM spine_motion.expenses ORDER BY id DESC;
SELECT module, access_level FROM spine_motion.staff_permissions ORDER BY module;
SELECT id, actor, action, record_type, record_id, created_at FROM spine_motion.audit_log ORDER BY id DESC LIMIT 100;

-- Conflicts to review if the non-destructive index migration fails.
SELECT username, COUNT(*) AS account_count FROM spine_motion.users GROUP BY username HAVING COUNT(*) > 1;
