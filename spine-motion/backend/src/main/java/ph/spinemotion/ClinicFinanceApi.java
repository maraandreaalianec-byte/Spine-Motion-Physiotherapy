package ph.spinemotion;

import tools.jackson.core.JacksonException;
import tools.jackson.databind.ObjectMapper;
import jakarta.servlet.http.*;
import org.springframework.http.*;
import org.springframework.jdbc.core.*;
import org.jspecify.annotations.NonNull;
import org.jspecify.annotations.Nullable;
import java.nio.charset.StandardCharsets;
import java.security.MessageDigest;
import java.security.NoSuchAlgorithmException;
import org.springframework.transaction.annotation.Transactional;
import org.springframework.web.bind.annotation.*;
import org.springframework.web.multipart.MultipartFile;
import org.springframework.web.server.ResponseStatusException;
import java.util.*;
import java.math.BigDecimal;
import java.time.*;

@RestController
@RequestMapping("/api")
public class ClinicFinanceApi {
    private final JdbcTemplate db;
    private final ObjectMapper json;
    private final ClinicSupport support;
    private final ClinicRecordQueries queries;

    ClinicFinanceApi(JdbcTemplate db, ObjectMapper json, ClinicSupport support,
            ClinicRecordQueries queries) {
        this.db = db;
        this.json = json;
        this.support = support;
        this.queries = queries;
    }

    @GetMapping("/records/income/{incomeId}")
    public Map<String, Object> incomeDetails(@PathVariable long incomeId, HttpServletRequest request) {
        var a = support.actor(request);
        support.access("income", a, false);
        var income = queries.financeDates(support.row(queries.incomeQuery(a) + " WHERE i.id=?", incomeId));
        support.log(a, "READ", "income", incomeId, null, null);
        return income;
    }

    @GetMapping("/records/payments/{paymentId}/receipt")
    public Map<String, Object> paymentReceipt(@PathVariable long paymentId, HttpServletRequest request) {
        var a = support.actor(request);
        support.access("payments", a, false);
        support.access("bills", a, false);
        var payment = queries.financeDates(support.patient(a)
            ? support.row(queries.select("payments") + " WHERE pay.id=? AND b.patient_id=?", paymentId, a.get("patient_id"))
            : support.row(queries.select("payments") + " WHERE pay.id=?", paymentId));
        var bill = queries.financeDates(support.row(queries.select("bills") + " WHERE b.id=?", payment.get("bill_id")));
        if (payment.get("service_name") == null) payment.put("service_name", bill.get("service_name"));
        payment.put("receipt_number", paymentId);
        if (support.patient(a)) {
            bill.remove("discount_source");
        } else {
            var creation = db.queryForList("""
                SELECT actor FROM audit_log WHERE record_type='payments' AND action='CREATE' AND record_id=?
                ORDER BY id LIMIT 1
                """, paymentId);
            if (!creation.isEmpty()) payment.put("recorded_by", creation.get(0).get("actor"));
        }
        support.log(a, "READ_RECEIPT", "payments", paymentId, null, null);
        return Map.of("payment", payment, "bill", bill);
    }

    @GetMapping("/records/bills/{billId}/payments")
    public List<Map<String, Object>> billPayments(@PathVariable long billId, HttpServletRequest request) {
        var a = support.actor(request);
        support.access("bills", a, false);
        support.access("payments", a, false);
        var sql = queries.select("payments") + " WHERE pay.bill_id=?";
        var payments = support.patient(a)
            ? db.queryForList(sql + " AND b.patient_id=? ORDER BY pay.id DESC", billId, a.get("patient_id"))
            : db.queryForList(sql + " ORDER BY pay.id DESC", billId);
        return payments.stream().map(queries::financeDates).toList();
    }

    void ensureUniqueExpenseCategory(Map<String, Object> values, @Nullable Object oldName, long ignoreId) {
        if (!values.containsKey("name") || Objects.equals(values.get("name"), oldName)) return;
        String name = values.get("name").toString();
        if (name.codePoints().noneMatch(Character::isLetterOrDigit) || name.codePoints().anyMatch(Character::isISOControl)) {
            throw support.bad("Enter a valid expense category name.");
        }
        if (oldName instanceof String previous && name.equalsIgnoreCase(previous.strip())) return;
        db.queryForList("SELECT pg_advisory_xact_lock(hashtext('spine_motion.categories'), hashtext(lower(btrim(?))))", name);
        if (support.counted("SELECT COUNT(*) FROM categories WHERE lower(btrim(name))=lower(btrim(?)) AND id<>?", name, ignoreId) > 0) {
            throw new ResponseStatusException(HttpStatus.CONFLICT, "An expense category with this name already exists.");
        }
    }

    String requireExpenseCategoryStatus(Object value) {
        try {
            return ExpenseCategoryStatus.require(value);
        } catch (IllegalArgumentException e) {
            throw support.bad("Choose a valid expense category status.");
        }
    }

    void requireActiveExpenseCategory(Object categoryId) {
        if (db.queryForList("SELECT id FROM categories WHERE id=? AND status='Active' FOR SHARE", categoryId).isEmpty()) {
            throw support.bad("Select an active expense category.");
        }
    }

    record RecurringPause(LocalDate pausedOn, @Nullable LocalDate resumedOn) {}

    List<RecurringPause> recurringPausePeriods(long recurringId) {
        return db.queryForList("""
            SELECT paused_on,resumed_on FROM recurring_pause_periods
            WHERE recurring_id=? ORDER BY paused_on,id
            """, recurringId).stream().map(period -> new RecurringPause(
                Objects.requireNonNull(support.localDate(period.get("paused_on"))),
                support.localDate(period.get("resumed_on"))
            )).toList();
    }

    Set<LocalDate> recurringPaidDates(long recurringId) {
        return db.queryForList("""
            SELECT recurring_due_date FROM expenses
            WHERE recurring_id=? AND recurring_due_date IS NOT NULL
            """, java.sql.Date.class, recurringId).stream()
            .map(date -> Objects.requireNonNull(date).toLocalDate())
            .collect(java.util.stream.Collectors.toSet());
    }

    LocalDate nextUnpaidOccurrence(LocalDate start, String frequency, int anchorDay,
        @Nullable LocalDate endDate, List<RecurringPause> pauses, Set<LocalDate> paid, boolean stopAtOpenPause) {
        LocalDate candidate = start;
        for (int attempts = 0; attempts < 100_000; attempts++) {
            if (endDate != null && candidate.isAfter(endDate)) return candidate;
            boolean inPause = false;
            for (RecurringPause pause : pauses) {
                if (RecurringSchedule.insidePausedPeriod(candidate, pause.pausedOn(), pause.resumedOn())) {
                    inPause = true;
                    break;
                }
                if (stopAtOpenPause && pause.resumedOn() == null && candidate.isAfter(pause.pausedOn())) {
                    return candidate;
                }
            }
            if (!inPause && !paid.contains(candidate)) return candidate;
            candidate = RecurringSchedule.nextOccurrence(candidate, frequency, anchorDay);
        }
        throw support.bad("This recurring schedule has too many consecutive occurrences to update safely.");
    }

    private void requireUnpaidRecurringOccurrence(Map<String, Object> schedule, LocalDate dueDate) {
        long recurringId = support.id(schedule.get("id"));
        LocalDate firstUnpaid = Objects.requireNonNull(support.localDate(schedule.get("next_due")));
        String frequency = Objects.toString(schedule.get("frequency"), "");
        int anchorDay = schedule.get("anchor_day") instanceof Number day
            ? day.intValue() : Objects.requireNonNull(support.localDate(schedule.get("first_due"))).getDayOfMonth();
        LocalDate endDate = support.localDate(schedule.get("end_date"));
        LocalDate today = LocalDate.now(ClinicSupport.CLINIC_TIME_ZONE);
        if (dueDate.isAfter(today) || dueDate.isBefore(firstUnpaid)
            || endDate != null && dueDate.isAfter(endDate)) {
            throw new ResponseStatusException(HttpStatus.CONFLICT, "Select an unpaid scheduled occurrence that is due.");
        }
        boolean archived = support.truth(schedule.get("archived"));
        LocalDate archivedOn = support.localDate(schedule.get("archived_on"));
        List<RecurringPause> pauses = recurringPausePeriods(recurringId);
        for (RecurringPause pause : pauses) {
            if (RecurringSchedule.insidePausedPeriod(dueDate, pause.pausedOn(), pause.resumedOn())) {
                throw new ResponseStatusException(HttpStatus.CONFLICT, "This occurrence fell within a paused period.");
            }
            if (pause.resumedOn() == null && dueDate.isAfter(pause.pausedOn())) {
                throw new ResponseStatusException(HttpStatus.CONFLICT, "Payments during a paused period cannot be recorded.");
            }
        }
        if (archived && (archivedOn == null || dueDate.isAfter(archivedOn))) {
            throw new ResponseStatusException(HttpStatus.CONFLICT, "Archived schedules cannot create new payment occurrences.");
        }
        if (dueDate.isBefore(firstUnpaid)) {
            throw new ResponseStatusException(HttpStatus.CONFLICT, "This occurrence has already been resolved.");
        }
        LocalDate candidate = firstUnpaid;
        for (int attempts = 0; attempts < 100_000 && !candidate.isAfter(dueDate); attempts++) {
            if (candidate.equals(dueDate)) {
                if (recurringPaidDates(recurringId).contains(candidate)) {
                    throw new ResponseStatusException(HttpStatus.CONFLICT, "This occurrence has already been paid.");
                }
                return;
            }
            candidate = RecurringSchedule.nextOccurrence(candidate, frequency, anchorDay);
        }
        throw new ResponseStatusException(HttpStatus.CONFLICT, "Select a valid scheduled occurrence.");
    }

    @PostMapping(path = "/records/expenses", consumes = MediaType.MULTIPART_FORM_DATA_VALUE)
    @Transactional(rollbackFor = java.io.IOException.class)
    public Map<String, Object> createExpenseWithReceipt(@RequestPart("record") Map<String, Object> record,
            @RequestPart("receipt") MultipartFile receipt, HttpServletRequest request) throws java.io.IOException {
        var a = support.actor(request);
        support.access("expenses", a, true);
        return recordExpense(a, record, readExpenseUpload(receipt));
    }

    record ExpenseUpload(String name, MediaType type, byte[] bytes) {}

    ExpenseUpload readExpenseUpload(MultipartFile receipt) throws java.io.IOException {
        if (receipt.isEmpty() || receipt.getSize() > 5 * 1024 * 1024) {
            throw support.bad("Choose a receipt file up to 5 MB");
        }
        String name = Objects.toString(receipt.getOriginalFilename(), "").replace('\\', '/');
        name = name.substring(name.lastIndexOf('/') + 1).replaceAll("[\\p{Cntrl}]", "").trim();
        if (name.isBlank() || name.length() > 255) throw support.bad("Enter a valid receipt filename");
        byte[] bytes = receipt.getBytes();
        var type = expenseReceiptType(bytes);
        String extension = name.substring(name.lastIndexOf('.') + 1).toLowerCase(Locale.ROOT);
        if (!(type.equals(MediaType.APPLICATION_PDF) && extension.equals("pdf")
            || type.equals(MediaType.IMAGE_JPEG) && Set.of("jpg", "jpeg").contains(extension)
            || type.equals(MediaType.IMAGE_PNG) && extension.equals("png"))) {
            throw support.bad("Upload a valid PDF, JPG, or PNG receipt with a matching filename extension.");
        }
        return new ExpenseUpload(name, type, bytes);
    }

    @NonNull
    private MediaType expenseReceiptType(byte[] bytes) {
        if (bytes.length >= 14 && new String(bytes,0,8,StandardCharsets.US_ASCII).matches("%PDF-[12]\\.[0-9]")
            && new String(bytes,Math.max(0,bytes.length-1024),Math.min(bytes.length,1024),StandardCharsets.US_ASCII)
                .stripTrailing().endsWith("%%EOF")) return MediaType.APPLICATION_PDF;
        if (bytes.length >= 33 && Arrays.equals(bytes, 0, 16,
            new byte[]{(byte)137,80,78,71,13,10,26,10,0,0,0,13,73,72,68,82}, 0, 16)
            && Arrays.equals(bytes, bytes.length-12, bytes.length,
                new byte[]{0,0,0,0,73,69,78,68,(byte)174,66,96,(byte)130}, 0, 12)) return MediaType.IMAGE_PNG;
        if (bytes.length >= 10 && bytes[0] == (byte)255 && bytes[1] == (byte)216 && bytes[2] == (byte)255
            && bytes[bytes.length-2] == (byte)255 && bytes[bytes.length-1] == (byte)217) return MediaType.IMAGE_JPEG;
        return MediaType.APPLICATION_OCTET_STREAM;
    }

    void saveExpenseReceipt(Map<String, Object> actor, long expenseId, ExpenseUpload upload) {
        db.update("""
            INSERT INTO expense_receipts(expense_id,file_name,content,content_type,uploaded_at) VALUES (?,?,?,?,CURRENT_TIMESTAMP)
            ON CONFLICT(expense_id) DO UPDATE SET file_name=EXCLUDED.file_name,content=EXCLUDED.content,
                content_type=EXCLUDED.content_type,uploaded_at=EXCLUDED.uploaded_at
            """, expenseId, upload.name(), upload.bytes(), upload.type().toString());
        support.log(actor, "ATTACH", "expenses", expenseId, null, Map.of("receipt_name", upload.name()));
    }

    @GetMapping("/records/expenses/{expenseId}")
    public Map<String, Object> expenseDetail(@PathVariable long expenseId, HttpServletRequest request) {
        var a = support.actor(request);
        support.access("expenses", a, false);
        var expense = queries.financeDates(support.row(queries.select("expenses") + " WHERE e.id=?", expenseId));
        var creation = db.queryForList("""
            SELECT actor FROM audit_log WHERE record_type='expenses' AND action='CREATE' AND record_id=? ORDER BY id LIMIT 1
            """, expenseId);
        if (!creation.isEmpty()) expense.put("recorded_by", creation.get(0).get("actor"));
        support.log(a, "READ", "expenses", expenseId, null, null);
        return expense;
    }

    @GetMapping("/records/expenses/{expenseId}/receipt")
    public ResponseEntity<byte[]> expenseReceipt(@PathVariable long expenseId, HttpServletRequest request) {
        var a = support.actor(request);
        support.access("expenses", a, false);
        var receipt = support.row("SELECT file_name,content FROM expense_receipts WHERE expense_id=?", expenseId);
        byte[] bytes = (byte[])receipt.get("content");
        support.log(a, "READ_RECEIPT", "expenses", expenseId, null, null);
        return ResponseEntity.ok()
            .contentType(expenseReceiptType(bytes))
            .cacheControl(CacheControl.noStore())
            .header("X-Content-Type-Options", "nosniff")
            .header(HttpHeaders.CONTENT_DISPOSITION, ContentDisposition.attachment()
                .filename((String)receipt.get("file_name"), StandardCharsets.UTF_8).build().toString())
            .body(bytes);
    }

    Map<String, Object> recordExpense(Map<String, Object> actor, Map<String, Object> body, @Nullable ExpenseUpload upload) {
        return recordExpense(actor, body, upload, false);
    }

    Map<String, Object> recordExpense(Map<String, Object> actor, Map<String, Object> body,
        @Nullable ExpenseUpload upload, boolean historicalBatch) {
        var values = support.clean("expenses", body, true);
        if (historicalBatch && values.containsKey("receipt_name")) values.put("source_receipt_name", values.remove("receipt_name"));
        if (support.dec(values.get("amount")).signum() <= 0) throw support.bad("Please enter a valid expense amount greater than ₱0.00.");
        if (upload != null) values.put("receipt_name", upload.name());
        Long recurringId = body.get("recurring_id") == null ? null : support.id(body.get("recurring_id"));
        if (recurringId != null) {
            support.access("recurring", actor, true);
            values.put("recurring_id", recurringId);
            values.put("recurring_due_date", billDate(body, "recurring_due_date", "recurring due date"));
        }
        if (body.get("request_id") != null) {
            UUID key;
            try {
                String raw = body.get("request_id").toString();
                key = UUID.fromString(raw);
                if (!key.toString().equalsIgnoreCase(raw)) throw new IllegalArgumentException();
            } catch (IllegalArgumentException e) {
                throw support.bad("Invalid expense request ID. Reopen the form and try again.");
            }
            byte[] fingerprint;
            try {
                var digest = MessageDigest.getInstance("SHA-256");
                digest.update(json.writeValueAsBytes(values));
                if (upload != null) digest.update(upload.bytes());
                fingerprint = digest.digest();
            } catch (NoSuchAlgorithmException | JacksonException e) {
                throw new IllegalStateException(e);
            }
            db.queryForList("SELECT pg_advisory_xact_lock(hashtext('spine_motion.expenses'), hashtext(?))", key.toString());
            var existing = db.queryForList("SELECT id,request_hash FROM expenses WHERE request_id=?", key);
            if (!existing.isEmpty()) {
                if (!MessageDigest.isEqual(fingerprint, (byte[]) existing.get(0).get("request_hash"))) {
                    throw new ResponseStatusException(HttpStatus.CONFLICT,"This expense request was already used for different details. Reopen the form.");
                }
                return Map.of("id", existing.get(0).get("id"));
            }
            values.put("request_id", key);
            values.put("request_hash", fingerprint);
        }
        if (historicalBatch) support.row("SELECT id FROM categories WHERE id=? FOR SHARE", values.get("category_id"));
        else requireActiveExpenseCategory(values.get("category_id"));
        Map<String, Object> schedule = null;
        if (recurringId != null) {
            schedule = support.row("SELECT * FROM recurring WHERE id=? FOR UPDATE", recurringId);
            requireUnpaidRecurringOccurrence(schedule, Objects.requireNonNull(support.localDate(values.get("recurring_due_date"))));
        }
        long expenseId = support.insert("expenses", values);
        support.log(actor, "CREATE", "expenses", expenseId, null, support.safe(values));
        if (upload != null) saveExpenseReceipt(actor, expenseId, upload);
        if (recurringId != null && schedule != null) {
            LocalDate oldNextDue = Objects.requireNonNull(support.localDate(schedule.get("next_due")));
            LocalDate endDate = support.localDate(schedule.get("end_date"));
            LocalDate archivedOn = support.localDate(schedule.get("archived_on"));
            if (support.truth(schedule.get("archived")) && archivedOn != null
                && (endDate == null || archivedOn.isBefore(endDate))) endDate = archivedOn;
            LocalDate next = nextUnpaidOccurrence(oldNextDue,
                Objects.toString(schedule.get("frequency"), ""),
                ((Number) schedule.get("anchor_day")).intValue(), endDate,
                recurringPausePeriods(recurringId), recurringPaidDates(recurringId), true);
            db.update("UPDATE recurring SET next_due=? WHERE id=?", next, recurringId);
            support.log(actor, "ADVANCE", "recurring", recurringId,
                Map.of("next_due", oldNextDue.toString()), Map.of("next_due", next.toString()));
        }
        return Map.of("id", expenseId);
    }

    private static final String BILL_APPOINTMENTS = """
        SELECT a.id,a.patient_id,p.name AS patient_name,a.service_id,
               COALESCE(a.service_name_snapshot,s.name) AS service_name,COALESCE(a.service_rate,s.rate) AS service_rate,
               to_char(a.visit_date,'YYYY-MM-DD') AS visit_date,CAST(a.visit_time AS text) AS visit_time
        FROM appointments a JOIN patients p ON p.id=a.patient_id JOIN services s ON s.id=a.service_id
        WHERE a.status='Completed' AND COALESCE(a.service_rate,s.rate) BETWEEN 0 AND 999999999999.99
          AND NOT EXISTS (SELECT 1 FROM bills b WHERE b.appointment_id=a.id)
        """;

    @GetMapping("/records/bills/appointments")
    public List<Map<String, Object>> billAppointments(HttpServletRequest request) {
        var a = support.actor(request);
        support.access("bills", a, true);
        support.access("appointments", a, false);
        return db.queryForList(BILL_APPOINTMENTS + " ORDER BY a.visit_date DESC,a.visit_time DESC,a.id DESC");
    }

    @GetMapping("/records/bills/appointments/{appointmentId}")
    public Map<String, Object> billAppointment(@PathVariable long appointmentId, HttpServletRequest request) {
        var a = support.actor(request);
        support.access("bills", a, true);
        support.access("appointments", a, false);
        var choices = db.queryForList(BILL_APPOINTMENTS + " AND a.id=?", appointmentId);
        if (choices.isEmpty()) throw unavailableBillAppointment();
        return choices.get(0);
    }

    private FinanceValidation unavailableBillAppointment() {
        return new FinanceValidation(HttpStatus.CONFLICT, "appointment_id",
            "Select an unbilled completed appointment with a valid service rate.");
    }

    private LocalDate billDate(Map<String, Object> body, String field, String label) {
        String value = Objects.toString(body.get(field), "");
        try {
            if (value.matches("[0-9]{4}-[0-9]{2}-[0-9]{2}")) {
                LocalDate date = LocalDate.parse(value);
                if (date.getYear() > 0) return date;
            }
        } catch (java.time.format.DateTimeParseException ignored) {
            // Invalid calendar dates use the same field-level message.
        }
        throw new FinanceValidation(HttpStatus.BAD_REQUEST, field, "Please select a valid " + label + ".");
    }

    Map<String, Object> recordBill(Map<String, Object> a, Map<String, Object> body, boolean historical) {
        return recordBill(a, body, historical, false);
    }

    Map<String, Object> recordBill(Map<String, Object> a, Map<String, Object> body, boolean historical,
        boolean grossImportAmount) {
        support.access("appointments", a, false);
        Object selected = body.get("appointment_id");
        if (selected == null || selected.toString().isBlank()) {
            throw new FinanceValidation(HttpStatus.BAD_REQUEST, "appointment_id", "Please select a completed appointment.");
        }
        long appointmentId = support.id(selected);
        LocalDate date = billDate(body, "bill_date", "bill date");
        LocalDate due = billDate(body, "due_date", "due date");
        if (due.isBefore(date)) {
            throw new FinanceValidation(HttpStatus.BAD_REQUEST, "due_date", "Due date cannot be earlier than the bill date.");
        }
        String input = Objects.toString(body.get("discount"), "").strip();
        BigDecimal discount = BigDecimal.ZERO;
        if (!input.isEmpty()) {
            if (!input.matches("-?[0-9]{1,12}(\\.[0-9]{1,2})?")) {
                throw new FinanceValidation(HttpStatus.BAD_REQUEST, "discount", "Enter a valid discount with up to two decimal places.");
            }
            discount = new BigDecimal(input);
            if (discount.signum() < 0) {
                throw new FinanceValidation(HttpStatus.BAD_REQUEST, "discount", "Discount cannot be negative.");
            }
        }
        String type = null;
        String source = null;
        if (discount.signum() > 0 && (!grossImportAmount || body.get("discount_type") != null)) {
            type = Objects.toString(body.get("discount_type"), "");
            if (!Set.of("PhilHealth", "Senior Citizen", "Others").contains(type)) {
                throw new FinanceValidation(HttpStatus.BAD_REQUEST, "discount_type", "Please select a discount type.");
            }
            if ("Others".equals(type)) {
                if (!(body.get("discount_source") instanceof String text) || text.isBlank()) {
                    throw new FinanceValidation(HttpStatus.BAD_REQUEST, "discount_source", "Please enter a discount source or description.");
                }
                source = text.strip();
                if (source.length() > 255 || source.matches("(?s).*[\\p{Cc}\\p{Cf}].*")) {
                    throw new FinanceValidation(HttpStatus.BAD_REQUEST, "discount_source", "Enter a valid discount source of up to 255 characters.");
                }
            }
        }

        var visits = db.queryForList("""
            SELECT a.patient_id,a.service_id,a.status,COALESCE(a.service_name_snapshot,s.name) AS service_name,
                   COALESCE(a.service_rate,s.rate) AS service_rate
            FROM appointments a JOIN services s ON s.id=a.service_id WHERE a.id=? FOR UPDATE OF a
            """, appointmentId);
        if (visits.isEmpty() || !"Completed".equals(visits.get(0).get("status"))) throw unavailableBillAppointment();
        if (support.counted("SELECT COUNT(*) FROM bills WHERE appointment_id=?", appointmentId) != 0) {
            throw new FinanceValidation(HttpStatus.CONFLICT, "appointment_id", "This appointment already has a bill.");
        }
        var visit = visits.get(0);
        Object patientId = visit.get("patient_id");
        Object serviceId = visit.get("service_id");
        if (body.get("patient_id") != null && !Objects.toString(body.get("patient_id")).isBlank()
            && support.id(body.get("patient_id")) != support.id(patientId)) {
            throw new FinanceValidation(HttpStatus.BAD_REQUEST, "appointment_id", "This appointment belongs to a different patient.");
        }
        var rate = support.dec(visit.get("service_rate"));
        if (rate.signum() < 0) throw unavailableBillAppointment();
        if ((body.get("expected_service_id") != null && support.id(body.get("expected_service_id")) != support.id(serviceId))
            || (body.get("expected_service_rate") != null && rate.compareTo(support.dec(body.get("expected_service_rate"))) != 0)) {
            throw new FinanceValidation(HttpStatus.CONFLICT, "service_rate",
                "The service or rate changed. Review the updated bill total before confirming.");
        }
        String importedTotal = Objects.toString(body.get("amount"), "").strip();
        if (historical && !importedTotal.isEmpty()) {
            if (!importedTotal.matches("[0-9]{1,12}(\\.[0-9]{1,2})?")) {
                throw new FinanceValidation(HttpStatus.BAD_REQUEST, "amount", "Enter a valid historical bill total.");
            }
            rate = grossImportAmount ? new BigDecimal(importedTotal) : new BigDecimal(importedTotal).add(discount);
            if (rate.precision() - rate.scale() > 12) {
                throw new FinanceValidation(HttpStatus.BAD_REQUEST, "amount", "The historical subtotal exceeds the allowed limit.");
            }
        }
        if (discount.compareTo(rate) > 0) {
            throw new FinanceValidation(HttpStatus.BAD_REQUEST, "discount", "Discount cannot exceed the service subtotal.");
        }
        var values = new LinkedHashMap<String, Object>();
        values.put("appointment_id", appointmentId);
        values.put("patient_id", patientId);
        values.put("service_id", serviceId);
        values.put("service_name_snapshot", visit.get("service_name"));
        // The legacy representation preserves net and discount when the source does not identify the discount type.
        values.put("service_rate", grossImportAmount && discount.signum() > 0 && type == null ? null : rate);
        values.put("bill_date", date);
        values.put("due_date", due);
        values.put("discount", discount);
        values.put("discount_type", type);
        values.put("discount_source", source);
        values.put("amount", rate.subtract(discount));
        long billId = support.insert("bills", values);
        support.log(a, "CREATE", "bills", billId, null, support.safe(values));
        return Map.of("id", billId);
    }

    @GetMapping("/records/payments/bills")
    public List<Map<String, Object>> paymentBills(HttpServletRequest request) {
        var a = support.actor(request);
        support.access("payments", a, true);
        support.access("bills", a, false);
        return db.queryForList(queries.select("bills") + " WHERE b.amount>0 AND b.amount>ledger.paid ORDER BY b.id DESC")
            .stream().map(queries::financeDates).toList();
    }

    @GetMapping("/records/payments/bills/{billId}")
    public Map<String, Object> paymentBill(@PathVariable long billId, HttpServletRequest request) {
        var a = support.actor(request);
        support.access("payments", a, true);
        support.access("bills", a, false);
        return queries.financeDates(support.row(queries.select("bills") + " WHERE b.id=?", billId));
    }

    static class FinanceValidation extends ResponseStatusException {
        final String field;

        FinanceValidation(HttpStatus status, String field, String message) {
            super(status, message);
            this.field = field;
        }
    }

    private FinanceValidation paymentError(String field, String message) {
        return new FinanceValidation(HttpStatus.BAD_REQUEST, field, message);
    }

    BigDecimal paymentAmount(Object raw) {
        String amount = Objects.toString(raw, "").strip();
        if (amount.isEmpty()) throw paymentError("amount", "Please enter a payment amount.");
        if (!amount.matches("-?[0-9]{1,12}(\\.[0-9]{1,2})?")) {
            throw paymentError("amount", "Please enter a valid payment amount.");
        }
        var value = new BigDecimal(amount).setScale(2);
        if (value.signum() < 0) throw paymentError("amount", "Negative payment amounts are not allowed.");
        if (value.signum() == 0) throw paymentError("amount", "Payment amount must be greater than zero.");
        return value;
    }

    LocalDate paymentDate(Object raw) {
        String date = Objects.toString(raw, "");
        if (date.isBlank()) throw paymentError("payment_date", "Please select a payment date.");
        LocalDate result;
        try {
            result = LocalDate.parse(date);
            if (!date.matches("[0-9]{4}-[0-9]{2}-[0-9]{2}") || result.getYear() < 1) {
                throw new java.time.format.DateTimeParseException("Invalid payment date", date, 0);
            }
        } catch (java.time.format.DateTimeParseException e) {
            throw paymentError("payment_date", "Please select a valid payment date.");
        }
        if (result.isAfter(LocalDate.now(ClinicSupport.CLINIC_TIME_ZONE))) {
            throw paymentError("payment_date", "Payment date cannot be in the future.");
        }
        return result;
    }

    static final Map<String, String> REQUIRED_PAYMENT_REFERENCES = Map.of(
        "GCash", "Please enter the GCash reference number.",
        "PayPal", "Please enter the PayPal transaction ID.",
        "Bank transfer", "Please enter the bank transfer reference number."
    );

    void validatePaymentReference(String method, Object raw, String reference) {
        if ("Cash".equals(method)) return;
        String requiredMessage = REQUIRED_PAYMENT_REFERENCES.get(method);
        if ((raw != null && !(raw instanceof String)) || reference.length() > 255
            || reference.matches("(?s).*[\\p{Cc}\\p{Cf}].*")
            || (requiredMessage != null && !reference.isEmpty()
                && !reference.matches("[A-Za-z0-9]+(?:[./_-][A-Za-z0-9]+)*"))) {
            throw paymentError("reference_no", "Please enter a valid transaction reference number.");
        }
        if (requiredMessage != null && reference.isEmpty()) throw paymentError("reference_no", requiredMessage);
    }

    private void rejectDuplicatePaymentReference(String method, String reference) {
        // Bill locks serialize payments on one bill. This lock also covers the same reference across bills.
        db.queryForList("""
            SELECT pg_advisory_xact_lock(hashtextextended('payment-reference:' || lower(?) || ':' || lower(?), 0))
            """, method, reference);
        if (!db.queryForList("""
            SELECT id FROM payments WHERE reference_no IS NOT NULL
              AND lower(method)=lower(?) AND lower(btrim(reference_no))=lower(?) LIMIT 1
            """, method, reference).isEmpty()) {
            throw new FinanceValidation(HttpStatus.CONFLICT, "reference_no",
                "This transaction reference has already been recorded.");
        }
    }

    Map<String, Object> recordPayment(Map<String, Object> a, Map<String, Object> body, boolean historical) {
        support.access("bills", a, false);
        String billRef = Objects.toString(body.get("bill_id"), "");
        if (billRef.isBlank()) throw paymentError("bill_id", "Please select a bill first.");
        long billId = support.id(billRef);
        var amount = paymentAmount(body.get("amount"));
        var date = paymentDate(body.get("payment_date"));
        String method = Objects.toString(body.get("method"), "");
        if (method.isBlank()) throw paymentError("method", "Please select a payment method.");
        if ("Bank transfer".equalsIgnoreCase(method)) method = "Bank transfer";
        var methodField = support.fields("payments").stream().filter(f -> "method".equals(f.get("key"))).findFirst().orElseThrow();
        if (!Arrays.asList(methodField.get("ref").toString().split(",")).contains(method)) {
            throw paymentError("method", "Please select a valid payment method.");
        }
        Object rawReference = body.get("reference_no");
        String reference = "Cash".equals(method) ? "" : Objects.toString(rawReference, "").strip();
        UUID requestId = null;
        if (body.get("request_id") != null) {
            String key = body.get("request_id").toString();
            try {
                requestId = UUID.fromString(key);
                if (!requestId.toString().equalsIgnoreCase(key)) throw new IllegalArgumentException();
            } catch (IllegalArgumentException e) {
                throw support.bad("Invalid payment request ID. Reopen Record Payment and try again.");
            }
        }

        // Take the bill lock first. A separate SELECT then sees payments committed by the previous writer.
        var bill = support.row("SELECT id,patient_id FROM bills WHERE id=? FOR UPDATE", billId);
        if (body.get("patient_id") != null && (bill.get("patient_id") == null
            || support.id(body.get("patient_id")) != support.id(bill.get("patient_id")))) {
            throw paymentError("bill_id", "The selected bill does not belong to that patient.");
        }
        if (requestId != null) {
            var previous = savedPaymentRequest(requestId, billId, amount, date, method, reference);
            if (previous.isPresent()) return paymentResult(previous.get(), billId, true);
        }
        validatePaymentReference(method, rawReference, reference);
        if (historical && support.counted("""
            SELECT count(*) FROM payments WHERE bill_id=? AND amount=? AND payment_date=?
              AND lower(method)=lower(?) AND lower(COALESCE(btrim(reference_no),''))=lower(?)
            """, billId, amount, date, method, reference) > 0) {
            throw support.importConflict();
        }
        if (historical && support.counted("""
            SELECT count(*) FROM income
            WHERE payment_id IS NULL AND lower(btrim(source))='patient payment'
              AND lower(btrim(description))=lower(?) AND amount=? AND transaction_date=?
            """, "Payment for bill " + billId, amount, date) > 0) {
            throw new ResponseStatusException(HttpStatus.CONFLICT,
                "A historical income entry already refers to this bill and payment. Review the source before importing.");
        }
        var latest = support.row(queries.select("bills") + " WHERE b.id=?", billId);
        if (latest.get("balance") == null || support.dec(latest.get("amount")).signum() <= 0) {
            throw paymentError("bill_id", "This bill has no payable balance. Select another bill.");
        }
        var balance = support.dec(latest.get("balance"));
        if (amount.compareTo(balance) > 0) {
            throw paymentError("amount", String.format(Locale.US,
                "Payment cannot exceed the outstanding balance of \u20B1%,.2f.", balance));
        }
        if (body.get("expected_balance") != null && balance.compareTo(support.dec(body.get("expected_balance"))) != 0) {
            throw new FinanceValidation(HttpStatus.CONFLICT, "amount",
                "The outstanding balance changed. Review the updated balance before confirming this payment.");
        }
        if (REQUIRED_PAYMENT_REFERENCES.containsKey(method)) rejectDuplicatePaymentReference(method, reference);
        var inserted = db.queryForList("""
            INSERT INTO payments(bill_id,amount,payment_date,method,reference_no,request_id,receipt_patient_name,receipt_service_name)
            VALUES (?,?,?,?,?,?,?,?) ON CONFLICT (request_id) DO NOTHING RETURNING id
            """, billId, amount, date, method, reference.isEmpty() ? null : reference, requestId,
            latest.get("patient_name"), latest.get("service_name"));
        if (inserted.isEmpty() && requestId != null) {
            long previous = savedPaymentRequest(requestId, billId, amount, date, method, reference).orElseThrow();
            return paymentResult(previous, billId, true);
        }
        long paymentId = support.id(inserted.get(0).get("id"));
        var income = new LinkedHashMap<String, Object>();
        income.put("description", "Payment for bill " + billId);
        income.put("amount", amount);
        income.put("transaction_date", date);
        income.put("source", "Patient payment");
        income.put("payment_id", paymentId);
        long incomeId = support.insert("income", income);
        support.log(a, "CREATE", "income", incomeId, null, income);
        support.log(a, "CREATE", "payments", paymentId, null,
            Map.of("bill_id", billId, "amount", amount, "payment_date", date.toString(),
                "method", method, "reference_no", reference));
        return paymentResult(paymentId, billId, false);
    }

    private Optional<Long> savedPaymentRequest(UUID key, long billId, BigDecimal amount,
            LocalDate date, String method, String reference) {
        var rows = db.queryForList("""
            SELECT id,bill_id,amount,payment_date,method,reference_no FROM payments WHERE request_id=?
            """, key);
        if (rows.isEmpty()) return Optional.empty();
        var existing = rows.get(0);
        if (support.id(existing.get("bill_id")) != billId || amount.compareTo(support.dec(existing.get("amount"))) != 0
            || !date.toString().equals(existing.get("payment_date").toString())
            || !method.equals(existing.get("method"))
            || (!"Cash".equals(method) && !reference.equals(Objects.toString(existing.get("reference_no"), "")))) {
            throw new ResponseStatusException(HttpStatus.CONFLICT, "This payment request was used with different details. Review the payment history.");
        }
        return Optional.of(support.id(existing.get("id")));
    }

    private Map<String, Object> paymentResult(long paymentId, long billId, boolean replayed) {
        return Map.of("id", paymentId, "bill", queries.financeDates(support.row(queries.select("bills") + " WHERE b.id=?", billId)), "replayed", replayed);
    }
}
