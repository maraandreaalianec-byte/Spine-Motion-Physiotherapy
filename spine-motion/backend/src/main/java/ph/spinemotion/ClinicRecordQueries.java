package ph.spinemotion;

import org.springframework.jdbc.core.JdbcTemplate;
import org.jspecify.annotations.NonNull;
import java.util.*;
import java.time.*;
import org.springframework.stereotype.Component;

/** Queries used by the shared record lists and feature controllers. */
@Component
class ClinicRecordQueries {
    private final JdbcTemplate db;
    private final TreatmentNotes treatmentNotes;
    private final ClinicSupport support;
    private final ClinicMessagesApi messages;
    private final ClinicExerciseApi exercises;

    ClinicRecordQueries(JdbcTemplate db, TreatmentNotes treatmentNotes, ClinicSupport support,
            ClinicMessagesApi messages, ClinicExerciseApi exercises) {
        this.db = db;
        this.treatmentNotes = treatmentNotes;
        this.support = support;
        this.messages = messages;
        this.exercises = exercises;
    }

    @NonNull
    String select(String t) {
        return switch (t) {
        case "reminders" -> """
            SELECT id,minutes_before,channel,template,active,created_at,updated_at
            FROM reminders WHERE channel='In-App'
            """;
        case "users" -> """
            SELECT u.id,u.username,u.name,u.role,u.patient_id,u.active,u.clinical_notes_access,u.created_at,u.must_change_password,
                   picture.updated_at AS profile_picture_updated_at
            FROM users u LEFT JOIN user_profile_pictures picture ON picture.user_id=u.id
            """;
        case "patients" -> "SELECT p.*, patient_user.id AS profile_user_id, picture.updated_at AS profile_picture_updated_at FROM patients p\n"
            + ClinicMessagesApi.PATIENT_PROFILE_JOINS;
        case "appointments" -> """
            SELECT a.id,a.patient_id,a.service_id,to_char(a.visit_date,'YYYY-MM-DD') AS visit_date,
                   CAST(a.visit_time AS text) AS visit_time,a.status,a.visit_type,a.meeting_link,
                   a.reason,a.created_at,COALESCE(a.service_name_snapshot,s.name) AS service_name,
                   COALESCE(a.service_rate,s.rate) AS service_rate
            FROM appointments a JOIN services s ON s.id=a.service_id
            """;
        case "expenses" -> """
            SELECT e.id,e.category_id,e.description,e.payee,e.amount,e.transaction_date,
                   e.payment_method,e.reference_no,e.notes,e.created_at,e.updated_at,e.recurring_id,e.recurring_due_date,
                   c.name AS category_name,COALESCE(r.file_name,e.receipt_name) AS receipt_name,e.source_receipt_name,
                   r.expense_id IS NOT NULL AS has_receipt,r.content_type AS receipt_type,
                   octet_length(r.content) AS receipt_size,r.uploaded_at AS receipt_uploaded_at
            FROM expenses e JOIN categories c ON c.id=e.category_id
            LEFT JOIN expense_receipts r ON r.expense_id=e.id
            """;
        case "recurring" -> """
            SELECT r.*,c.name AS category_name,
                   COALESCE((
                       SELECT json_agg(json_build_object(
                           'paused_on',to_char(p.paused_on,'YYYY-MM-DD'),
                           'resumed_on',to_char(p.resumed_on,'YYYY-MM-DD')
                       ) ORDER BY p.paused_on)::text
                       FROM recurring_pause_periods p WHERE p.recurring_id=r.id
                   ),'[]') AS pause_periods
            FROM recurring r JOIN categories c ON c.id=r.category_id
            """;
        case "programs" -> """
            SELECT p.*,
                   COALESCE(p.custom_exercise_name, e.name) AS exercise_name,
                   e.category AS exercise_category,
                   COALESCE(e.description, e.instructions) AS exercise_description,
                   e.purpose AS exercise_purpose
            FROM programs p
            LEFT JOIN exercises e ON e.id=p.exercise_id
            """;
        case "bills" -> """
            SELECT b.*, person.name AS patient_name, ledger.paid,
                   COALESCE(b.service_name_snapshot, visit.service_name_snapshot, service.name) AS service_name,
                   COALESCE(b.service_rate, b.amount + COALESCE(b.discount, 0)) AS service_subtotal,
                   to_char(visit.visit_date,'YYYY-MM-DD') AS visit_date,
                   CAST(visit.visit_time AS text) AS visit_time,
                   CASE WHEN b.amount >= 0 THEN GREATEST(b.amount - ledger.paid, 0) END AS balance,
                   CASE WHEN b.amount >= 0 AND b.amount <= ledger.paid THEN 'Paid'
                        WHEN ledger.paid > 0 THEN 'Partially paid' ELSE 'Unpaid' END AS payment_status,
                   CASE WHEN b.amount >= 0 AND b.amount <= ledger.paid THEN 'Paid'
                        WHEN b.due_date < (CURRENT_TIMESTAMP AT TIME ZONE 'Asia/Manila')::date THEN 'Overdue'
                        WHEN ledger.paid > 0 THEN 'Partially paid' ELSE 'Unpaid' END AS status
            FROM bills b LEFT JOIN patients person ON person.id=b.patient_id
            LEFT JOIN appointments visit ON visit.id=b.appointment_id
            LEFT JOIN services service ON service.id=COALESCE(b.service_id, visit.service_id)
            CROSS JOIN LATERAL (
                SELECT COALESCE(SUM(pay.amount),0) AS paid FROM payments pay WHERE pay.bill_id=b.id
            ) ledger
            """;
        case "payments" -> """
            SELECT pay.id,pay.bill_id,pay.amount,pay.payment_date,pay.method,pay.reference_no,pay.created_at,
                   b.patient_id,COALESCE(pay.receipt_patient_name,person.name) AS patient_name,
                   pay.receipt_service_name AS service_name
            FROM payments pay JOIN bills b ON b.id=pay.bill_id
            LEFT JOIN patients person ON person.id=b.patient_id
            """;
        default -> "SELECT * FROM \"" + t + "\"";
        };
    }

    Map<String, Object> financeDates(Map<String, Object> row) {
        var result = new LinkedHashMap<>(row);
        for (String field : List.of("payment_date", "bill_date", "due_date", "transaction_date", "first_due",
            "next_due", "end_date", "archived_on", "recurring_due_date", "paused_on", "resumed_on")) {
            if (result.get(field) instanceof java.sql.Date date) result.put(field, date.toLocalDate().toString());
        }
        return result;
    }

    String incomeQuery(Map<String, Object> actor) {
        boolean details = support.owner(actor) || (support.staffCanRead(actor, "payments") && support.staffCanRead(actor, "bills"));
        String paymentDetails = details ? """
            , pay.bill_id,b.patient_id,COALESCE(pay.receipt_patient_name,person.name) AS patient_name,
              pay.reference_no
            """ : "";
        String service = (details || support.staffCanRead(actor, "services"))
            ? ", COALESCE(pay.receipt_service_name,b.service_name_snapshot,a.service_name_snapshot,s.name) AS service_name\n" : "";
        return """
            SELECT i.id,i.description,COALESCE(pay.amount,i.amount) AS amount,
                   COALESCE(pay.payment_date,i.transaction_date) AS transaction_date,
                   CASE WHEN i.payment_id IS NULL THEN i.source ELSE 'Patient payment' END AS source,
                   i.payment_id,i.created_at,pay.method AS payment_method
            """ + paymentDetails + service + """
            FROM income i LEFT JOIN payments pay ON pay.id=i.payment_id
            LEFT JOIN bills b ON b.id=pay.bill_id
            LEFT JOIN patients person ON person.id=b.patient_id
            LEFT JOIN appointments a ON a.id=b.appointment_id
            LEFT JOIN services s ON s.id=COALESCE(b.service_id,a.service_id)
            """;
    }

    List<Map<String, Object>> list(String t, Map<String, Object> a) {
        support.access(t, a, false);
        if (t.equals("notes")) return treatmentNotes.list(null);
        if (t.equals("messages")) return messages.visibleMessages(a, support.patient(a) ? support.id(a.get("patient_id")) : null, false);
        if (t.equals("bills") || t.equals("payments")) {
            var query = select(t) + (support.patient(a) ? " WHERE b.patient_id=?" : "")
                + (t.equals("bills") ? " ORDER BY b.id DESC" : " ORDER BY pay.id DESC");
            return (support.patient(a) ? db.queryForList(query, a.get("patient_id")) : db.queryForList(query))
                .stream().map(row -> {
                    var result = financeDates(row);
                    if (support.patient(a)) result.remove("discount_source");
                    return result;
                }).toList();
        }
        if (t.equals("income")) {
            return db.queryForList(incomeQuery(a) + " ORDER BY i.id DESC").stream().map(this::financeDates).toList();
        }
        if (t.equals("expenses") || t.equals("recurring")) {
            return db.queryForList(select(t) + (t.equals("recurring") ? " ORDER BY r.id DESC" : " ORDER BY id DESC"))
                .stream().map(this::financeDates).toList();
        }
        String q = select(t);
        if (support.patient(a)) {
            Object pid = a.get("patient_id");
            return switch (t) {
            case "patients" -> db.queryForList(q + " WHERE p.id=?", pid);
            case "appointments" -> db.queryForList(q + " WHERE a.patient_id=? ORDER BY a.id DESC", pid);
            case "programs" -> exercises.programRows(db.queryForList(q + " WHERE p.patient_id=? ORDER BY p.id DESC", pid));
            case "exercises" -> db.queryForList(q + " WHERE id IN(SELECT exercise_id FROM programs WHERE patient_id=? AND exercise_id IS NOT NULL)", pid);
            case "services" -> db.queryForList("SELECT id,name,rate FROM services WHERE active AND rate BETWEEN 0 AND 999999999999.99 ORDER BY lower(name),id");
            default -> throw support.denied();
            };
        }
        if (t.equals("patients")) return db.queryForList(q + " WHERE p.archived_at IS NULL ORDER BY p.id DESC");
        if (t.equals("users")) return db.queryForList(q + " ORDER BY u.id DESC");
        if (t.equals("programs")) return exercises.programRows(db.queryForList(q + " ORDER BY p.id DESC"));
        return db.queryForList(q + (t.equals("appointments") ? " ORDER BY a.id DESC" : " ORDER BY id DESC"));
    }
}
