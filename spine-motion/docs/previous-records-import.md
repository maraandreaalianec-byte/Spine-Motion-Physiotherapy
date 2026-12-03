# Previous Records Import

Supply each required column once. Values in optional columns may be blank unless a conditional rule applies. CSV columns may appear in any order. Use full English month dates such as `December 4, 2026`; quote date cells because the date contains a comma. Existing ISO dates such as `2026-12-04` remain accepted. Appointment times accept 12-hour values such as `7:30AM` and legacy 24-hour values such as `07:30`. Times are interpreted as Philippine Standard Time.
Headers are matched without regard to capitalization or surrounding whitespace; spaces and punctuation are normalized, and field labels and supported aliases are accepted. Duplicate, missing, blank, or unsupported headers are reported specifically. The importer inspects headers across supported record types and suggests a switch only when one other type uniquely matches; the attached file is retained and reprocessed when the type changes.

| Record type | Required columns | Optional columns |
| --- | --- | --- |
| Patient Records | `name,birth_date,mobile,condition_name,consent,consent_date` | `sex,email,address,source_id` |
| Appointment Calendar | `visit_date,visit_time,status,visit_type` and one ID or name per patient and service | `patient_id,patient_name,service_id,service_name,meeting_link,reason,source_id` |
| Treatment Session Notes | `patient_id,appointment_id,session_date,diagnosis,subjective,objective,assessment,plan` | `program_id,source_id` |
| Billing and Payments | `patient_id,appointment_id,bill_date,amount,due_date` | `discount,discount_type,discount_source,source_id` |
| Payment History | `bill_id,amount,payment_date,method` | `reference_no,patient_id,source_id` |
| Expenses | `category_id,payee,amount,transaction_date` | `description,receipt_name,payment_method,reference_no,notes,source_id` |
| Services and Rates | `name,rate` | `description,source_id` |
| Expense Categories | `name` | `status,source_id` |
| Independent Income | `description,amount,transaction_date,source` | `source_id` |

The downloadable templates use these headers in the same record order as the table.

### Templates for all supported record types

1. [Patient Records](import-templates/patients-template.csv)
2. [Appointment Calendar](import-templates/appointments-template.csv)
3. [Treatment Session Notes](import-templates/notes-template.csv)
4. [Billing and Payments](import-templates/bills-template.csv)
5. [Payment History](import-templates/payments-template.csv)
6. [Expenses](import-templates/expenses-template.csv)
7. [Services and Rates](import-templates/services-template.csv)
8. [Expense Categories](import-templates/categories-template.csv)
9. [Independent Income](import-templates/income-template.csv)

```csv
name,birth_date,sex,mobile,email,address,condition_name,consent,consent_date,source_id
Example Patient,"December 4, 2000",Female,09170000000,,,Example condition,TRUE,"December 4, 2026",EXAMPLE-PATIENT-001
patient_id,service_id,visit_date,visit_time,status,visit_type,meeting_link,reason,patient_name,service_name,source_id
EXAMPLE-PATIENT-001,EXAMPLE-SERVICE-001,"December 4, 2026",7:30AM,Completed,In clinic,,,,,EXAMPLE-APPOINTMENT-001
patient_id,appointment_id,session_date,diagnosis,subjective,objective,assessment,plan,program_id,source_id
EXAMPLE-PATIENT-001,EXAMPLE-APPOINTMENT-001,"December 4, 2026",Example diagnosis,Example subjective note,Example objective note,Example assessment,Example treatment plan,,EXAMPLE-NOTE-001
patient_id,appointment_id,bill_date,amount,discount,discount_type,discount_source,due_date,source_id
EXAMPLE-PATIENT-001,EXAMPLE-APPOINTMENT-001,"December 4, 2026",1500.00,,,,"December 4, 2026",EXAMPLE-BILL-001
bill_id,amount,payment_date,method,reference_no,patient_id,source_id
EXAMPLE-BILL-001,1000.00,"December 4, 2026",Cash,,EXAMPLE-PATIENT-001,EXAMPLE-PAYMENT-001
category_id,description,payee,amount,transaction_date,receipt_name,payment_method,reference_no,notes,source_id
EXAMPLE-CATEGORY-001,Example expense,Example supplier,250.00,"December 4, 2026",,,,,EXAMPLE-EXPENSE-001
name,rate,description,source_id
Example service,800.00,Replace with a clinic service,EXAMPLE-SERVICE-001
name,status,source_id
Example category,Active,EXAMPLE-CATEGORY-001
description,amount,transaction_date,source,source_id
Example income,500.00,"December 4, 2026",Example,EXAMPLE-INCOME-001
```

Downloaded templates include one illustrative row. Replace or remove that row before importing. Example reference IDs must be mapped through related records under the same import source; they are not clinic database records.

- Patient consent is required. The consent date must fall between the birth date and today. Every newly imported patient gets a unique temporary password and changes it at first sign-in.
- Appointment statuses are Pending, Scheduled, Completed, Cancelled, No-show, and Declined. Cancelled and No-show require the original reason. Online Scheduled appointments require a valid meeting link. Existing services supply appointment rate snapshots.
- Notes must match the patient and appointment date. Optional exercise programs must also belong to that patient. The importer saves private drafts. Clinical finalization, amendments, and patient sharing follow the regular treatment-note workflow.
- Bill `amount` is the original charge **before discount**. A positive discount without a source classification retains the amount and raises a warning. If the classification is Others, include `discount_source`. A bill requires a Completed appointment and creates no payment.
- Payment methods follow the existing catalog. Cash needs no reference. GCash, PayPal, and Bank transfer require valid references. Include optional `patient_id` when the source has it to verify it independently against the selected bill. Each payment generates its linked income and receipt data exactly once.
- Expense `receipt_name` records a source filename. Attachments are managed in Expenses. Import patient payments through Payment History so the backend creates linked income once.

Use the same source namespace when importing related files. For example, import a patient with `source_id=PAT-004`, then use `PAT-004` in an appointment's `patient_id` column. Scope identifiers to their record type. A saved identifier cannot be reassigned in a later batch. If a published mapping is wrong, correct the source identifier before continuing.

### Reference mapping and import order

The importer creates a unique source identifier automatically, so a new source name is not required. Keep the same source active while importing related CSV files in the same import-page session; its verified patient, service, appointment, bill, and category mappings are reused. To continue a previous series after leaving the page, choose its source under **Advanced import options**. Source mappings are never mixed across selected sources. Keep identifier columns as text when working in a spreadsheet to preserve leading zeroes.

1. Add patient external identifiers such as `10001` in the Patients `source_id` column. The importer saves the generated patient ID under that key.
2. Import services with their external `source_id` values before Appointments. Refer to the patient and service keys in `patient_id` and `service_id`, and include the appointment's own `source_id` such as `20001`.
3. In Notes and Bills, refer to the patient and appointment keys. For an optional `program_id`, the matching assignment must already be available. In Bills, include the bill's own `source_id` such as `30001`.
4. In Payment History, refer to the bill key in `bill_id` and include `patient_id` if known. Import or configure expense categories before referring to them in Expenses.
5. Validation automatically reuses verified mappings for the selected source and exact, unique names where supported. Review row details and warnings before confirming the batch.

Existing mappings resolve automatically for the same source and record type. External IDs from the historical system, including numeric values, are never assumed to be clinic IDs. For automatic appointment resolution, first import patients and services using `source_id` values matching those referenced by the appointment CSV, or include `patient_name` and `service_name` when exact unique names are available. Use **Current clinic database IDs** only when both appointment `patient_id` and `service_id` values were taken from this clinic database; that option is under **Advanced import options**. Other import types continue to use external references. Parent records need a `source_id` when subsequent files refer to their external keys.

Appointment CSVs can also use this name-only header. Names match registered records exactly after case and spacing are normalized. Enter an ID alongside a name to disambiguate duplicate names. When both fields are present, the resulting record must match both. Archived patients are unavailable. Historical inactive services remain eligible under the existing appointment rules.

```csv
patient_name,service_name,visit_date,visit_time,status,visit_type,meeting_link,reason,source_id
```

Unresolved or ambiguous references block the batch. Correct the external IDs or names in the CSV, or import the required related records first, then attach the corrected file again. The importer does not guess identities from numeric IDs or create placeholder patients or services. All rows must pass before any row is imported.

The import workflow uses saved mappings and exact unique names to resolve references. The examples demonstrate date/time formats and reference column placement; they are not intended as real clinic records.

The browser workflow uses the multipart validate and commit endpoints. The existing single-record JSON API remains available for callers that already supply verified clinic IDs. Its historical billing `amount` is the net bill amount.
