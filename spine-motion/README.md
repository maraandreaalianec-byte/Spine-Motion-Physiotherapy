# Spine & Motion Physiotherapy Clinic Management and Financial Monitoring System

React / Vite + Java 17 / Spring Boot 4.2.0 + Spring Security / JDBC + Supabase PostgreSQL. Owner and Staff share the Clinic Dashboard; Patient uses the Patient Dashboard. All accounts use the custom Java authentication system, not Supabase Auth.

## Important: verification status

`mvn verify` passed 55 backend tests. All frontend Node regression scripts and the Vite production build passed. Authentication, Staff permissions, concurrent bookings, billing, receipts, and dashboard navigation were exercised using fictional records in disposable PostgreSQL. The hosted Supabase project was outside this verification run. See `docs/requirements-coverage.md` for the earlier workbook coverage review.

## 1. Prepare Windows / VS Code

1. Extract this ZIP to a new folder. Open the `spine-motion` folder in VS Code. Do not overwrite your previous working copy before backing it up.
2. Install JDK 17 or 21, Apache Maven 3.9+, and Node.js 22. Check in a new PowerShell terminal:
   ```powershell
   java -version
   mvn -version
   node -v
   npm -v
   ```
   The project compiles for Java 17. Spring Boot also supports the Java 21 and Java 26 runtimes. If Maven is not recognized, add Maven's `bin` folder to PATH and reopen VS Code. Do not use MySQL.
3. In Supabase Dashboard, ensure the project is active and the Session pooler settings match the provided host/port/user. Back up your database before migrations. Never place the database password in frontend files, a public repository, chat, or a command-line argument. Rotate any previously shared password.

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

Expected when ready: `backend`, `database`, `schema`, and `ready` are all `True`. The endpoint runs `SELECT 1` and checks the required schema and 24 tables with SELECT privileges. It returns HTTP 503 when those checks fail.

To run the standalone, read-only `DatabaseCheck.java` utility, use a PowerShell session that already has the `DB_HOST`, `DB_PORT`, `DB_NAME`, `DB_USER`, and `DB_PASSWORD` environment variables set. From `backend`:

```powershell
mvn test-compile dependency:build-classpath "-Dmdep.outputFile=target/database-check-classpath.txt"
$databaseCheckClasspath = (Get-Content target/database-check-classpath.txt -Raw).Trim()
java -cp "target/test-classes;$databaseCheckClasspath" DatabaseCheck
```

For automatic email reminders, set `SPRING_MAIL_HOST`, `SPRING_MAIL_PORT` and `CLINIC_REMINDER_FROM` in the Java process environment. For an authenticated SMTP relay, also set `SPRING_MAIL_USERNAME`, `SPRING_MAIL_PASSWORD` and `SPRING_MAIL_PROPERTIES_MAIL_SMTP_AUTH=true`. The relay must support STARTTLS. Create an Email setting with a positive lead time on the Reminder settings page. Templates can use `{date}` and `{time}` for Manila clinic time. The same page shows delivery status and lets the owner retry failures while the appointment is still upcoming.

If the server is not reachable, review Terminal 1 for the first underlying `Caused by:`. If port 8080 is occupied, identify the process with `Get-NetTCPConnection -LocalPort 8080 -State Listen`; stop only an old backend you recognize. A failure before the health endpoint is available is a startup problem, not proof of a Supabase failure.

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
