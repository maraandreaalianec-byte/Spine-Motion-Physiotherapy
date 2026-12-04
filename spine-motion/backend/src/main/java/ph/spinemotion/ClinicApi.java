package ph.spinemotion;

import jakarta.servlet.http.*;
import org.springframework.dao.DuplicateKeyException;
import org.springframework.http.*;
import org.springframework.jdbc.core.*;
import org.springframework.transaction.annotation.Transactional;
import org.springframework.web.bind.annotation.*;
import org.springframework.web.multipart.MultipartFile;
import org.springframework.web.server.ResponseStatusException;
import java.util.*;
import java.time.*;

/** Shared record routes and dispatch to feature-specific operations. */
@RestController
@RequestMapping("/api")
public class ClinicApi {
    private final JdbcTemplate db;
    private final TreatmentNotes treatmentNotes;
    private final ClinicSupport support;
    private final ClinicRecordQueries queries;
    private final ClinicFinanceApi finance;
    private final ClinicAccountsApi accounts;
    private final ClinicExerciseApi exercises;
    private final ClinicAppointmentsApi appointments;
    private final ClinicReminderSettings reminders;
    private final ClinicPatientsApi patients;

    ClinicApi(JdbcTemplate db, TreatmentNotes treatmentNotes, ClinicSupport support,
            ClinicRecordQueries queries, ClinicFinanceApi finance, ClinicAccountsApi accounts,
            ClinicExerciseApi exercises, ClinicAppointmentsApi appointments, ClinicReminderSettings reminders,
            ClinicPatientsApi patients) {
        this.db = db;
        this.treatmentNotes = treatmentNotes;
        this.support = support;
        this.queries = queries;
        this.finance = finance;
        this.accounts = accounts;
        this.exercises = exercises;
        this.appointments = appointments;
        this.reminders = reminders;
        this.patients = patients;
    }

    @GetMapping("/records/{t}")
    public List<Map<String, Object>> records(@PathVariable
    String t, HttpServletRequest r) {
        var a = support.actor(r);
        var result = queries.list(t, a);
        support.log(a, "READ", t, null, null, null);
        return result;
    }

    @PutMapping(path = "/records/expenses/{expenseId}", consumes = MediaType.MULTIPART_FORM_DATA_VALUE)
    @Transactional(rollbackFor = java.io.IOException.class)
    public Map<String, Boolean> editExpenseWithReceipt(@PathVariable long expenseId,
            @RequestPart("record") Map<String, Object> record,
            @RequestPart("receipt") MultipartFile receipt, HttpServletRequest request) throws java.io.IOException {
        var a = support.actor(request);
        support.access("expenses", a, true);
        var upload = finance.readExpenseUpload(receipt);
        if (support.truth(record.get("remove_receipt"))) throw support.bad("Choose replacement or removal for this receipt.");
        var values = new LinkedHashMap<>(record);
        values.put("receipt_name", upload.name());
        var result = edit("expenses", expenseId, values, request);
        finance.saveExpenseReceipt(a, expenseId, upload);
        return result;
    }

    @PostMapping("/records/{t}")
    @Transactional
    public Map<String, Object> create(@PathVariable
    String t, @RequestBody
    Map<String, Object> b, HttpServletRequest r) {
        if (t.equals("users")) return accounts.createAccount(b, accounts.accountAdministrator(r));
        var a = support.actor(r);
        support.access(t, a, true);
        return createRecord(t, b, a, false);
    }

    Map<String, Object> createRecord(String t, Map<String, Object> b, Map<String, Object> a, boolean historical) {
        if (t.equals("payments")) return finance.recordPayment(a, b, historical);
        if (t.equals("bills")) return finance.recordBill(a, b, historical);
        if (t.equals("expenses")) return finance.recordExpense(a, b, null);
        if (t.equals("notes")) {
            if (b.get("program_id") != null) support.access("programs", a, false);
            long noteId = treatmentNotes.save(null, b, a, historical);
            if (!historical) support.log(a, "Finalized".equals(b.get("status")) ? "FINALIZE" : "CREATE", t, noteId, null, null);
            return Map.of("id", noteId);
        }
        b = new LinkedHashMap<>(b);
        if (t.equals("reminders")) {
            if (b.containsKey("channel")) ReminderTemplates.channel(b.get("channel"));
            b.put("channel", ReminderTemplates.CHANNEL);
        }
        if (support.patient(a)) {
            b.put("patient_id", a.get("patient_id"));
            if (t.equals("appointments")) {
                b.put("status", "Pending");
                b.remove("meeting_link");
            }
        }
        boolean customProgram = t.equals("programs") && b.containsKey("custom_program_name");
        if (customProgram) b.put("name", exercises.optionName(b.get("custom_program_name"), "Program name"));
        var v = support.clean(t, b, true);
        boolean exerciseReused = false;
        if (t.equals("programs")) {
            exercises.resolveProgramName(v, customProgram);
            exerciseReused = exercises.resolveAssignmentExercise(v, b, a, null);
            exercises.storePrescribedRepetitions(v);
        }
        if (t.equals("exercises")) exercises.validateExerciseLibraryRecord(v, null);
        if (t.equals("services")) appointments.ensureUniqueServiceName(v, null);
        if (t.equals("categories")) {
            finance.ensureUniqueExpenseCategory(v, null, -1);
            String status = b.containsKey("status")
                ? finance.requireExpenseCategoryStatus(v.get("status"))
                : b.containsKey("active") && b.get("active") instanceof Boolean active
                    ? ExpenseCategoryStatus.fromActive(active) : ExpenseCategoryStatus.ACTIVE;
            if (b.containsKey("active") && !(b.get("active") instanceof Boolean)) {
                throw support.bad("Choose a valid expense category status.");
            }
            if (b.containsKey("status") && b.containsKey("active")
                && ((Boolean) b.get("active")) != ExpenseCategoryStatus.isAvailable(status)) {
                throw support.bad("Expense category status and availability must match.");
            }
            v.put("status", status);
            v.put("active", ExpenseCategoryStatus.isAvailable(status));
        }
        if (t.equals("recurring")) {
            finance.requireActiveExpenseCategory(v.get("category_id"));
            LocalDate firstDue = Objects.requireNonNull(support.localDate(v.get("next_due")));
            LocalDate endDate = support.localDate(v.get("end_date"));
            if (endDate != null && endDate.isBefore(firstDue)) {
                throw support.bad("The end date cannot be earlier than the first scheduled occurrence.");
            }
            v.put("first_due", firstDue);
            v.put("anchor_day", firstDue.getDayOfMonth());
            v.put("active", true);
            v.put("archived", false);
        }
        if (t.equals("patients")) {
            if (!support.truth(v.get("consent"))) throw support.bad("Privacy consent is required");
            accounts.lockPatientRegistration(v);
            long patientId = support.insert(t, v);
            if (historical) return Map.of("id", patientId);
            var credentials = accounts.provisionPatientAccount(patientId, v.get("name").toString(), a);
            support.log(a, "CREATE", t, patientId, null, support.safe(v));
            return Map.of("id", patientId, "credentials", credentials);
        }
        if (t.equals("messages") && v.get("patient_id") == null) throw support.bad("Select a patient conversation.");
        if (v.get("patient_id") != null) {
            support.requireActivePatient(v.get("patient_id"));
        }
        if (t.equals("appointments")) {
            if (v.get("status") instanceof String status && Set.of("Cancelled", "No-show").contains(status)
                && Objects.toString(v.get("reason"), "").isBlank()) throw support.bad("Enter the reason for changing the appointment");
            if ("In clinic".equals(v.get("visit_type"))) v.put("meeting_link", null);
            else appointments.validateMeetingLink(v.get("meeting_link"));
            appointments.snapshotAppointmentService(v, b);
            appointments.validateClinicAppointmentTime(v.get("visit_date"), v.get("visit_time"));
            if (support.patient(a) && LocalDate.parse(v.get("visit_date").toString()).isBefore(LocalDate.now(ClinicSupport.CLINIC_TIME_ZONE))) throw support.bad("Choose today or a later date");
            appointments.requireOnlineMeetingLink(v);
            appointments.checkAppointment(v, null);
        }
        if (t.equals("messages")) {
            v.put("sender", a.get("username"));
            v.put("sender_id", a.get("id"));
            v.put("sender_side", support.patient(a) ? "PATIENT" : "CLINIC");
        }
        if (Set.of("income", "expenses", "recurring").contains(t) && support.dec(v.get("amount")).signum() <= 0) {
            throw support.bad(t.equals("expenses") ? "Please enter a valid expense amount greater than ₱0.00."
                : t.equals("recurring") ? ClinicSupport.INVALID_RECURRING_AMOUNT : "Amount must be positive");
        }
        if (t.equals("reminders")) {
            v.putIfAbsent("active", true);
            reminders.reminderTarget(b, v, null);
            v.put("created_by", a.get("id"));
            reminders.validateReminder(v, v, null);
        }
        final long rid;
        try {
            rid = support.insert(t, v);
        } catch (DuplicateKeyException error) {
            if (t.equals("reminders") && Boolean.TRUE.equals(v.get("appointment_specific"))) throw reminders.duplicateTargetReminder();
            throw error;
        }
        if (t.equals("reminders") && Boolean.TRUE.equals(v.get("appointment_specific")) && Boolean.TRUE.equals(v.get("active"))) {
            db.update("""
                INSERT INTO appointment_reminder_deliveries(appointment_id,reminder_id,patient_id,channel,scheduled_for,due_at,status)
                SELECT a.id,r.id,a.patient_id,'In-App',start_at, start_at-r.minutes_before*INTERVAL '1 minute','Scheduled'
                FROM reminders r JOIN appointments a ON a.id=r.target_appointment_id
                CROSS JOIN LATERAL (SELECT (a.visit_date+a.visit_time) AT TIME ZONE 'Asia/Manila' AS start_at) t
                WHERE r.id=? AND NOT EXISTS (
                    SELECT 1 FROM appointment_reminder_deliveries d
                    WHERE d.appointment_id=a.id AND d.patient_id=a.patient_id AND d.channel='In-App'
                      AND d.available_at IS NOT NULL AND d.scheduled_for=start_at AND d.due_at=start_at-r.minutes_before*INTERVAL '1 minute'
                )
                """, rid);
        }
        support.log(a, "CREATE", t, rid, null, t.equals("messages") ? Map.of("patient_id", v.get("patient_id")) : support.safe(v));
        return exerciseReused ? Map.of("id", rid, "exercise_reused", true) : Map.of("id", rid);
    }

    @PutMapping("/records/{t}/{rid}")
    @Transactional
    public Map<String, Boolean> edit(@PathVariable
    String t, @PathVariable
    long rid, @RequestBody
    Map<String, Object> b, HttpServletRequest r) {
        if (t.equals("users")) return accounts.editAccount(rid, b, accounts.accountAdministrator(r));
        var a = support.actor(r);
        support.access(t, a, true);
        if (t.equals("notes")) {
            if (b.get("program_id") != null) support.access("programs", a, false);
            treatmentNotes.save(rid, b, a, false);
            support.log(a, "Finalized".equals(b.get("status")) ? "FINALIZE" : "UPDATE", t, rid, null, null);
            return Map.of("ok", true);
        }
        if (support.patient(a) || Set.of("payments", "bills", "messages").contains(t)) throw support.denied();
        String reminderScope = "reminders".equals(t) ? " AND channel='In-App'" : "";
        var old = support.row("SELECT * FROM \"" + t + "\" WHERE id=?" + reminderScope + " FOR UPDATE", rid);
        if (t.equals("patients") && old.get("archived_at") != null) {
            throw new ResponseStatusException(HttpStatus.NOT_FOUND, "Active patient record not found");
        }
        if (t.equals("appointments") && "Cancelled".equals(old.get("status"))
            && b.containsKey("status") && !"Cancelled".equals(b.get("status"))) {
            throw new ResponseStatusException(HttpStatus.CONFLICT, "Cancelled appointments cannot be approved or reopened.");
        }
        if (t.equals("income") && old.get("payment_id") != null) throw support.bad("Payment-linked income cannot be edited directly");
        boolean customProgram = t.equals("programs") && b.containsKey("custom_program_name");
        if (customProgram) {
            b = new LinkedHashMap<>(b);
            b.put("name", exercises.optionName(b.get("custom_program_name"), "Program name"));
        } else if (t.equals("programs") && Objects.equals(b.get("name"), old.get("name"))) {
            // Retain the original value of a historical program, including its spelling and spacing.
            b = new LinkedHashMap<>(b);
            b.remove("name");
        }
        var v = support.clean(t, b, false);
        boolean exerciseReused = false;
        if (t.equals("programs")) {
            if (v.containsKey("name")) exercises.resolveProgramName(v, customProgram);
            exerciseReused = exercises.resolveAssignmentExercise(v, b, a, old);
            exercises.storePrescribedRepetitions(v);
        }
        if (t.equals("exercises")) exercises.validateExerciseLibraryRecord(v, old);
        if (t.equals("programs") && v.containsKey("patient_id") && !Objects.equals(v.get("patient_id"), old.get("patient_id"))
            && support.counted("SELECT COUNT(*) FROM notes WHERE program_id=?", rid) > 0) {
            throw new ResponseStatusException(HttpStatus.CONFLICT, "An exercise program linked to a treatment note must remain with its patient.");
        }
        if (t.equals("reminders")) reminders.reminderTarget(b, v, old);
        var merged = new LinkedHashMap<>(old);
        merged.putAll(v);
        for (var f : support.fields(t)) {
            if (t.equals("programs") && "repetitions".equals(f.get("key")) && merged.get("repetitions_text") != null) continue;
            if (support.truth(f.get("required")) && (!(f.get("key") instanceof String key) || merged.get(key) == null)) {
                throw support.bad(f.get("label") + " is required");
            }
        }
        if (Set.of("income", "expenses", "recurring").contains(t) && v.containsKey("amount")
            && support.dec(v.get("amount")).signum() <= 0) {
            throw support.bad(t.equals("expenses") ? "Please enter a valid expense amount greater than ₱0.00."
                : t.equals("recurring") ? ClinicSupport.INVALID_RECURRING_AMOUNT : "Amount must be positive");
        }
        if (t.equals("reminders")) {
            reminders.validateReminder(v, merged, rid);
            v.put("updated_at", java.sql.Timestamp.from(Instant.now()));
        }
        if (t.equals("appointments")) {
            if (v.containsKey("patient_id") && !Objects.equals(v.get("patient_id"), old.get("patient_id"))
                && support.counted("SELECT COUNT(*) FROM notes WHERE appointment_id=?", rid) > 0) {
                throw new ResponseStatusException(HttpStatus.CONFLICT, "An appointment with a treatment note must remain linked to its patient.");
            }
            var oldTime = LocalTime.parse(String.valueOf(old.get("visit_time")));
            var newTime = LocalTime.parse(String.valueOf(merged.get("visit_time")));
            boolean rescheduled = !String.valueOf(old.get("visit_date")).equals(String.valueOf(merged.get("visit_date"))) || !oldTime.equals(newTime);
            if (rescheduled) appointments.validateClinicAppointmentTime(merged.get("visit_date"), newTime);
            boolean statusChanged = !Objects.equals(old.get("status"), merged.get("status"));
            boolean cancelled = statusChanged && merged.get("status") instanceof String status
                && Set.of("Cancelled", "No-show").contains(status);
            if ((rescheduled || cancelled) && Objects.toString(merged.get("reason"), "").isBlank()) {
                throw support.bad("Enter the reason for changing the appointment");
            }
            if ("In clinic".equals(merged.get("visit_type"))) {
                if (v.containsKey("meeting_link") || old.get("meeting_link") != null) {
                    v.put("meeting_link", null);
                    merged.put("meeting_link", null);
                }
            } else if (v.containsKey("meeting_link") || v.containsKey("visit_type")) {
                appointments.validateMeetingLink(merged.get("meeting_link"));
            }
            boolean serviceChanged = v.containsKey("service_id") && support.id(v.get("service_id")) != support.id(old.get("service_id"));
            boolean patientChanged = v.containsKey("patient_id") && support.id(v.get("patient_id")) != support.id(old.get("patient_id"));
            if ((serviceChanged || patientChanged) && support.counted("SELECT COUNT(*) FROM bills WHERE appointment_id=?", rid) > 0) {
                throw new ResponseStatusException(HttpStatus.CONFLICT, "An appointment with an issued bill must keep its service and patient.");
            }
            if (serviceChanged) appointments.snapshotAppointmentService(v, b);
            boolean typeChanged = !Objects.equals(old.get("visit_type"), merged.get("visit_type"));
            if (statusChanged || typeChanged) appointments.requireOnlineMeetingLink(merged);
            if (rescheduled || statusChanged) appointments.checkAppointment(merged, rid);
        }
        if (t.equals("services") && !v.isEmpty()) {
            appointments.ensureUniqueServiceName(v, rid);
            v.put("updated_at", OffsetDateTime.now(ZoneOffset.UTC));
        }
        if (t.equals("categories")) {
            finance.ensureUniqueExpenseCategory(v, old.get("name"), rid);
            if (b.containsKey("status") || b.containsKey("active")) {
                String status;
                if (b.containsKey("status")) {
                    status = finance.requireExpenseCategoryStatus(v.get("status"));
                } else {
                    if (!(b.get("active") instanceof Boolean active)) {
                        throw support.bad("Choose a valid expense category status.");
                    }
                    status = ExpenseCategoryStatus.fromActive(active);
                }
                if (b.containsKey("active")) {
                    if (!(b.get("active") instanceof Boolean active)
                        || active != ExpenseCategoryStatus.isAvailable(status)) {
                        throw support.bad("Expense category status and availability must match.");
                    }
                }
                v.put("status", status);
                v.put("active", ExpenseCategoryStatus.isAvailable(status));
            }
        }
        if (t.equals("recurring")) {
            LocalDate today = LocalDate.now(ClinicSupport.CLINIC_TIME_ZONE);
            boolean wasActive = support.truth(old.get("active"));
            boolean wasArchived = support.truth(old.get("archived"));
            boolean archiveRequested = support.truth(v.get("archived")) && !wasArchived;
            boolean resumeAdjustedNextDue = false;
            if (wasArchived) {
                throw new ResponseStatusException(HttpStatus.CONFLICT, "Archived recurring schedules are read-only.");
            }
            if (v.containsKey("frequency")
                && !Set.of("Weekly", "Every Two Weeks", "Monthly", "Quarterly", "Semi-annually", "Annually")
                    .contains(v.get("frequency"))) {
                throw support.bad("Choose a valid recurrence frequency.");
            }
            if (v.containsKey("end_date") && support.localDate(v.get("end_date")) != null
                && support.localDate(v.get("end_date")).isBefore(Objects.requireNonNull(support.localDate(merged.get("first_due"))))) {
                throw support.bad("The end date cannot be earlier than the first scheduled occurrence.");
            }
            if (archiveRequested) {
                v.put("active", false);
                v.put("archived_on", today);
            }
            if (v.containsKey("active") && !archiveRequested) {
                boolean willBeActive = support.truth(v.get("active"));
                if (wasActive && !willBeActive) {
                    db.update("""
                        INSERT INTO recurring_pause_periods(recurring_id,paused_on)
                        SELECT ?,? WHERE NOT EXISTS (
                            SELECT 1 FROM recurring_pause_periods WHERE recurring_id=? AND resumed_on IS NULL
                        )
                        """, rid, today, rid);
                } else if (!wasActive && willBeActive) {
                    int closed = db.update("""
                        UPDATE recurring_pause_periods SET resumed_on=?
                        WHERE recurring_id=? AND resumed_on IS NULL
                        """, today, rid);
                    if (closed > 0) {
                        LocalDate start = Objects.requireNonNull(support.localDate(merged.get("next_due")));
                        LocalDate endDate = support.localDate(merged.get("end_date"));
                        if (support.truth(merged.get("archived")) && support.localDate(merged.get("archived_on")) != null
                            && (endDate == null || support.localDate(merged.get("archived_on")).isBefore(endDate))) {
                            endDate = support.localDate(merged.get("archived_on"));
                        }
                        LocalDate next = finance.nextUnpaidOccurrence(start,
                            Objects.toString(merged.get("frequency"), ""),
                            ((Number) merged.get("anchor_day")).intValue(), endDate,
                            finance.recurringPausePeriods(rid), finance.recurringPaidDates(rid), true);
                        v.put("next_due", next);
                        merged.put("next_due", next);
                        resumeAdjustedNextDue = true;
                    }
                }
            }
            if (v.containsKey("next_due")) {
                LocalDate oldDue = Objects.requireNonNull(support.localDate(old.get("next_due")));
                LocalDate newDue = Objects.requireNonNull(support.localDate(v.get("next_due")));
                if (!newDue.equals(oldDue) && !resumeAdjustedNextDue) {
                    if (!oldDue.isAfter(today)) {
                        throw new ResponseStatusException(HttpStatus.CONFLICT,
                            "Resolve the current due occurrence before changing its schedule date.");
                    }
                    if (newDue.isBefore(today)) throw support.bad("The next scheduled date cannot be in the past.");
                    v.put("anchor_day", newDue.getDayOfMonth());
                }
            }
            if (!v.isEmpty() && v.containsKey("anchor_day")) merged.put("anchor_day", v.get("anchor_day"));
        }
        if ((t.equals("expenses") || t.equals("recurring")) && v.containsKey("category_id")
            && support.id(v.get("category_id")) != support.id(old.get("category_id"))) finance.requireActiveExpenseCategory(v.get("category_id"));
        if (t.equals("expenses")) {
            if (support.truth(b.get("remove_receipt"))) {
                db.update("DELETE FROM expense_receipts WHERE expense_id=?", rid);
                v.put("receipt_name", null);
                support.log(a, "DETACH", "expenses", rid, null, null);
            }
            if (!v.isEmpty()) v.put("updated_at", OffsetDateTime.now(ZoneOffset.UTC));
        }
        if (v.get("patient_id") != null && !Objects.equals(v.get("patient_id"), old.get("patient_id"))) {
            support.requireActivePatient(v.get("patient_id"));
        }
        merged.putAll(v);
        try {
            support.update(t, rid, v);
        } catch (DuplicateKeyException error) {
            if (t.equals("reminders") && Boolean.TRUE.equals(merged.get("appointment_specific"))) throw reminders.duplicateTargetReminder();
            throw error;
        }
        if (t.equals("patients") && !Objects.equals(old.get("name"), merged.get("name"))) {
            db.update("UPDATE users SET name=? WHERE patient_id=? AND role='PATIENT'", merged.get("name"), rid);
        }
        support.log(a, "UPDATE", t, rid, support.safe(old), support.safe(merged));
        return exerciseReused ? Map.of("ok", true, "exercise_reused", true) : Map.of("ok", true);
    }

    @DeleteMapping("/records/{t}/{rid}")
    @Transactional
    public Map<String, Boolean> delete(@PathVariable
    String t, @PathVariable
    long rid, HttpServletRequest r) {
        if (t.equals("users")) return accounts.deleteAccount(rid, accounts.accountAdministrator(r), r.getParameter("patientId"));
        var a = support.actor(r);
        if ("patients".equals(t) || "appointments".equals(t)) {
            if (support.patient(a)) throw support.denied();
            support.access(t, a, false);
            return "patients".equals(t) ? patients.deletePatient(rid, a, r.getParameter("patientAction")) : appointments.deleteAppointment(rid, a);
        }
        support.access(t, a, true);
        if (t.equals("notes")) {
            treatmentNotes.deleteDraft(rid);
            support.log(a, "DELETE", t, rid, null, null);
            return Map.of("ok", true);
        }
        if (!support.owner(a) || Set.of("messages", "bills", "payments").contains(t)) throw support.denied();
        String reminderScope = "reminders".equals(t) ? " AND channel='In-App'" : "";
        var old = support.row("SELECT * FROM \"" + t + "\" WHERE id=?" + reminderScope + " FOR UPDATE", rid);
        if (t.equals("services")) {
            if (db.update("UPDATE services SET active=FALSE,updated_at=CURRENT_TIMESTAMP WHERE id=? AND active", rid) > 0) {
                support.log(a, "DEACTIVATE", t, rid, support.safe(old), Map.of("active", false));
            }
            return Map.of("ok", true);
        }
        if (t.equals("income") && old.get("payment_id") != null) throw support.bad("Payment-linked income cannot be deleted directly");
        if (t.equals("expenses") && old.get("recurring_id") != null) {
            throw new ResponseStatusException(HttpStatus.CONFLICT,
                "Recurring expense entries are part of the schedule history and cannot be deleted.");
        }
        if (t.equals("categories") && (support.counted("SELECT COUNT(*) FROM expenses WHERE category_id=?", rid) > 0
            || support.counted("SELECT COUNT(*) FROM recurring WHERE category_id=?", rid) > 0)) {
            throw new ResponseStatusException(HttpStatus.CONFLICT,
                "This expense category cannot be deleted because it is linked to existing financial records. Please deactivate the category instead.");
        }
        if (t.equals("recurring") && support.counted("SELECT COUNT(*) FROM expenses WHERE recurring_id=?", rid) > 0) {
            throw new ResponseStatusException(HttpStatus.CONFLICT, "This schedule has recorded expenses and must be kept for financial history.");
        }
        if (t.equals("reminders") && support.counted("""
            SELECT COUNT(*) FROM appointment_reminder_deliveries WHERE reminder_id=?
              AND (channel IS DISTINCT FROM 'In-App' OR status<>'Scheduled' OR attempts>0 OR available_at IS NOT NULL)
            """, rid) > 0) {
            throw new ResponseStatusException(HttpStatus.CONFLICT, "Cannot delete this reminder setting because it has delivery history.");
        }
        support.deleteRecord(t, rid, "record");
        support.log(a, "DELETE", t, rid, support.safe(old), null);
        return Map.of("ok", true);
    }
}
