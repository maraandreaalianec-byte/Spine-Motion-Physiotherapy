# Supabase setup

See the root README.md for the supported Windows startup process. The backend uses PostgreSQL Session pooler only (no H2 or MySQL fallback).

- Host: `aws-1-ap-northeast-2.pooler.supabase.com`
- Port: `5432`
- Database: `postgres`
- Username: `postgres.badzpymcgqurvjrqlofu`
- JDBC: `jdbc:postgresql://aws-1-ap-northeast-2.pooler.supabase.com:5432/postgres?sslmode=require&connectTimeout=10`
- Schema: `spine_motion` (private, not exposed to the Supabase Data API)
- Password: masked prompt -> `DB_PASSWORD` process environment. Do not percent-encode a password supplied separately to JDBC.

Schema initialization runs at startup. Back up existing data before allowing migrations; scripts do not drop/truncate tables or overwrite owner credentials. For an older incompatible database, review the actual SQL exception and existing schema before applying additional migrations. Do not run integration tests against a production clinic database.

The SQL verification script in this folder is read-only; use it in the authenticated SQL editor, not a public frontend. Application accounts are stored in `spine_motion.users` and use BCrypt, not Supabase Auth. Rotate the previously shared database password. For production use TLS to the browser, secure session cookies, a least-privilege database role, backup/restore testing and independent security/privacy review.
