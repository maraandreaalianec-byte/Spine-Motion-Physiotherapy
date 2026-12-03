# Previous Records Import

Supply each required column once. Values in optional columns may be blank unless a conditional rule applies. CSV columns may appear in any order.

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

### Six ready-to-fill templates

1. [Patient Records](import-templates/patients-template.csv)
2. [Appointment Calendar](import-templates/appointments-template.csv)
3. [Treatment Session Notes](import-templates/notes-template.csv)
4. [Billing and Payments](import-templates/bills-template.csv)
5. [Payment History](import-templates/payments-template.csv)
6. [Expenses](import-templates/expenses-template.csv)

```csv
name,birth_date,sex,mobile,email,address,condition_name,consent,consent_date,source_id
patient_id,service_id,visit_date,visit_time,status,visit_type,meeting_link,reason,patient_name,service_name,source_id
patient_id,appointment_id,session_date,diagnosis,subjective,objective,assessment,plan,program_id,source_id
patient_id,appointment_id,bill_date,amount,discount,discount_type,discount_source,due_date,source_id
bill_id,amount,payment_date,method,reference_no,patient_id,source_id
category_id,description,payee,amount,transaction_date,receipt_name,payment_method,reference_no,notes,source_id
name,rate,description,source_id
name,status,source_id
description,amount,transaction_date,source,source_id
```

- Patient consent is required. The consent date must fall between the birth date and today. Every newly imported patient gets a unique temporary password and changes it at first sign-in.
- Appointment statuses are Pending, Scheduled, Completed, Cancelled, No-show, and Declined. Cancelled and No-show require the original reason. Online Scheduled appointments require a valid meeting link. Existing services supply appointment rate snapshots.
- Notes must match the patient and appointment date. Optional exercise programs must also belong to that patient. The importer saves private drafts. Clinical finalization, amendments, and patient sharing follow the regular treatment-note workflow.
- Bill `amount` is the original charge **before discount**. A positive discount without a source classification retains the amount and raises a warning. If the classification is Others, include `discount_source`. A bill requires a Completed appointment and creates no payment.
- Payment methods follow the existing catalog. Cash needs no reference. GCash, PayPal, and Bank transfer require valid references. Include optional `patient_id` when the source has it to verify it independently against the selected bill. Each payment generates its linked income and receipt data exactly once.
- Expense `receipt_name` records a source filename. Attachments are managed in Expenses. Import patient payments through Payment History so the backend creates linked income once.

Use the same source namespace when importing related files. For example, import a patient with `source_id=PAT-004`, then use `PAT-004` in an appointment's `patient_id` column. Scope identifiers to their record type. Review names, dates, service labels, and bill details before creating manual mappings. A saved identifier cannot be reassigned in a later batch. If a published mapping is wrong, correct the source identifier before continuing.

### Reference mapping and import order

Choose one source name, such as `clinic-history-2024`, and keep it for all six files. Keep identifier columns as text when working in a spreadsheet to preserve leading zeroes.

1. Add patient external identifiers such as `10001` in the Patients `source_id` column. The importer saves the generated patient ID under that key.
2. In Appointments, refer to `10001` in `patient_id`, map an existing service for each external `service_id` such as `201`, and include the appointment's `source_id` such as `20001`.
3. In Notes and Bills, refer to `10001` and `20001`. For an optional `program_id`, map the external key to an existing assignment for that patient. In Bills, include the bill's own `source_id` such as `30001`.
4. In Payment History, refer to `30001` in `bill_id`. Include `patient_id` if known. In Expenses, map each external `category_id` such as `401` to the category listed in the source.
5. Validate each file, review every proposed mapping and any warnings, then confirm that file. Use **Export ID Mappings** to download the saved associations and actual clinic IDs.

Existing mappings resolve automatically for the same source and record type. Use **External IDs from this source** for values from the historical system, including numeric values. Use **Current clinic database IDs** only when the appointment IDs were taken from the clinic. The selection applies to both appointment ID columns. Other import types continue to use external references. Parent records need a `source_id` when subsequent files refer to their external keys.

Appointment CSVs can also use this name-only header. Names match registered records exactly after case and spacing are normalized. Enter an ID alongside a name to disambiguate duplicate names. When both fields are present, the resulting record must match both. Archived patients are unavailable. Historical inactive services remain eligible under the existing appointment rules.

```csv
patient_name,service_name,visit_date,visit_time,status,visit_type,meeting_link,reason,source_id
```

Use **Requires mapping** after validation to locate missing or ambiguous references. Choose a record in the searchable list and review the revalidated row. Use **Apply this choice to all rows with the same original reference** only when the rows refer to the same person or service. A shared external ID mapping is saved with a successful batch. Individual row choices and name choices do not become persistent source mappings. All rows must pass before any row is imported.

Owners can download current patient, service, appointment, bill, and expense-category reference lists from the import page. The files contain a clinic ID and a short identifying label. Keep them private. The checked-in templates contain headers only.

The browser workflow uses the multipart validate and commit endpoints. The existing single-record JSON API remains available for callers that already supply verified clinic IDs. Its historical billing `amount` is the net bill amount.
