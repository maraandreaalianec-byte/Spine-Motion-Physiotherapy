# Previous Records Import

Supply each required column once. Values in optional columns may be blank unless a conditional rule applies. CSV columns may appear in any order.

| Record type | Required columns | Optional columns |
| --- | --- | --- |
| Patient Records | `name,birth_date,mobile,condition_name,consent,consent_date` | `sex,email,address,source_id` |
| Appointment Calendar | `patient_id,service_id,visit_date,visit_time,status,visit_type` | `meeting_link,reason,source_id` |
| Treatment Session Notes | `patient_id,appointment_id,session_date,diagnosis,subjective,objective,assessment,plan` | `program_id,source_id` |
| Billing and Payments | `patient_id,appointment_id,bill_date,amount,due_date` | `discount,discount_type,discount_source,source_id` |
| Payment History | `bill_id,amount,payment_date,method` | `reference_no,patient_id,source_id` |
| Expenses | `category_id,payee,amount,transaction_date` | `description,receipt_name,payment_method,reference_no,notes,source_id` |
| Services and Rates | `name,rate` | `description,source_id` |
| Expense Categories | `name` | `status,source_id` |
| Independent Income | `description,amount,transaction_date,source` | `source_id` |

The downloadable templates use these headers in the same record order as the table.

```csv
name,birth_date,sex,mobile,email,address,condition_name,consent,consent_date,source_id
patient_id,service_id,visit_date,visit_time,status,visit_type,meeting_link,reason,source_id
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

The browser workflow uses the multipart validate and commit endpoints. The existing single-record JSON API remains available for callers that already supply verified clinic IDs. Its historical billing `amount` is the net bill amount.
