# Spine & Motion Physiotherapy Clinic Management and Financial Monitoring System

React / Vite + Java 17 / Spring Boot 4.2.0 + Spring Security / JDBC + Supabase PostgreSQL. Owner and Staff share the Clinic Dashboard; Patient uses the Patient Dashboard. All accounts use the custom Java authentication system, not Supabase Auth.

See [requirements and verification coverage](docs/requirements-coverage.md) for the workbook mapping and open requirements. Use a disposable PostgreSQL database for tests that create, change, or delete records.

## 1. Prepare Windows / VS Code

1. Open the `spine-motion` folder in VS Code.
2. Install JDK 17 or 21, Apache Maven 3.9+, and Node.js 22. Check in a new PowerShell terminal:
   ```powershell
   java -version
   mvn -version
   node -v
   npm -v
   ```
   The project compiles for Java 17. Spring Boot also supports the Java 21 and Java 26 runtimes. If Maven is not recognized, add Maven's `bin` folder to PATH and reopen VS Code. Do not use MySQL.
3. Confirm the active Supabase project and Session pooler settings in the dashboard. The backend uses SSL, PostgreSQL on port 5432, and the private `spine_motion` schema. Keep that schema out of exposed Data API schemas. Supply the database password separately to JDBC through `DB_PASSWORD` with its original characters. Back up existing data before migrations.

## 2. Start the backend (Terminal 1)

From the `spine-motion` folder:

```powershell
cd backend
powershell -NoProfile -ExecutionPolicy Bypass -File .\start-backend.ps1
```

The bypass applies only to that child PowerShell process. Enter the current Supabase database password at the masked prompt. The script uses the supplied Session pooler settings and performs `mvn clean verify` before starting `mvn spring-boot:run`. Keep this terminal open. Wait for Spring Boot's `Started Clinic` message, not just a Tomcat startup line.

**Only if no OWNER account exists:** stop the failed startup, then run:

```powershell
powershell -NoProfile -ExecutionPolicy Bypass -File .\start-backend.ps1 -InitializeOwner
```

Enter an initial owner password (at least 12 characters, maximum 72 UTF-8 bytes). The initial username is `owner`. The application never resets existing owners, even if this switch is passed. Existing owners use their existing login username/password; the database password is not the owner password.

## 3. Check backend readiness (Terminal 2)

```powershell
Invoke-RestMethod http://127.0.0.1:8080/api/health
```

Expected when ready: `backend`, `database`, `schema`, and `ready` are all `True`. The endpoint runs `SELECT 1` and verifies access to the required tables. It returns HTTP 503 if a check fails. Run [aggregate integrity checks](backend/tools/system-integrity.sql) in a trusted read-only SQL session to check foreign keys, account ownership, and payment reconciliation without returning individual patient records.

To run the standalone, read-only `DatabaseCheck.java` utility, use a PowerShell session that already has the `DB_HOST`, `DB_PORT`, `DB_NAME`, `DB_USER`, and `DB_PASSWORD` environment variables set. From `backend`:

```powershell
mvn test-compile dependency:build-classpath "-Dmdep.outputFile=target/database-check-classpath.txt"
$databaseCheckClasspath = (Get-Content target/database-check-classpath.txt -Raw).Trim()
java -cp "target/test-classes;$databaseCheckClasspath" DatabaseCheck
```

### Automatic appointment reminders

**In-App Notification** is the only appointment reminder channel. Create or activate a rule under **Administration → Reminder Settings**. Keep the Spring Boot backend running. It schedules eligible appointments in Asia/Manila, publishes due notifications to the linked active patient account, and permits catch-up for up to two hours while the appointment is still upcoming. The patient dashboard bell shows upcoming reminders, links to the appointment, and persists read status. Delivery History retains the result when a scheduled visit changes or is cancelled. Templates keep the existing appointment variables, the optional meeting link, and legacy {date} and {time} placeholders. CLINIC_REMINDER_CONTACT is optional and contains a public clinic contact for templates.

Stop the previous clinic backend before deploying the in-app-only version. The existing launcher applies appointment-reminders.sql on startup. This startup migration only changes the in-app schema and guards new writes. It preserves legacy rows for the separate retirement below. Remove or revoke unused reminder credentials in the deployment secret store. The former variables are SPRING_MAIL_HOST, SPRING_MAIL_PORT, SPRING_MAIL_USERNAME, SPRING_MAIL_PASSWORD, SPRING_MAIL_PROPERTIES_MAIL_SMTP_AUTH, CLINIC_REMINDER_FROM, TWILIO_ACCOUNT_SID, TWILIO_AUTH_TOKEN, and TWILIO_SMS_SENDER. Retain any credentials used independently elsewhere.

New reminders default to a selected patient and appointment. Use the clinic-wide option to create a reusable rule. The startup migration adds nullable target and creator references and keeps existing rules clinic-wide. A selected-appointment rule takes precedence when both scopes schedule the same delivery time. If the notification was already posted, the scheduler keeps that delivery. Due reminders follow the existing two-hour catch-up window.

#### One-time Supabase retirement of legacy external reminders

1. Stop older reminder workers and run [the read-only inventory](backend/tools/reminder-retirement-inventory.sql) against the confirmed application schema with approved database access. Record the counts and review foreign keys, custom triggers, and dependencies. Check for any in-app rules that share an external pair.
2. Save an approved recoverable backup for this project. Use a verified Supabase restore point or an encrypted pg_dump of the spine_motion schema outside the Git worktree. Verify restore availability and restore the backup into an isolated PostgreSQL instance before the live change. Account and contact information in a backup must stay in approved storage.
3. After the updated backend has run its startup migration, pause the clinic backend for the cleanup. Obtain explicit approval for the reviewed inventory and backup. In one psql session set ON_ERROR_STOP, the approval flag, and all four reviewed counts, then run the [manual retirement migration](backend/tools/retire-external-reminders.sql). This script is outside the startup initializer. An inventory mismatch, unexpected dependency, or malformed channel relationship rolls back the transaction.
4. Re-run the inventory. Confirm that the obsolete tables are absent and that in-app rules, history, and read timestamps match the pre-cleanup inventory. Keep spine_motion_reminder_archive outside the exposed Data API schemas. Restart the updated backend and confirm /api/health is ready before reopening the app.

| Session setting | Value |
| --- | --- |
| spine_motion.reminder_retirement_approved | yes, only after confirmation and backup |
| spine_motion.retire_rules_count | Reviewed external rule count |
| spine_motion.retire_deliveries_count | Reviewed external delivery count |
| spine_motion.retire_tests_count | Reviewed test-delivery row count |
| spine_motion.retire_preferences_count | Reviewed external consent row count |

For example, set each reviewed value with SET spine_motion.retire_rules_count = '0'; in the same session before using the psql file command. The migration retains original external records in a restricted schema, removes only their active rows and provider-only structures, and leaves the audit log intact.

If the cleanup fails before commit, issue ROLLBACK and correct the blocker. For a rollback after commit, stop writes and restore the verified backup into an isolated database. Reconcile the reminder records, audit references and read timestamps there. Have the database owner restore the reviewed reminder structures and rows from that copy and archive before switching versions. Reconcile any subsequent in-app writes before a live restore.

**Requirements scope change**. In the official requirements workbook, Functional Requirements cell C11, Objective 3, Module 3, Transaction 1 requires SMS or email delivery before an appointment. In-app delivery implements the automatic appointment reminder behavior and retains rule configuration and current notification history. The external delivery requirement and its retry workflow require an approved workbook revision. The workbook is unchanged.


## 4. Start React (Terminal 2)

Open a new terminal at the project root, then:

```powershell
cd frontend
npm ci
npm run build
npm run dev
```

Open http://localhost:5173. Vite proxies `/api` to `http://127.0.0.1:8080`. Keep both terminals open. If port 5173 is occupied, close the older Vite instance rather than starting a different copy. Use the same browser origin for the entire session. Clear old localhost site cookies if switching between older and newer application copies.

## 5. Verify accounts and persistence

- Clinic personnel: sign in with the existing owner credentials. Staff registration requires valid owner credentials; the owner can also manage users and staff permissions from the clinic dashboard.
- Patient, Staff, and Owner accounts can open **Profile** from the account section to view their account details, upload or remove their profile picture, and change their password. Patient account settings are integrated into the existing **My Profile** page, preserving its patient record details. Profile pictures are kept in the private `spine_motion.user_profile_pictures` table and are served through the authenticated Java API.
- Patient: register a fictional patient on a disposable test database, confirm consent and password confirmation, then verify the Patient Dashboard appears. Logout, login again, refresh the page and check `/api/me`.
- The account and patient record are inserted together in a database transaction. Passwords are BCrypt hashes. A duplicate username or other integrity failure rolls back the transaction.
- Use Supabase SQL Editor with `docs/verify-accounts.sql` to check accounts, patient links, appointments, payments, income, expenses and permissions. Custom accounts will not appear under Supabase Authentication > Users; they are in `spine_motion.users`.
- Restart the Java backend and confirm the fictional account and records remain. Session cookies are intentionally invalidated by a full server restart; persistent accounts are not.
- Run `node tests/api-client.mjs`, `node tests/permissions-ui.mjs`, `node tests/appointment-services.mjs`, and `node tests/patient-search.mjs` at the root. For real integration tests, run `python tests/auth-smoke.py` and `python tests/permissions-smoke.py` **only on a disposable database**. The tests create fictional records. Read the prompts first.

### Previous records import

Sign in as Owner and open **Administration → Import records**. Use one lowercase source name across files from the same export. Export each sheet as UTF-8 CSV and use **Download CSV Template** for the selected record type. Use `YYYY-MM-DD` dates and Manila times, and keep mobile numbers and identifiers formatted as text. Each file can contain up to 1,000 records and 2 MB.

Import Patients, Appointments, Treatment Notes, Bills, Payments, then Expenses. Set up Services and Rates and Expense Categories before importing dependent records. A CSV reference is an external identifier, even when it looks like a database ID. Select **Map Reference** and verify the clinic record against the original source. For records created by the importer, use an optional `source_id` so later files can refer to that record with the same identifier and source name. **Export ID Mappings** downloads the saved links as JSON.

Run **Validate CSV** and review the row results and mapping details. Correct blocking errors and validate again before confirming. The backend checks the whole file again and commits it in one transaction. Temporary patient passwords are displayed once in the successful result. Imported treatment notes stay private until an authorized clinician reviews and shares them through the regular workflow.

For bills, `amount` is the original charge before discount. Import collections through Payment History so the associated income is created once. Use Income for independent income. Expense receipt filenames refer to source documents. Upload the actual receipt in Expenses when it is available.

Run `node tests/record-import.mjs` for local parsing checks. The six-type batch suite is `node tests/import-batch-integration.cjs`. Use a disposable clinic frontend and PostgreSQL on separate loopback ports. Set `CLINIC_TEST_DISPOSABLE=yes`, `CLINIC_TEST_FRONTEND_URL`, `CLINIC_TEST_DATABASE_URL`, `CLINIC_TEST_PLAYWRIGHT`, `CLINIC_TEST_PG`, and `CLINIC_TEST_OWNER_PASSWORD`. Supply the same eight-digit hexadecimal `CLINIC_TEST_IMPORT_TAG` when rerunning with `--verify-restart`. The browser suite `node tests/record-import-browser.cjs` also needs `CLINIC_TEST_CHROME` and uses the batch suite's March 2023 financial fixture. For accepted columns and field semantics, see [CSV import format](docs/previous-records-import.md).

## 6. Common failure causes

| Error | What to verify |
|---|---|
| Maven not recognized | Install Maven, add its `bin` to PATH, restart VS Code. |
| Address already in use | Old service occupying 8080. Identify PID before stopping anything. |
| UnknownHostException / DNS | Confirm the exact pooler host and local DNS/network access. |
| Connection timeout | `Test-NetConnection aws-1-ap-northeast-2.pooler.supabase.com -Port 5432`. |
| Password authentication failed / 28P01 | Use the current database password, not the API key or clinic password. |
| Tenant/user not found | Verify the project is active and dashboard Session pooler username/host match. |
| No owner account exists | Only for a fresh schema, rerun with `-InitializeOwner`. |
| Duplicate key during schema migration | Review read-only conflict queries in `docs/verify-accounts.sql`. Never delete records blindly. |
| Missing column / relation | Existing schema differs. Review database backup, startup exception and schema definitions; do not reset the database. |
| 401 | Login required, invalid credentials, or session expired. |
| 403 | Incorrect portal, missing permission, or CSRF/session problem. |
| 409 | Duplicate/linked record conflict. |
| 500 / 502 / 503 | Application failure, unreachable proxy target, or unavailable DB/schema. Check both terminals. |

The application is not production-certified. Keep the private schema out of the exposed Supabase Data API, use HTTPS and secure cookies for deployment, and complete the security and clinical acceptance tests before handling real records.
