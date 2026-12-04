package ph.spinemotion;

import tools.jackson.core.JacksonException;
import tools.jackson.core.type.TypeReference;
import tools.jackson.databind.ObjectMapper;
import jakarta.servlet.http.*;
import org.springframework.core.io.ClassPathResource;
import org.springframework.http.*;
import org.springframework.jdbc.core.*;
import org.springframework.jdbc.support.*;
import org.jspecify.annotations.NonNull;
import org.jspecify.annotations.Nullable;
import org.springframework.security.core.context.SecurityContextHolder;
import org.springframework.security.crypto.password.PasswordEncoder;
import java.nio.charset.StandardCharsets;
import org.springframework.web.server.ResponseStatusException;
import java.util.*;
import java.math.BigDecimal;
import java.time.*;
import java.sql.PreparedStatement;
import org.springframework.stereotype.Component;

/** Shared database operations, record metadata, and request authorization. */
@Component
class ClinicSupport {
    private final JdbcTemplate db;
    private final ObjectMapper json;
    private final PasswordEncoder enc;
    private final Map<String, Map<String, Object>> modules;

    ClinicSupport(JdbcTemplate db, ObjectMapper json, PasswordEncoder enc) throws Exception {
        this.db = db;
        this.json = json;
        this.enc = enc;
        try (var in = new ClassPathResource("modules.json").getInputStream()) {
            modules = json.readValue(in, new TypeReference<>() {});
        }
    }

    static final ZoneId CLINIC_TIME_ZONE = ZoneId.of("Asia/Manila");
    static final String INVALID_RECURRING_AMOUNT =
        "Please enter a valid recurring expense amount greater than ₱0.00.";

    BigDecimal dec(Object x) {
        final BigDecimal value;
        try {
            value = new BigDecimal(String.valueOf(x)).stripTrailingZeros();
        } catch (NumberFormatException | ArithmeticException e) {
            throw bad("Enter a valid amount with at most two decimal places");
        }
        if (value.scale() > 2 || (long) value.precision() - value.scale() > 12) {
            throw bad("Enter an amount with up to 12 whole digits and two decimal places");
        }
        return value.setScale(2);
    }

    @Nullable LocalDate localDate(@Nullable Object value) {
        if (value == null) return null;
        if (value instanceof java.sql.Date date) return date.toLocalDate();
        if (value instanceof LocalDate date) return date;
        return LocalDate.parse(value.toString());
    }

    static final class ImportDuplicate extends ResponseStatusException {
        ImportDuplicate(String message) { super(HttpStatus.CONFLICT, message); }
    }

    ImportDuplicate duplicateImport(String message) { return new ImportDuplicate(message); }

    ResponseStatusException importConflict() {
        return duplicateImport(
            "A matching record already exists. Review the source and existing record before entering a distinct transaction.");
    }

    static final String PATIENT_DELETE_PERMISSION = "patient_delete";

    static final String SESSION_VERSION = "sessionVersion";

    RuntimeException bad(String s) {
        return new ResponseStatusException(HttpStatus.BAD_REQUEST, s);
    }

    RuntimeException denied() {
        return new ResponseStatusException(HttpStatus.FORBIDDEN, "Access denied");
    }

    Map<String, Object> row(@NonNull String q, @Nullable Object @Nullable ... args) {
        var l = db.queryForList(q, args);
        if (l.isEmpty()) throw new ResponseStatusException(HttpStatus.NOT_FOUND, "Record not found");
        return l.get(0);
    }

    boolean truth(Object v) {
        return Boolean.TRUE.equals(v) || "1".equals(String.valueOf(v)) || "true".equalsIgnoreCase(String.valueOf(v));
    }

    long id(Object x) {
        try {
            return Long.parseLong(String.valueOf(x));
        } catch (NumberFormatException e) {
            throw bad("Invalid record reference");
        }
    }

    // Resolve the authenticated user from the server-side session.
    Map<String, Object> actor(HttpServletRequest req) {
        var s = req.getSession(false);
        if (s == null || s.getAttribute("uid") == null) throw new ResponseStatusException(HttpStatus.UNAUTHORIZED, "Please sign in");
        var rows = db.queryForList("SELECT id,username,name,role,patient_id,active,clinical_notes_access,session_version,birth_date,sex,mobile,email,address FROM users WHERE id=? AND NOT must_change_password", s.getAttribute("uid"));
        if (rows.isEmpty() || !truth(rows.get(0).get("active"))
            || sessionVersion(rows.get(0).get("session_version")) != sessionVersion(s.getAttribute(SESSION_VERSION))) {
            s.invalidate();
            SecurityContextHolder.clearContext();
            throw new ResponseStatusException(HttpStatus.UNAUTHORIZED, "Your session is no longer valid. Please sign in.");
        }
        var user = new LinkedHashMap<>(rows.get(0));
        user.remove("session_version");
        if ("STAFF".equals(user.get("role"))) {
            user.put("permissions", staffPermissions());
        }
        return user;
    }

    String role(Map<String, Object> a) {
        return a.get("role").toString();
    }

    boolean owner(Map<String, Object> a) {
        return role(a).equals("OWNER");
    }

    boolean patient(Map<String, Object> a) {
        return role(a).equals("PATIENT");
    }

    void log(Map<String, Object> a, String action, String table, Long rid, Object old, Object next) {
        try {
            db.update("INSERT INTO audit_log(actor,action,record_type,record_id,old_value,new_value) VALUES(?,?,?,?,CAST(? AS jsonb),CAST(? AS jsonb))", a.get("username"), action, table, rid, old == null ? null : json.writeValueAsString(old), next == null ? null : json.writeValueAsString(next));
        } catch (JacksonException e) {
            throw new IllegalStateException(e);
        }
    }

    long sessionVersion(Object value) {
        return value instanceof Number number ? number.longValue() : 0;
    }

    String requiredText(Map<String, Object> input, String key, String label) {
        Object value = input.get(key);
        if (!(value instanceof String text) || text.isBlank()) throw bad(label + " is required");
        return text.trim();
    }

    void validatePassword(String password) {
        if (password.length() < 12 || password.getBytes(StandardCharsets.UTF_8).length > 72) {
            throw bad("Use at least 12 characters and at most 72 UTF-8 bytes for the password");
        }
    }

    @SuppressWarnings("unchecked")
    List<Map<String, Object>> fields(String table) {
        if (!modules.containsKey(table)) throw bad("Unknown module");
        return (List<Map<String, Object>>)modules.get(table).get("fields");
    }

    // Staff permissions are saved in PostgreSQL and reloaded for every request.
    Map<String, String> staffPermissions() {
        var permissions = new TreeMap<String, String>();
        for (var entry : db.queryForList("SELECT module, access_level FROM staff_permissions")) {
            String module = Objects.requireNonNull(entry.get("module")).toString();
            if (!PATIENT_DELETE_PERMISSION.equals(module)) {
                permissions.put(module, Objects.requireNonNull(entry.get("access_level")).toString());
            }
        }
        return permissions;
    }

    // Enforce module permissions before reading or changing records.
    void access(String t, Map<String, Object> a, boolean write) {
        fields(t);
        if (owner(a)) return;
        if (patient(a)) {
            if (!Set.of("patients", "services", "appointments", "programs", "exercises", "messages", "bills", "payments").contains(t) || write && !Set.of("appointments", "messages").contains(t)) throw denied();
            return;
        }
        if (!"STAFF".equals(role(a)) || "users".equals(t)) throw denied();
        var permissions = (Map<?, ?>) a.get("permissions");
        Object level = permissions.get(t);
        if (write ? !"edit".equals(level) : !("view".equals(level) || "edit".equals(level))) throw denied();
        if (write && (t.equals("notes") || t.equals("programs")) && !truth(a.get("clinical_notes_access"))) throw denied();
    }

    boolean staffCanRead(Map<String, Object> actor, String module) {
        return "STAFF".equals(role(actor)) && Set.of("view", "edit").contains(
            Objects.toString(((Map<?, ?>) actor.get("permissions")).get(module), "none"));
    }

    // Validate and normalize submitted fields using the shared module metadata.
    Map<String, Object> clean(String t, Map<String, Object> b, boolean create) {
        var out = new LinkedHashMap<String, Object>();
        for (var f : fields(t)) {
            String k = f.get("key").toString();
            String type = f.get("type").toString();
            Object v = b.get(k);
            if (v == null || v.toString().isBlank()) {
                if ((create || b.containsKey(k)) && truth(f.get("required"))) {
                    if (t.equals("recurring") && k.equals("amount")) throw bad(INVALID_RECURRING_AMOUNT);
                    if (t.equals("expenses") && k.equals("amount")) {
                        throw bad("Please enter a valid expense amount greater than ₱0.00.");
                    }
                    throw bad(f.get("label") + " is required");
                }
                if (b.containsKey(k) && !truth(f.get("required")) && !k.equals("password")) out.put(k, null);
                continue;
            }
            if (!(v instanceof String || v instanceof Number || v instanceof Boolean)) throw bad("Invalid " + f.get("label"));
            if (type.equals("ref")) v = id(v);
            if ((t.equals("services") && k.equals("rate")) || (Set.of("income", "expenses", "recurring").contains(t) && k.equals("amount"))) {
                v = v instanceof Number ? dec(v).toPlainString() : v.toString().strip();
                if (!v.toString().matches("[0-9]{1,12}(\\.[0-9]{1,2})?")) {
                    throw bad(t.equals("services") ? "Enter a nonnegative rate with up to two decimal places."
                        : t.equals("expenses") ? "Please enter a valid expense amount greater than ₱0.00."
                            : t.equals("recurring") ? INVALID_RECURRING_AMOUNT
                                : "Enter an amount greater than zero with up to two decimal places.");
                }
            }
            if (type.equals("number")) {
                v = dec(v);
                if (((BigDecimal)v).signum() < 0) throw bad("Amounts and quantities cannot be negative");
            }
            if (type.equals("checkbox")) v = truth(v);
            if (type.equals("date")) {
                try {
                    v = LocalDate.parse(v.toString());
                } catch (Exception e) {
                    throw bad("Invalid date");
                }
                if (k.equals("birth_date") && ((LocalDate)v).isAfter(LocalDate.now(CLINIC_TIME_ZONE))) {
                    throw bad("Birth date cannot be in the future");
                }
            }
            if (type.equals("time")) {
                try {
                    v = LocalTime.parse(v.toString());
                } catch (Exception e) {
                    throw bad("Invalid time");
                }
            }
            if (type.equals("select") && !Arrays.asList(f.get("ref").toString().split(",")).contains(v.toString())) throw bad("Invalid " + k);
            if (type.equals("email") && !v.toString().matches("^[^@\\s]+@[^@\\s]+\\.[^@\\s]+$")) throw bad("Invalid email");
            if (k.equals("mobile") && !v.toString().replaceAll("[ -]", "").matches("(\\+63|0)9[0-9]{9}")) throw bad("Invalid Philippine mobile number");
            if (k.equals("password")) {
                validatePassword(v.toString());
                out.put("password_hash", enc.encode(v.toString()));
            } else if (Set.of("text", "textarea", "email", "select").contains(type)) {
                String value = Set.of("services", "categories", "expenses", "recurring").contains(t)
                    ? v.toString().strip() : v.toString().trim();
                if (!type.equals("textarea") && value.length() > 255) throw bad(f.get("label") + " is too long");
                out.put(k, value);
            } else out.put(k, v);
        }
        return out;
    }

    long insert(String t, Map<String, Object> b) {
        if (b.isEmpty()) throw bad("No values supplied");
        String cols = String.join(",", b.keySet().stream().map((k) -> "\"" + k + "\"").toList());
        String marks = String.join(",", Collections.nCopies(b.size(), "?"));
        var key = new GeneratedKeyHolder();
        db.update((con) -> {
            PreparedStatement s = Objects.requireNonNull(con.prepareStatement(
                "INSERT INTO \"" + t + "\" (" + cols + ") VALUES(" + marks + ")", new String[]{"id"}));
            int i = 1;
            for (Object v : b.values()) s.setObject(i++, v);
            return s;
        }, key);
        return Objects.requireNonNull(key.getKey()).longValue();
    }

    void update(String t, long rid, Map<String, Object> b) {
        if (b.isEmpty()) return;
        var args = new ArrayList<>(b.values());
        args.add(rid);
        db.update("UPDATE \"" + t + "\" SET " + String.join(",", b.keySet().stream().map((k) -> "\"" + k + "\"=?").toList()) + " WHERE id=?", args.toArray(size -> new @Nullable Object[size]));
    }

    Map<String, Object> safe(Map<String, Object> b) {
        var m = new LinkedHashMap<>(b);
        m.remove("password_hash");
        m.remove("failed_attempts");
        m.remove("locked_until");
        m.remove("activation_code_hash");
        m.remove("activation_expires_at");
        m.remove("session_version");
        m.remove("managed_password_reset");
        m.remove("request_hash");
        return m;
    }

    int counted(@NonNull String sql, @Nullable Object @Nullable ... arguments) {
        return Objects.requireNonNull(db.queryForObject(sql, Integer.class, arguments));
    }

    void requireActivePatient(Object patientId) {
        // Hold the reference until commit so creation and archival cannot race.
        if (db.queryForList("SELECT id FROM patients WHERE id=? AND archived_at IS NULL FOR KEY SHARE", patientId).isEmpty()) {
            throw bad("The selected patient was not found or is no longer active");
        }
    }

    void deleteRecord(String table, long recordId, String label) {
        try {
            if (db.update("DELETE FROM " + table + " WHERE id=?", recordId) != 1) {
                throw new ResponseStatusException(HttpStatus.NOT_FOUND, "Record not found");
            }
        } catch (org.springframework.dao.DataIntegrityViolationException e) {
            throw new ResponseStatusException(HttpStatus.CONFLICT,
                "Cannot delete this " + label + " because protected related records exist.", e);
        }
    }
}
