# Workbook requirements and integration coverage

Source: Functional Requirements C11 in `Software Requirements Deliverables 1 (3).xlsx`. The named workbook contains 7 objectives, 21 modules and 66 transactions. The [full requirements transcript](workbook-functional-requirements.txt) preserves the individual transactions. This matrix identifies the authoritative connection for each module and its current coverage. PostgreSQL write tests use fictional records in disposable databases.

| Workbook module | Source action and UI | API under `/api` | Database and connected features | Coverage and known gaps |
| --- | --- | --- | --- | --- |
| 1.1 Patient Records Management | Register, look up, edit or archive in `Records`; review history in `Profile` | /records/patients, /records/notes | patients, users, notes, appointments, bills and payments use patient IDs | Implemented. Imported patients, consent and linked historical notes exercised in the import suite. |
| 1.2 Home Exercise Program | Assign, edit and end in `Records` and exercise selectors | /records/programs, /records/exercises, /records/programs/names | programs reference patients and exercise records. Patient reads use the session patient ID. | Implemented. The current assignment data model has one exercise per assignment. |
| 1.3 Secure Messaging | Send, edit, delete and review conversations in `Messages` | /messages/workspace, /messages/sync, /records/messages | messages, patients, users and user_profile_pictures use stored participants | Implemented. Participant ownership is enforced by Java. |
| 1.4 Centralized Records Access | Search in module tables, patient pickers and dashboards | /records/{type}, /me | Existing PostgreSQL records feed authorized pages and selectors | Implemented. Comprehensive real-tablet and remote production acceptance remains outstanding. |
| 2.1 Record Maintenance | Role-gated forms, delete and archive dialogs in `Records` and dedicated modules | /records/{type} | Data and protected references use database IDs and existing constraints | Implemented with clinical and financial retention restrictions. Staff patient and appointment deletion follows the separately approved module policy. |
| 2.2 Previous Records Entry | Preview and confirm an owner CSV in `Admin.Imports` | /imports/{type}, /records/{type} | Nine existing target tables share live selectors, balances and date filters. Each accepted row and its audit entry commit together. | Implemented and tested. Native XLSX and automatic legacy-ID mapping are outside current scope. |
| 3.1 Appointment Scheduling | Book, reschedule, update status and browse Day or Week in `Records` and `Calendar` | /records/appointments, /appointments/sync | appointments reference patients and services. Calendar reads the same records. | Implemented. Historical import, clinic-hour validation and reminder eligibility cover the changed path. |
| 3.2 Online Booking and Consultation | Request in Patient Dashboard, approve or decline in Clinic Dashboard, set link | /records/appointments, /appointments/{id}, /appointments/{id}/cancel | Appointments and links belong to the authenticated patient. | Implemented. Appointment tests cover permission, status, date and time behavior. |
| 3.3 Appointment Reminders | Create a clinic-wide or appointment-specific rule in `Reminders`. View in the patient bell. | /reminders/workspace, /reminders/deliveries, /reminders/notifications | reminders and appointment_reminder_deliveries use target appointment and patient relationships | Partially meets the workbook. In-app delivery replaced external SMS/email by approved product choice. External channel selection and resend require a workbook revision. |
| 4.1 Services and Billing | Manage rates in `Records` and bill a completed visit in `CreateBill` | /records/services, /records/bills, /records/bills/appointments | Service snapshots preserve historical rates. One bill per completed appointment. | Implemented and tested. A supplied CSV total is preserved after the historical discount. |
| 4.2 Payment Recording | Full or partial `RecordPayment`, `PaymentReceipt` and payment history | /records/payments, /records/bills/{id}/payments, /records/payments/{id}/receipt | payments belong to bills. A successful payment and linked income commit together. | Implemented and tested. Receipt is an internal acknowledgement. |
| 4.3 Income Monitoring | Review payment income and record independent income in `Records` and `Reports` | /records/income, /records/income/{id} | income.payment_id is unique. Reports group historical entries by transaction date and service. | Implemented and tested. Ambiguous legacy income matches are flagged for review. |
| 4.4 Expense Management | Record and edit expenses and manage categories in `Expenses` and `ExpenseCategories` | /records/expenses, /records/categories, /records/expenses/{id}/receipt | expenses reference categories. Private expense_receipts belong to expenses. | Implemented. CSV receipt filename references require a separate attachment upload. |
| 5.1 Financial Dashboard | Load period totals and outstanding balances in `Dashboard` | /records/income, /records/expenses, /records/bills | Dashboard aggregates current authorized ledger rows | Implemented. Historical imported transactions appear in their original reporting period. |
| 5.2 Financial Reports | Apply period filters and export in `Reports` | /records/income, /records/expenses, /records/bills, /records/categories | Reports calculate from current records with transaction-date filters and exact cents. | Implemented. Print/Save PDF uses the browser. The outstanding-bill report shows current balances on bills selected by bill date. |
| 6.1 Data Validation | Review fields and import warnings in `Admin.Imports` and existing forms | /imports/{type}, /records/{type} | Prepared writes, identity checks and transaction-level replay protection | Implemented and tested for the nine CSV targets. Ambiguous source files require verified IDs before importing. |
| 6.2 Pending Records and Reminders | Read pending reminders on the dashboards. Record recurring expenses in `RecurringExpenses`. | /records/appointments, /records/bills, /records/recurring, /records/expenses | Pending items are derived from current records. Recurring receipts link to a specific schedule occurrence. | Partial. The retired Alerts administration workflow and standalone Mark resolved action remain outside the approved UI. |
| 6.3 Record Change History | Read audit history in `Admin.Audit` | /audit | audit_log holds record/action and old/new metadata, including record-level imports | Implemented and tested for imports. |
| 7.1 User Authentication | Authenticate, activate or change password in `Auth` and `AccountProfile` | /login, /register, /activation, /me, /password | users and patients link by IDs. Java sessions, BCrypt, lockout and CSRF are enabled. | Implemented. Hosted timeout and production authentication acceptance remain outstanding. |
| 7.2 User and Access Management | Manage accounts in `Records` and Staff access in `Admin.StaffPermissions` | /records/users, /permissions/staff | users, staff_permissions and audit_log serve the shared Clinic Dashboard | Implemented. Owner-only import includes explicit server-side authorization. |
| 7.3 Data Privacy | Record consent, isolate patient reads and review audits | /records/patients, /me, /audit | patient links scope access to records. Clinical summaries require explicit publication. | Patient isolation is implemented. Compliance certification and production security review are separate. |

## Import order and synchronization

| CSV type | Target table and parent | Reads after commit |
| --- | --- | --- |
| Patient records | patients | Patient table, profile, appointment and clinical selectors. Existing authorized account provisioning can link an imported patient. |
| Services and Rates | services | Services, appointment choices and quote inputs for new visits |
| Expense categories | categories | Expense forms, report category filters and recurring schedules |
| Appointments | appointments with patient and service IDs | Calendar, appointment history, treatment and billing choices. Past completed visits produce no reminders. |
| Treatment notes | notes with patient ID and optional completed appointment ID | Clinical notes and patient treatment history. Historical imports start private. |
| Bills | bills with completed appointment and matching patient | Billing, authorized patient portal, balances and reports |
| Payments | payments with bill ID plus linked income | Payment history, receipt, recognized income and bill balance |
| Income | income | Independent income ledger, dashboard and reports |
| Expenses | expenses with active category ID | Expense ledger, dashboard and financial reports |

Each routed page loads authorized records from the API. Opening a connected page after import retrieves the committed rows without a new login. The import endpoint rejects unmatched references and concurrent replay. It records the fingerprint and actor ID without retaining the raw CSV. A conflicting row rolls back independently of earlier accepted rows.

## Evidence and remaining scope

- Review [startup and import guidance](../README.md) and run [aggregate integrity checks](../backend/tools/system-integrity.sql) through a read-only session.
- The live inventory can prove relationships and readiness. The application write flows and rollback verification use isolated fictional data.
- Manual review is needed for ambiguous legacy records, unsupported historical ID mappings, product-scope differences in the workbook and production security acceptance.
