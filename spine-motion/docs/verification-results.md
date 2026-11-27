# Verification results — 27 November 2026

## Environment

| Tool | Observed |
|---|---|
| Java | 26.0.0; `JAVA_HOME` is set |
| Maven | 3.9.16; `MAVEN_HOME` is set and Maven `bin` is on `PATH` |
| Node.js | 26.13.1 |
| npm | 11.20.0 |

The Java source compiles for release 17. The installed Java 26 runtime is newer than the JDK 17/21 versions recommended in the README.

## Passed

| Check | Result |
|---|---|
| `mvn clean verify` after the security-config change | PASS; the original 3 health tests passed. The initial test failure was Mockito/Byte Buddy incompatibility with Java 26; the readiness tests now use a local `JdbcTemplate` test double. |
| Latest `mvn verify` | PASS; 13 tests, 0 failures/errors. The suite includes database-free authentication tests and seven `ClinicAppointmentTest` cases for service ID mapping/change, unsupported/duplicate service rejection, missing patient rejection, duplicate service-write rejection, Staff permission enforcement, and service visibility to view-only Staff. No live database records are touched. |
| Spring Boot, port 8080 | PASS; direct `/api/health` returned HTTP 200. |
| Updated appointment API in the running process | NOT VERIFIED; backend source and tests pass, but the existing Spring Boot process was not restarted. Restart it before expecting the new API behavior on port 8080. |
| Supabase PostgreSQL/schema | PASS; health reported `backend=true`, `database=true`, `schema=true`, `ready=true`. Schema initialization was previously approved. No fictional test accounts/records were created and no existing account password or clinic record was reset/deleted. |
| Vite, port 5173 | PASS; restarted after confirming and stopping only the project-owned old Vite/esbuild PIDs. Page returned HTTP 200. |
| Vite-to-backend proxy | PASS; `http://[::1]:5173/api/health` returned HTTP 200 with database/schema ready. Vite is listening on IPv6 loopback (`::1`). |
| CSRF and unauthenticated session check | `/api/csrf` returned HTTP 200 with a token; `/api/me` returned expected HTTP 401 without a session. |
| `node tests/api-client.mjs` | PASS; mocked health, network, CSRF, login/registration `/me` confirmation, and session-expiry checks. |
| `node tests/permissions-ui.mjs` | PASS; 14 assertions. |
| `node tests/appointment-services.mjs` | PASS; verifies the two choices, required selection metadata, service ID request mapping, missing/duplicate service handling, and appointment request binding. |
| `node tests/patient-search.mjs` | PASS; in-memory cases verify per-keystroke substring/case-insensitive filtering, first/middle/last/full-name matching, clearing, no matches, required selection, and patient ID submission binding. |
| Python integration test syntax | PASS; both write-capable scripts parsed, but were not executed. |
| Frontend install/build | `npm ci` installed 22 packages; `npm run build` passed in the project folder. |

## Source review (not live workflow verification)

- Patient registration encodes passwords with BCrypt and uses `TransactionTemplate` for patient, linked user, and audit inserts. A duplicate precheck is backed by the database username uniqueness constraint/index.
- Appointment creation reuses the existing `service_id` foreign key. The frontend shows the two requested choices without selecting one by default and maps the chosen name to an existing Services and Rates record. The backend validates the linked service and permissions; appointment reads return the service name for appointment and billing displays. Service name duplicate checks are application-level; no database uniqueness migration was applied.
- Owner/Staff appointment creation uses patient names from the existing authorized `/records/patients` response, filters them client-side as the query changes, and submits the selected patient ID. The backend validates patient existence. Patient Portal request forms continue to omit patient selection; the backend derives that ID from the session.
- Login queries PostgreSQL, checks account status/lockout, and uses BCrypt `matches`. Session creation rotates the session and saves the Spring Security context; `/api/me` resolves the session user from PostgreSQL. Logout invalidates the session; password change checks the current hash before updating.
- Owner credentials authorize staff registration. Owner-only staff-permission endpoints persist and reload the Staff policy. Owner and Staff share the Clinic Dashboard; Patient has the separate dashboard. Patient record reads are scoped by `patient_id`; patient appointment/message creation takes `patient_id` from the session, not the request.
- Excluded `UserDetailsServiceAutoConfiguration` in `Clinic`, preventing Spring Boot's unused generated in-memory user from being configured. Form login and HTTP Basic remain disabled; custom PostgreSQL-backed login remains in `ClinicApi`. The backend started successfully after the exclusion. The interactive startup log was not captured separately, so absence of the message was verified by configuration rather than log inspection.

## Failed findings / unresolved

- `npm audit` exits non-zero with **two moderate** advisories: React Router open redirect via backslash navigation (GHSA-wrjc-x8rr-h8h6) and SSR hydration error deserialization constructor injection (GHSA-337j-9hxr-rhxg). The current app is client-side `BrowserRouter`, not SSR hydration, and inspected navigation targets are internal; the findings still remain in the dependency audit.
- `npm audit fix --dry-run` offers `react-router-dom@7.18.7` only via `npm audit fix --force`, a semver-major upgrade. No compatible v6 fix was offered. No dependency upgrade was applied because it requires a Router v7 compatibility/migration test.
- An initial 120-second health poll after backend restart timed out; a subsequent direct and proxied readiness check passed. The current backend is operational.

## Not tested

- Live patient registration and its atomic patient/user/audit inserts, duplicate handling against Supabase, password change, browser refresh persistence, or account/record persistence after backend restart. The mocked login/session and duplicate tests do not write to or replace Supabase-backed integration tests.
- Live owner-authorized staff creation, permission changes/restoration, and cross-patient access attempts.
- Authenticated OWNER/STAFF and PATIENT dashboard navigation.
- Live appointment submission, edit, service/rate lookup, billing display, and persistence after refresh/backend restart. The appointment tests use a JDBC test double; the browser remained unauthenticated, and no test appointment was written.
- Live autocomplete results using existing Supabase patient names and browser patient selection were not exercised; the search tests use only in-memory fixtures and the browser had no authenticated session.

The user declined fictional tests without a disposable database. Do not run `tests/auth-smoke.py` or `tests/permissions-smoke.py` against the supplied clinic database: they create test accounts/records or modify permissions. Manual functional tests should use a separate disposable database.
