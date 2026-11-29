-- Run with authorized read-only access. Account identifiers are clinic information.
BEGIN READ ONLY;

-- Before upgrading, expect zero. Resolve any case-only username collisions separately.
SELECT count(*) AS case_conflicting_username_groups
FROM (
    SELECT lower(username) FROM spine_motion.users
    GROUP BY lower(username) HAVING count(*) > 1
) conflicts;

-- Run after the backend has applied the activation migration.
SELECT id, username, role, patient_id, active, must_change_password, password_changed_at
FROM spine_motion.users
WHERE role = 'PATIENT'
ORDER BY id DESC;

ROLLBACK;
