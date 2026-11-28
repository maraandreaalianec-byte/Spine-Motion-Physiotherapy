package ph.spinemotion;

import tools.jackson.core.JacksonException;
import tools.jackson.core.type.TypeReference;
import tools.jackson.databind.ObjectMapper;
import jakarta.servlet.http.*;
import org.springframework.core.io.ClassPathResource;
import org.slf4j.Logger;
import org.slf4j.LoggerFactory;
import org.springframework.dao.DataAccessResourceFailureException;
import org.springframework.http.converter.HttpMessageNotReadableException;
import org.springframework.http.*;
import org.springframework.jdbc.core.*;
import org.springframework.jdbc.support.*;
import org.jspecify.annotations.NonNull;
import org.jspecify.annotations.Nullable;
import org.springframework.security.crypto.password.PasswordEncoder;
import org.springframework.security.web.csrf.CsrfToken;
import org.springframework.security.authentication.UsernamePasswordAuthenticationToken;
import org.springframework.security.core.GrantedAuthority;
import org.springframework.security.core.authority.SimpleGrantedAuthority;
import org.springframework.security.core.context.SecurityContextHolder;
import org.springframework.security.web.context.HttpSessionSecurityContextRepository;
import java.nio.charset.StandardCharsets;
import org.springframework.transaction.annotation.Transactional;
import org.springframework.transaction.support.TransactionTemplate;
import org.springframework.web.bind.annotation.*;
import org.springframework.web.multipart.MultipartFile;
import org.springframework.web.server.ResponseStatusException;
import java.util.*;
import java.math.BigDecimal;
import java.time.*;
import java.sql.PreparedStatement;

@RestController
@RequestMapping("/api")
public class ClinicApi {
    private static final ZoneId CLINIC_TIME_ZONE = ZoneId.of("Asia/Manila");
    private static final String PATIENT_DELETE_PERMISSION = "patient_delete";
    private final JdbcTemplate db;
    private final PasswordEncoder enc;
    private final ObjectMapper json;
    private final TransactionTemplate tx;
    private final HttpSessionSecurityContextRepository sessions;
    private final Map<String, Map<String, Object>> modules;

    public ClinicApi(JdbcTemplate db, PasswordEncoder enc, ObjectMapper json, TransactionTemplate tx, HttpSessionSecurityContextRepository sessions) throws Exception {
        this.db = db;
        this.enc = enc;
        this.json = json;
        this.tx = tx;
        this.sessions = sessions;
        try (var in = new ClassPathResource("modules.json").getInputStream();) {
            modules = json.readValue(in, new TypeReference<>(){
            });
        }
    }

    private RuntimeException bad(String s) {
        return new ResponseStatusException(HttpStatus.BAD_REQUEST, s);
    }

    private RuntimeException denied() {
        return new ResponseStatusException(HttpStatus.FORBIDDEN, "Access denied");
    }

    private Map<String, Object> row(@NonNull String q, @Nullable Object @Nullable ... args) {
        var l = db.queryForList(q, args);
        if (l.isEmpty()) throw new ResponseStatusException(HttpStatus.NOT_FOUND, "Record not found");
        return l.get(0);
    }

    private boolean truth(Object v) {
        return Boolean.TRUE.equals(v) || "1".equals(String.valueOf(v)) || "true".equalsIgnoreCase(String.valueOf(v));
    }

    private long id(Object x) {
        try {
            return Long.parseLong(String.valueOf(x));
        } catch (NumberFormatException e) {
            throw bad("Invalid record reference");
        }
    }

    private BigDecimal dec(Object x) {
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

    // Resolve the authenticated user from the server-side session.
    private Map<String, Object> actor(HttpServletRequest req) {
        var s = req.getSession(false);
        if (s == null || s.getAttribute("uid") == null) throw new ResponseStatusException(HttpStatus.UNAUTHORIZED, "Please sign in");
        var rows = db.queryForList("SELECT id,username,name,role,patient_id,active FROM users WHERE id=?", s.getAttribute("uid"));
        if (rows.isEmpty() || !truth(rows.get(0).get("active"))) {
            s.invalidate();
            SecurityContextHolder.clearContext();
            throw new ResponseStatusException(HttpStatus.UNAUTHORIZED, "Your session is no longer valid. Please sign in.");
        }
        var user = new LinkedHashMap<>(rows.get(0));
        if ("STAFF".equals(user.get("role"))) {
            user.put("permissions", staffPermissions());
        }
        return user;
    }

    private String role(Map<String, Object> a) {
        return a.get("role").toString();
    }

    private boolean owner(Map<String, Object> a) {
        return role(a).equals("OWNER");
    }

    private boolean patient(Map<String, Object> a) {
        return role(a).equals("PATIENT");
    }

    private void log(Map<String, Object> a, String action, String table, Long rid, Object old, Object next) {
        try {
            db.update("INSERT INTO audit_log(actor,action,record_type,record_id,old_value,new_value) VALUES(?,?,?,?,CAST(? AS jsonb),CAST(? AS jsonb))", a.get("username"), action, table, rid, old == null ? null : json.writeValueAsString(old), next == null ? null : json.writeValueAsString(next));
        } catch (JacksonException e) {
            throw new IllegalStateException(e);
        }
    }

    // Public readiness check: no patient information or connection details are returned.
    @GetMapping("/health")
    public ResponseEntity<Map<String, Object>> health() {
        boolean database = false;
        boolean schema = false;
        try {
            database = Integer.valueOf(1).equals(db.queryForObject("SELECT 1", Integer.class));
            if (database) {
                var tables = List.of("users", "patients", "services", "appointments", "notes",
                    "exercises", "programs", "messages", "bills", "payments", "income", "expenses",
                    "categories", "recurring", "reminders", "alerts", "audit_log", "staff_permissions",
                    "expense_receipts", "appointment_reminder_deliveries");
                schema = Boolean.TRUE.equals(db.queryForObject(
                    "SELECT current_schema() = 'spine_motion' AND to_regnamespace('spine_motion') IS NOT NULL",
                    Boolean.class));
                for (String table : tables) {
                    if (!schema) break;
                    schema = Boolean.TRUE.equals(db.queryForObject(
                        "SELECT to_regclass(?) IS NOT NULL AND has_table_privilege(to_regclass(?), 'SELECT')",
                        Boolean.class, "spine_motion." + table, "spine_motion." + table));
                }
            }
        } catch (org.springframework.dao.DataAccessException ex) {
            schema = false;
            LoggerFactory.getLogger(ClinicApi.class).warn("Readiness query failed: {}", ex.getClass().getSimpleName());
        }
        boolean ready = database && schema;
        return ResponseEntity.status(ready ? HttpStatus.OK : HttpStatus.SERVICE_UNAVAILABLE)
            .body(Map.of("backend", true, "database", database, "schema", schema, "ready", ready));
    }

    @GetMapping("/csrf")
    public Map<String, String> csrf(CsrfToken token) {
        return Map.<String, String>of("token", token.getToken());
    }

    private Map<String, Object> authenticate(String username, Object rawPassword, String invalidMessage) {
        if (rawPassword == null || rawPassword.toString().getBytes(StandardCharsets.UTF_8).length > 72) {
            throw new ResponseStatusException(HttpStatus.UNAUTHORIZED, invalidMessage);
        }
        var rows = db.queryForList("SELECT * FROM users WHERE username=?", username.trim());
        if (rows.isEmpty()) throw new ResponseStatusException(HttpStatus.UNAUTHORIZED, invalidMessage);
        var u = rows.get(0);
        var lock = u.get("locked_until");
        if (lock != null && counted("SELECT COUNT(*) FROM users WHERE id=? AND locked_until>NOW()", u.get("id")) > 0) {
            throw new ResponseStatusException(HttpStatus.TOO_MANY_REQUESTS, "Account temporarily locked");
        }
        if (lock != null) {
            db.update("UPDATE users SET failed_attempts=0,locked_until=NULL WHERE id=? AND locked_until<=NOW()", u.get("id"));
        }
        var passwordHash = u.get("password_hash");
        if (!truth(u.get("active")) || passwordHash == null || !enc.matches(String.valueOf(rawPassword), passwordHash.toString())) {
            db.update("UPDATE users SET failed_attempts=failed_attempts+1, locked_until=CASE WHEN failed_attempts+1>=5 THEN CURRENT_TIMESTAMP + INTERVAL '15 minutes' ELSE locked_until END WHERE id=?", u.get("id"));
            log(u, "LOGIN_FAILED", "users", id(u.get("id")), null, null);
            throw new ResponseStatusException(HttpStatus.UNAUTHORIZED, invalidMessage);
        }
        return u;
    }

    // Rotate the session on authentication and explicitly persist Spring Security's context.
    private Map<String, Object> startSession(HttpServletRequest req, @NonNull HttpServletResponse response, Object uid) {
        var previous = req.getSession(false);
        if (previous != null) previous.invalidate();
        req.getSession(true).setAttribute("uid", uid);
        var user = actor(req);
        var authentication = UsernamePasswordAuthenticationToken.authenticated(
            Objects.requireNonNull(user.get("username")), null,
            Objects.requireNonNull(List.<GrantedAuthority>of(new SimpleGrantedAuthority("ROLE_" + role(user)))));
        var context = SecurityContextHolder.createEmptyContext();
        context.setAuthentication(authentication);
        SecurityContextHolder.setContext(context);
        sessions.saveContext(context, req, response);
        return user;
    }

    private String requiredText(Map<String, Object> input, String key, String label) {
        Object value = input.get(key);
        if (!(value instanceof String text) || text.isBlank()) throw bad(label + " is required");
        return text.trim();
    }

    private void validatePassword(String password) {
        if (password.length() < 12 || password.getBytes(StandardCharsets.UTF_8).length > 72) {
            throw bad("Use at least 12 characters and at most 72 UTF-8 bytes for the password");
        }
    }

    @PostMapping("/login")
    public ResponseEntity<?> login(@RequestBody
    Map<String, Object> b, HttpServletRequest req, @NonNull HttpServletResponse response) {
        var u = authenticate(String.valueOf(b.getOrDefault("username", "")), b.get("password"), "Invalid username or password");
        String portal = String.valueOf(b.getOrDefault("portal", ""));
        boolean patientAccount = "PATIENT".equals(String.valueOf(u.get("role")));
        if ((!portal.equals("patient") && !portal.equals("clinic")) || (portal.equals("patient") != patientAccount)) {
            log(u, "LOGIN_PORTAL_MISMATCH", "users", id(u.get("id")), null, null);
            return ResponseEntity.status(403).body(Map.of("message", "This account belongs to a different portal. Change account type and try again."));
        }
        db.update("UPDATE users SET failed_attempts=0,locked_until=NULL WHERE id=?", u.get("id"));
        log(u, "LOGIN", "users", id(u.get("id")), null, null);
        return ResponseEntity.ok(startSession(req, response, u.get("id")));
    }

    @PostMapping("/register")
    public ResponseEntity<?> register(@RequestBody
    Map<String, Object> b, HttpServletRequest req, @NonNull HttpServletResponse response) {
        String portal = String.valueOf(b.getOrDefault("portal", ""));
        if (!portal.equals("patient") && !portal.equals("clinic")) throw bad("Choose a valid portal");
        String username = requiredText(b, "username", "Username");
        if (username.length() > 255) throw bad("Username is too long");
        if (!(b.get("password") instanceof String password)) throw bad("Password is required");
        validatePassword(password);
        if (!password.equals(b.get("confirmPassword"))) throw bad("Passwords do not match");
        if (counted("SELECT COUNT(*) FROM users WHERE username=?", username) > 0) {
            return ResponseEntity.status(409).body(Map.of("message", "Username is already taken"));
        }

        var user = new LinkedHashMap<String, Object>();
        user.put("username", username);
        user.put("active", true);
        user.put("password_hash", enc.encode(password));

        Map<String, Object> patientData = null;
        Map<String, Object> auditActor;
        if (portal.equals("patient")) {
            var patientInput = new LinkedHashMap<>(b);
            patientInput.put("consent_date", LocalDate.now(CLINIC_TIME_ZONE).toString());
            patientData = clean("patients", patientInput, true);
            if (!truth(patientData.get("consent"))) throw bad("Privacy consent is required");
            patientData.put("name", requiredText(b, "name", "Full name"));
            patientData.put("condition_name", requiredText(b, "condition_name", "Condition / reason for visit"));
            user.put("name", patientData.get("name"));
            user.put("role", "PATIENT");
            auditActor = Map.of("username", username);
        } else {
            String ownerUsername = String.valueOf(b.getOrDefault("ownerUsername", "")).trim();
            Object ownerPassword = b.get("ownerPassword");
            if (ownerUsername.isBlank() || ownerPassword == null || ownerPassword.toString().isEmpty()) throw bad("Clinic owner credentials are required");
            var ownerUser = authenticate(ownerUsername, ownerPassword, "Invalid clinic owner credentials");
            if (!owner(ownerUser)) {
                log(ownerUser, "REGISTER_UNAUTHORIZED", "users", id(ownerUser.get("id")), null, null);
                throw new ResponseStatusException(HttpStatus.FORBIDDEN, "Only an active clinic owner can authorize new staff accounts");
            }
            db.update("UPDATE users SET failed_attempts=0,locked_until=NULL WHERE id=?", ownerUser.get("id"));
            String name = requiredText(b, "name", "Full name");
            user.put("name", name);
            user.put("role", "STAFF");
            auditActor = ownerUser;
        }

        final var finalPatientData = patientData;
        final var finalAuditActor = auditActor;
        Long uid = tx.execute(status -> {
            if (finalPatientData != null) {
                long pid = insert("patients", finalPatientData);
                user.put("patient_id", pid);
                log(finalAuditActor, "REGISTER_PATIENT", "patients", pid, null, safe(finalPatientData));
            }
            long newUid = insert("users", user);
            log(finalAuditActor, "REGISTER", "users", newUid, null, safe(user));
            log(Map.of("username", username), "LOGIN", "users", newUid, null, null);
            return newUid;
        });
        return ResponseEntity.ok(startSession(req, response, uid));
    }

    @GetMapping("/me")
    public Map<String, Object> me(HttpServletRequest r) {
        return actor(r);
    }

    @PostMapping("/logout")
    public Map<String, Boolean> logout(HttpServletRequest r) {
        if (r.getSession(false) != null) r.getSession(false).invalidate();
        SecurityContextHolder.clearContext();
        return Map.of("ok", true);
    }

    @PostMapping("/password")
    @Transactional
    public Map<String, Boolean> password(@RequestBody
    Map<String, String> b, HttpServletRequest r) {
        var a = actor(r);
        var u = row("SELECT password_hash FROM users WHERE id=? FOR UPDATE", a.get("id"));
        String current = b.get("current");
        if (current == null || current.getBytes(StandardCharsets.UTF_8).length > 72
            || !enc.matches(current, String.valueOf(u.get("password_hash")))) throw bad("Current password is incorrect");
        String p = b.get("password");
        if (p == null) throw bad("Password is required");
        validatePassword(p);
        db.update("UPDATE users SET password_hash=? WHERE id=?", enc.encode(p), a.get("id"));
        log(a, "PASSWORD_CHANGED", "users", id(a.get("id")), null, null);
        return Map.of("ok", true);
    }

    @SuppressWarnings("unchecked")
    private List<Map<String, Object>> fields(String table) {
        if (!modules.containsKey(table)) throw bad("Unknown module");
        return (List<Map<String, Object>>)modules.get(table).get("fields");
    }

    // Staff permissions are saved in PostgreSQL and reloaded for every request.
    // Account management and audit history are restricted to the owner.
    private Map<String, String> staffPermissions() {
        var permissions = new TreeMap<String, String>();
        for (var entry : db.queryForList("SELECT module, access_level FROM staff_permissions")) {
            String module = Objects.requireNonNull(entry.get("module")).toString();
            if (!PATIENT_DELETE_PERMISSION.equals(module)) {
                permissions.put(module, Objects.requireNonNull(entry.get("access_level")).toString());
            }
        }
        return permissions;
    }

    @GetMapping("/permissions/staff")
    public Map<String, String> getStaffPermissions(HttpServletRequest request) {
        if (!owner(actor(request))) throw denied();
        return staffPermissions();
    }

    @PutMapping("/permissions/staff")
    @Transactional
    public Map<String, String> saveStaffPermissions(@RequestBody Map<String, String> proposed,
                                                    HttpServletRequest request) {
        var currentUser = actor(request);
        if (!owner(currentUser)) throw denied();
        // Accept the old field from a previously opened permissions form without changing its stored value.
        proposed = new TreeMap<>(proposed);
        proposed.remove(PATIENT_DELETE_PERMISSION);
        var previous = staffPermissions();
        if (!proposed.keySet().equals(previous.keySet())) throw bad("Supply all staff module permissions");
        for (var entry : proposed.entrySet()) {
            if (entry.getValue() == null || !Set.of("none", "view", "edit").contains(entry.getValue())) {
                throw bad("Invalid permission for " + entry.getKey());
            }
            // Require explicitly permitted reference records; never grant access silently.
            if (!"none".equals(entry.getValue())) {
                for (var field : fields(entry.getKey())) {
                    if ("ref".equals(field.get("type")) &&
                        "none".equals(proposed.get(field.get("ref").toString()))) {
                        throw bad(entry.getKey() + " requires view access to " + field.get("ref"));
                    }
                }
            }
        }
        for (var entry : proposed.entrySet()) {
            db.update("UPDATE staff_permissions SET access_level=? WHERE module=?", entry.getValue(), entry.getKey());
        }
        log(currentUser, "UPDATE_PERMISSIONS", "staff_permissions", null, previous, proposed);
        return staffPermissions();
    }

    // Enforce module permissions before reading or changing records.
    private void access(String t, Map<String, Object> a, boolean write) {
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
    }

    @NonNull
    private String select(String t) {
        return switch (t) {
        case "users" -> "SELECT id,username,name,role,patient_id,active,created_at FROM users";
        case "appointments" -> "SELECT a.*,s.name AS service_name FROM appointments a JOIN services s ON s.id=a.service_id";
        case "expenses" -> "SELECT e.*, EXISTS(SELECT 1 FROM expense_receipts r WHERE r.expense_id=e.id) AS has_receipt FROM expenses e";
        case "messages" -> messageSelect();
        case "bills" -> "SELECT b.*,COALESCE((SELECT SUM(p.amount) FROM payments p WHERE p.bill_id=b.id),0) AS paid,b.amount-COALESCE((SELECT SUM(p.amount) FROM payments p WHERE p.bill_id=b.id),0) AS balance,CASE WHEN b.amount<=COALESCE((SELECT SUM(p.amount) FROM payments p WHERE p.bill_id=b.id),0) THEN \'Paid\' WHEN b.due_date<CURRENT_DATE THEN \'Overdue\' WHEN EXISTS(SELECT 1 FROM payments p WHERE p.bill_id=b.id) THEN \'Partially paid\' ELSE \'Unpaid\' END AS status FROM bills b";
        default -> "SELECT * FROM \"" + t + "\"";
        };
    }

    private String messageSelect() {
        return """
            SELECT m.id,m.patient_id,m.message,m.sender,
                   m.created_at AT TIME ZONE 'UTC' AS created_at,
                   m.delivered_at,m.seen_at,
                   CASE WHEN (SELECT role FROM users WHERE username=m.sender)='PATIENT'
                        THEN 'PATIENT' ELSE 'CLINIC' END AS sender_side
            FROM messages m
            """;
    }

    private List<Map<String, Object>> list(String t, Map<String, Object> a) {
        access(t, a, false);
        if (t.equals("income") && (owner(a) || Set.of("view", "edit").contains(
                Objects.toString(((Map<?, ?>) a.get("permissions")).get("services"), "none")))) {
            return db.queryForList("""
                SELECT i.*, s.name AS service_name FROM income i
                LEFT JOIN payments p ON p.id=i.payment_id
                LEFT JOIN bills b ON b.id=p.bill_id
                LEFT JOIN appointments a ON a.id=b.appointment_id
                LEFT JOIN services s ON s.id=a.service_id
                ORDER BY i.id DESC
                """);
        }
        String q = select(t);
        if (patient(a)) {
            Object pid = a.get("patient_id");
            return switch (t) {
            case "patients" -> db.queryForList(q + " WHERE id=?", pid);
            case "appointments" -> db.queryForList(q + " WHERE a.patient_id=? ORDER BY a.id DESC", pid);
            case "programs", "messages" -> db.queryForList(q + " WHERE patient_id=? ORDER BY id DESC", pid);
            case "bills" -> db.queryForList(q + " WHERE b.patient_id=? ORDER BY b.id DESC", pid);
            case "payments" -> db.queryForList(q + " WHERE bill_id IN(SELECT id FROM bills WHERE patient_id=?) ORDER BY id DESC", pid);
            case "exercises" -> db.queryForList(q + " WHERE id IN(SELECT exercise_id FROM programs WHERE patient_id=?)", pid);
            case "services" -> db.queryForList(q);
            default -> throw denied();
            };
        }
        if (t.equals("patients")) return db.queryForList(q + " WHERE archived_at IS NULL ORDER BY id DESC");
        return db.queryForList(q + (t.equals("appointments") ? " ORDER BY a.id DESC" : " ORDER BY id DESC"));
    }

    @GetMapping("/records/{t}")
    public List<Map<String, Object>> records(@PathVariable
    String t, HttpServletRequest r) {
        var a = actor(r);
        var result = list(t, a);
        log(a, "READ", t, null, null, null);
        return result;
    }

    @GetMapping("/messages/sync")
    public List<Map<String, Object>> syncMessages(@RequestParam(name = "patient_id", required = false) Long patientId,
            HttpServletRequest request) {
        var a = actor(request);
        access("messages", a, false);
        long conversationPatientId;
        if (patient(a)) {
            conversationPatientId = id(a.get("patient_id"));
        } else if (patientId == null) {
            throw bad("Select a patient conversation.");
        } else {
            conversationPatientId = patientId;
        }
        return db.queryForList(messageSelect() + " WHERE m.patient_id=? ORDER BY m.id",
            conversationPatientId);
    }

    @PostMapping("/messages/delivered")
    @Transactional
    public Map<String, Integer> markMessagesDelivered(@RequestBody Map<String, Object> body,
            HttpServletRequest request) {
        return acknowledgeMessages(body, request, false);
    }

    @PostMapping("/messages/seen")
    @Transactional
    public Map<String, Integer> markMessagesSeen(@RequestBody Map<String, Object> body,
            HttpServletRequest request) {
        return acknowledgeMessages(body, request, true);
    }

    private Map<String, Integer> acknowledgeMessages(Map<String, Object> body,
            HttpServletRequest request, boolean seen) {
        var a = actor(request);
        access("messages", a, false);
        Object rawIds = body.get("message_ids");
        if (!(rawIds instanceof List<?> suppliedIds) || suppliedIds.size() > 100) {
            throw bad("Provide up to 100 message IDs.");
        }
        var messageIds = suppliedIds.stream().map(this::id).distinct().toList();
        if (messageIds.isEmpty()) return Map.of("updated", 0);

        String placeholders = String.join(",", Collections.nCopies(messageIds.size(), "?"));
        String statusUpdate = seen
            ? "SET delivered_at=COALESCE(m.delivered_at,CURRENT_TIMESTAMP),seen_at=COALESCE(m.seen_at,CURRENT_TIMESTAMP) "
            : "SET delivered_at=COALESCE(m.delivered_at,CURRENT_TIMESTAMP) ";
        String recipientSide = patient(a) ? "CLINIC" : "PATIENT";
        String patientConstraint = patient(a) ? " AND m.patient_id=?" : "";
        String unacknowledged = seen
            ? " AND (m.delivered_at IS NULL OR m.seen_at IS NULL)"
            : " AND m.delivered_at IS NULL";
        String sql = "UPDATE messages m " + statusUpdate
            + "WHERE m.id IN (" + placeholders + ") "
            + "AND CASE WHEN (SELECT role FROM users WHERE username=m.sender)='PATIENT' "
            + "THEN 'PATIENT' ELSE 'CLINIC' END=?"
            + patientConstraint + unacknowledged;
        var arguments = new ArrayList<Object>(messageIds);
        arguments.add(recipientSide);
        if (patient(a)) arguments.add(a.get("patient_id"));
        return Map.of("updated", db.update(sql, arguments.toArray()));
    }

    @GetMapping("/records/patients/archived-references")
    public List<Map<String, Object>> archivedPatientReferences(HttpServletRequest request) {
        var a = actor(request);
        if (patient(a)) throw denied();
        access("patients", a, false);
        return db.queryForList("SELECT id,name,archived_at FROM patients WHERE archived_at IS NOT NULL ORDER BY id DESC");
    }

    @GetMapping("/records/patients/{patientId}/removal-preview")
    @Transactional(readOnly = true)
    public Map<String, String> previewPatientRemoval(@PathVariable long patientId, HttpServletRequest request) {
        var a = actor(request);
        if (patient(a)) throw denied();
        access("patients", a, false);
        var record = row("SELECT * FROM \"patients\" WHERE id=?", patientId);
        var accounts = db.queryForList("SELECT id,role FROM users WHERE patient_id=?", patientId);
        return Map.of("action", patientRemovalAction(patientId, record, accounts));
    }

    // Validate and normalize submitted fields using the shared module metadata.
    private Map<String, Object> clean(String t, Map<String, Object> b, boolean create) {
        var out = new LinkedHashMap<String, Object>();
        for (var f : fields(t)) {
            String k = f.get("key").toString();
            String type = f.get("type").toString();
            Object v = b.get(k);
            if (v == null || v.toString().isBlank()) {
                if ((create || b.containsKey(k)) && truth(f.get("required"))) throw bad(f.get("label") + " is required");
                if (b.containsKey(k) && !truth(f.get("required")) && !k.equals("password")) out.put(k, null);
                continue;
            }
            if (!(v instanceof String || v instanceof Number || v instanceof Boolean)) throw bad("Invalid " + f.get("label"));
            if (type.equals("ref")) v = id(v);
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
                String value = v.toString().trim();
                if (!type.equals("textarea") && value.length() > 255) throw bad(f.get("label") + " is too long");
                out.put(k, value);
            } else out.put(k, v);
        }
        return out;
    }

    private long insert(String t, Map<String, Object> b) {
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

    private void update(String t, long rid, Map<String, Object> b) {
        if (b.isEmpty()) return;
        var args = new ArrayList<>(b.values());
        args.add(rid);
        db.update("UPDATE \"" + t + "\" SET " + String.join(",", b.keySet().stream().map((k) -> "\"" + k + "\"=?").toList()) + " WHERE id=?", args.toArray(@Nullable Object[]::new));
    }

    private Map<String, Object> safe(Map<String, Object> b) {
        var m = new LinkedHashMap<>(b);
        m.remove("password_hash");
        m.remove("failed_attempts");
        m.remove("locked_until");
        return m;
    }

    private void validateClinicAppointmentTime(Object dateValue, Object timeValue) {
        LocalDate date = LocalDate.parse(String.valueOf(dateValue));
        LocalTime time = LocalTime.parse(String.valueOf(timeValue));
        DayOfWeek day = date.atStartOfDay(CLINIC_TIME_ZONE).getDayOfWeek();
        if (day == DayOfWeek.SUNDAY) throw bad("Clinic is closed on Sundays.");

        int openingMinute = day == DayOfWeek.SATURDAY ? 9 * 60 : 18 * 60;
        int closingMinute = day == DayOfWeek.SATURDAY ? 18 * 60 : 20 * 60;
        int appointmentMinute = time.getHour() * 60 + time.getMinute();
        if (appointmentMinute < openingMinute || appointmentMinute >= closingMinute
            || time.getMinute() % 30 != 0 || time.getSecond() != 0 || time.getNano() != 0) {
            throw bad("Choose an appointment time during clinic hours at a 30-minute interval.");
        }
    }

    private void validateMeetingLink(Object value) {
        if (value == null || value.toString().isBlank()) return;
        try {
            var uri = new java.net.URI(value.toString().trim());
            String scheme = uri.getScheme();
            if (scheme == null || !(scheme.equalsIgnoreCase("http") || scheme.equalsIgnoreCase("https")) || uri.getHost() == null) {
                throw bad("Meeting link must be a valid HTTP or HTTPS URL.");
            }
        } catch (java.net.URISyntaxException e) {
            throw bad("Meeting link must be a valid HTTP or HTTPS URL.");
        }
    }

    private void checkAppointment(Map<String, Object> b, Long ignore) {
        requireOnlineMeetingLink(b);
        if (!Set.of("Pending", "Scheduled", "Completed").contains(String.valueOf(b.get("status")))) return;
        // Serialize competing writes even when the slot has no appointment row to lock.
        db.queryForList("SELECT pg_advisory_xact_lock(hashtext('spine_motion.appointments'), "
            + "hashtext(CAST(CAST(? AS date) AS text) || 'T' || CAST(CAST(? AS time) AS text)))",
            b.get("visit_date"), b.get("visit_time"));
        if (counted("SELECT COUNT(*) FROM appointments WHERE visit_date=? AND visit_time=? AND status IN('Scheduled','Completed') AND id<>?",
            b.get("visit_date"), b.get("visit_time"), ignore == null ? -1L : ignore) > 0) throw bad("The selected time slot is already taken");
    }

    private void requireOnlineMeetingLink(Map<String, Object> b) {
        if ("Online".equals(b.get("visit_type")) && "Scheduled".equals(b.get("status")) && (b.get("meeting_link") == null || b.get("meeting_link").toString().isBlank())) throw bad("Add the online consultation link");
    }

    private int counted(@NonNull String sql, @Nullable Object @Nullable ... arguments) {
        return Objects.requireNonNull(db.queryForObject(sql, Integer.class, arguments));
    }

    private void validateAppointmentService(Object serviceId) {
        var matches = db.queryForList("SELECT id,name FROM services WHERE id=?", serviceId);
        if (matches.isEmpty()) throw bad("Choose a service configured in Services and rates");
        String name = String.valueOf(matches.get(0).get("name")).trim();
        int duplicateCount = counted("SELECT COUNT(*) FROM services WHERE LOWER(BTRIM(name))=LOWER(BTRIM(?))", name);
        if (duplicateCount > 1) {
            throw new ResponseStatusException(HttpStatus.CONFLICT,
                "Duplicate service records exist in Services and rates");
        }
    }

    private void requireActivePatient(Object patientId) {
        // Hold the reference until commit so creation and archival cannot race.
        if (db.queryForList("SELECT id FROM patients WHERE id=? AND archived_at IS NULL FOR KEY SHARE", patientId).isEmpty()) {
            throw bad("The selected patient was not found or is no longer active");
        }
    }

    private void ensureUniqueServiceName(Map<String, Object> values, Long ignoreId) {
        if (!values.containsKey("name") || values.get("name") == null) return;
        db.queryForList("SELECT pg_advisory_xact_lock(hashtext('spine_motion.services'), hashtext(LOWER(BTRIM(?))))",
            values.get("name"));
        int count = counted(
            "SELECT COUNT(*) FROM services WHERE LOWER(BTRIM(name))=LOWER(BTRIM(?)) AND id<>?",
            values.get("name"), ignoreId == null ? -1L : ignoreId);
        if (count > 0) {
            throw new ResponseStatusException(HttpStatus.CONFLICT,
                "A service with this name already exists");
        }
    }

    @PostMapping(path = "/records/expenses", consumes = MediaType.MULTIPART_FORM_DATA_VALUE)
    @Transactional(rollbackFor = java.io.IOException.class)
    public Map<String, Object> createExpenseWithReceipt(@RequestPart("record") Map<String, Object> record,
            @RequestPart("receipt") MultipartFile receipt, HttpServletRequest request) throws java.io.IOException {
        var a = actor(request);
        access("expenses", a, true);
        var values = expenseReceiptValues(record, receipt);
        var created = create("expenses", values, request);
        saveExpenseReceipt(a, id(created.get("id")), (String) values.get("receipt_name"), receipt);
        return created;
    }

    @PutMapping(path = "/records/expenses/{expenseId}", consumes = MediaType.MULTIPART_FORM_DATA_VALUE)
    @Transactional(rollbackFor = java.io.IOException.class)
    public Map<String, Boolean> editExpenseWithReceipt(@PathVariable long expenseId,
            @RequestPart("record") Map<String, Object> record,
            @RequestPart("receipt") MultipartFile receipt, HttpServletRequest request) throws java.io.IOException {
        var a = actor(request);
        access("expenses", a, true);
        var values = expenseReceiptValues(record, receipt);
        var result = edit("expenses", expenseId, values, request);
        saveExpenseReceipt(a, expenseId, (String) values.get("receipt_name"), receipt);
        return result;
    }

    private Map<String, Object> expenseReceiptValues(Map<String, Object> record, MultipartFile receipt) {
        if (receipt.isEmpty() || receipt.getSize() > 5 * 1024 * 1024) {
            throw bad("Choose a receipt file up to 5 MB");
        }
        String name = Objects.toString(receipt.getOriginalFilename(), "").replace('\\', '/');
        name = name.substring(name.lastIndexOf('/') + 1).replaceAll("[\\p{Cntrl}]", "").trim();
        if (name.isBlank() || name.length() > 255) throw bad("Enter a valid receipt filename");
        var values = new LinkedHashMap<>(record);
        values.put("receipt_name", name);
        return values;
    }

    private void saveExpenseReceipt(Map<String, Object> actor, long expenseId, String name, MultipartFile receipt)
            throws java.io.IOException {
        db.update("""
            INSERT INTO expense_receipts(expense_id,file_name,content) VALUES (?,?,?)
            ON CONFLICT(expense_id) DO UPDATE SET file_name=EXCLUDED.file_name, content=EXCLUDED.content
            """, expenseId, name, receipt.getBytes());
        log(actor, "ATTACH", "expenses", expenseId, null, Map.of("receipt_name", name));
    }

    @GetMapping("/records/expenses/{expenseId}/receipt")
    public ResponseEntity<byte[]> expenseReceipt(@PathVariable long expenseId, HttpServletRequest request) {
        var a = actor(request);
        access("expenses", a, false);
        var receipt = row("SELECT file_name,content FROM expense_receipts WHERE expense_id=?", expenseId);
        log(a, "READ_RECEIPT", "expenses", expenseId, null, null);
        return ResponseEntity.ok()
            .contentType(Objects.requireNonNull(MediaType.APPLICATION_OCTET_STREAM))
            .cacheControl(CacheControl.noStore())
            .header(HttpHeaders.CONTENT_DISPOSITION, ContentDisposition.attachment()
                .filename((String)receipt.get("file_name"), StandardCharsets.UTF_8).build().toString())
            .body((byte[])receipt.get("content"));
    }

    @GetMapping("/reminders/deliveries")
    public List<Map<String, Object>> reminderDeliveries(HttpServletRequest request) {
        if (!owner(actor(request))) throw denied();
        return db.queryForList("""
            SELECT id, appointment_id, scheduled_for, status, detail, attempted_at
            FROM appointment_reminder_deliveries ORDER BY scheduled_for DESC, id DESC LIMIT 250
            """);
    }

    @PostMapping("/reminders/deliveries/{deliveryId}/retry")
    @Transactional
    public Map<String, Boolean> retryReminder(@PathVariable long deliveryId, HttpServletRequest request) {
        var a = actor(request);
        if (!owner(a)) throw denied();
        int updated = db.update("""
            UPDATE appointment_reminder_deliveries d SET status='Queued',detail=NULL
            FROM appointments a, reminders r
            WHERE d.id=? AND d.status='Failed' AND a.id=d.appointment_id AND r.id=d.reminder_id
              AND r.channel='Email' AND a.status='Scheduled' AND CURRENT_TIMESTAMP < d.scheduled_for
              AND d.scheduled_for=(a.visit_date + a.visit_time) AT TIME ZONE 'Asia/Manila'
            """, deliveryId);
        if (updated == 0) throw bad("Only failed reminders for upcoming appointments can be retried");
        log(a, "RETRY_REMINDER", "appointment_reminder_deliveries", deliveryId, null, null);
        return Map.of("ok", true);
    }

    @PostMapping("/records/{t}")
    @Transactional
    public Map<String, Object> create(@PathVariable
    String t, @RequestBody
    Map<String, Object> b, HttpServletRequest r) {
        var a = actor(r);
        access(t, a, true);
        b = new LinkedHashMap<>(b);
        if (patient(a)) {
            b.put("patient_id", a.get("patient_id"));
            if (t.equals("appointments")) {
                b.put("status", "Pending");
                b.remove("meeting_link");
            }
        }
        var v = clean(t, b, true);
        if (t.equals("services")) ensureUniqueServiceName(v, null);
        if (t.equals("patients") && !truth(v.get("consent"))) throw bad("Privacy consent is required");
        // Billing follows the existing appointment link, including when that patient is archived.
        if (v.get("patient_id") != null && !t.equals("bills") && (!t.equals("users") || "PATIENT".equals(v.get("role")))) {
            requireActivePatient(v.get("patient_id"));
        }
        if (t.equals("appointments")) {
            if (v.get("status") instanceof String status && Set.of("Cancelled", "No-show").contains(status)
                && Objects.toString(v.get("reason"), "").isBlank()) throw bad("Enter the reason for changing the appointment");
            if ("In clinic".equals(v.get("visit_type"))) v.put("meeting_link", null);
            else validateMeetingLink(v.get("meeting_link"));
            validateAppointmentService(v.get("service_id"));
            validateClinicAppointmentTime(v.get("visit_date"), v.get("visit_time"));
            if (patient(a) && LocalDate.parse(v.get("visit_date").toString()).isBefore(LocalDate.now(CLINIC_TIME_ZONE))) throw bad("Choose today or a later date");
            checkAppointment(v, null);
        }
        if (t.equals("messages")) v.put("sender", a.get("username"));
        if (t.equals("users")) {
            if (!v.containsKey("password_hash")) throw bad("Set an initial password");
            if ("PATIENT".equals(v.get("role")) && v.get("patient_id") == null) throw bad("Link the patient account");
            if (!"PATIENT".equals(v.get("role"))) v.put("patient_id", null);
            v.putIfAbsent("active", true);
        }
        if (t.equals("bills")) {
            var ap = row("SELECT a.*,s.rate FROM appointments a JOIN services s ON s.id=a.service_id WHERE a.id=? FOR UPDATE", v.get("appointment_id"));
            if (!"Completed".equals(ap.get("status"))) throw bad("Only completed appointments can be billed");
            var discount = dec(v.get("discount") == null ? 0 : v.get("discount"));
            var amount = dec(ap.get("rate")).subtract(discount);
            if (amount.signum() < 0) throw bad("Discount exceeds service rate");
            v.put("patient_id", ap.get("patient_id"));
            v.put("amount", amount);
        }
        if (t.equals("payments")) {
            var bill = row("SELECT * FROM bills WHERE id=? FOR UPDATE", v.get("bill_id"));
            var paid = Objects.requireNonNull(db.queryForObject("SELECT COALESCE(SUM(amount),0) FROM payments WHERE bill_id=?", BigDecimal.class, bill.get("id")));
            var amount = dec(v.get("amount"));
            if (amount.signum() <= 0 || amount.compareTo(dec(bill.get("amount")).subtract(paid)) > 0) throw bad("Payment must be positive and cannot exceed the balance");
        }
        if (Set.of("income", "expenses", "recurring").contains(t) && dec(v.get("amount")).signum() <= 0) throw bad("Amount must be positive");
        if (t.equals("reminders") && dec(v.get("minutes_before")).signum() <= 0) throw bad("Reminder timing must be positive");
        long rid = insert(t, v);
        if (t.equals("payments")) {
            var income = new LinkedHashMap<String, Object>();
            income.put("description", "Payment for bill " + v.get("bill_id"));
            income.put("amount", v.get("amount"));
            income.put("transaction_date", v.get("payment_date"));
            income.put("source", v.get("method"));
            income.put("payment_id", rid);
            long incomeId = insert("income", income);
            log(a, "CREATE", "income", incomeId, null, income);
        }
        log(a, "CREATE", t, rid, null, safe(v));
        return Map.of("id", rid);
    }

    @PostMapping("/appointments/{appointmentId}/cancel")
    @Transactional
    public Map<String, Object> cancelPatientAppointment(@PathVariable long appointmentId, HttpServletRequest request) {
        var a = actor(request);
        if (!patient(a)) throw denied();

        var appointment = row("SELECT * FROM \"appointments\" WHERE id=? FOR UPDATE", appointmentId);
        if (!Objects.equals(String.valueOf(a.get("patient_id")), String.valueOf(appointment.get("patient_id")))) {
            throw denied();
        }
        if (!"Pending".equals(appointment.get("status"))) {
            throw new ResponseStatusException(HttpStatus.CONFLICT, "Only pending appointment requests can be cancelled.");
        }

        String oldReason = Objects.toString(appointment.get("reason"), "").trim();
        String cancellationReason = oldReason.isBlank()
            ? "Cancelled by patient"
            : oldReason + "\nCancelled by patient";
        int updated = db.update("""
            UPDATE appointments SET status='Cancelled',reason=?
            WHERE id=? AND patient_id=? AND status='Pending'
            """, cancellationReason, appointmentId, a.get("patient_id"));
        if (updated != 1) {
            throw new ResponseStatusException(HttpStatus.CONFLICT, "This appointment request is no longer pending.");
        }

        var cancelled = new LinkedHashMap<>(appointment);
        cancelled.put("status", "Cancelled");
        cancelled.put("reason", cancellationReason);
        log(a, "CANCEL", "appointments", appointmentId, safe(appointment), safe(cancelled));
        return Map.of("ok", true, "status", "Cancelled");
    }

    @PutMapping("/records/{t}/{rid}")
    @Transactional
    public Map<String, Boolean> edit(@PathVariable
    String t, @PathVariable
    long rid, @RequestBody
    Map<String, Object> b, HttpServletRequest r) {
        var a = actor(r);
        access(t, a, true);
        if (patient(a) || Set.of("payments", "bills", "messages").contains(t)) throw denied();
        var old = row("SELECT * FROM \"" + t + "\" WHERE id=? FOR UPDATE", rid);
        if (t.equals("patients") && old.get("archived_at") != null) {
            throw new ResponseStatusException(HttpStatus.NOT_FOUND, "Active patient record not found");
        }
        if (t.equals("appointments") && "Cancelled".equals(old.get("status"))
            && b.containsKey("status") && !"Cancelled".equals(b.get("status"))) {
            throw new ResponseStatusException(HttpStatus.CONFLICT, "Cancelled appointments cannot be approved or reopened.");
        }
        if (t.equals("income") && old.get("payment_id") != null) throw bad("Payment-linked income cannot be edited directly");
        if (t.equals("users") && id(a.get("id")) == rid && ((b.containsKey("role") && !Objects.equals(b.get("role"), old.get("role"))) || (b.containsKey("active") && truth(b.get("active")) != truth(old.get("active"))))) throw bad("Cannot change your own role or activation here");
        var v = clean(t, b, false);
        var merged = new LinkedHashMap<>(old);
        merged.putAll(v);
        for (var f : fields(t)) {
            if (truth(f.get("required")) && (!(f.get("key") instanceof String key) || merged.get(key) == null)) {
                throw bad(f.get("label") + " is required");
            }
        }
        if (Set.of("income", "expenses", "recurring").contains(t) && v.containsKey("amount")
            && dec(v.get("amount")).signum() <= 0) throw bad("Amount must be positive");
        if (t.equals("reminders") && v.containsKey("minutes_before") && dec(v.get("minutes_before")).signum() <= 0) {
            throw bad("Reminder timing must be positive");
        }
        if (t.equals("appointments")) {
            var oldTime = LocalTime.parse(String.valueOf(old.get("visit_time")));
            var newTime = LocalTime.parse(String.valueOf(merged.get("visit_time")));
            boolean rescheduled = !String.valueOf(old.get("visit_date")).equals(String.valueOf(merged.get("visit_date"))) || !oldTime.equals(newTime);
            if (rescheduled) validateClinicAppointmentTime(merged.get("visit_date"), newTime);
            boolean statusChanged = !Objects.equals(old.get("status"), merged.get("status"));
            boolean cancelled = statusChanged && merged.get("status") instanceof String status
                && Set.of("Cancelled", "No-show").contains(status);
            if ((rescheduled || cancelled) && Objects.toString(merged.get("reason"), "").isBlank()) {
                throw bad("Enter the reason for changing the appointment");
            }
            if ("In clinic".equals(merged.get("visit_type"))) {
                if (v.containsKey("meeting_link") || old.get("meeting_link") != null) {
                    v.put("meeting_link", null);
                    merged.put("meeting_link", null);
                }
            } else if (v.containsKey("meeting_link") || v.containsKey("visit_type")) {
                validateMeetingLink(merged.get("meeting_link"));
            }
            if (v.containsKey("service_id") && !Objects.equals(id(v.get("service_id")), id(old.get("service_id")))) {
                validateAppointmentService(v.get("service_id"));
            }
            if (rescheduled || statusChanged) checkAppointment(merged, rid);
            else if (v.containsKey("visit_type") || v.containsKey("meeting_link")) requireOnlineMeetingLink(merged);
        }
        if (t.equals("services")) ensureUniqueServiceName(v, rid);
        if (t.equals("users")) {
            if ("PATIENT".equals(merged.get("role")) && merged.get("patient_id") == null) throw bad("Link the patient account");
            if (!"PATIENT".equals(merged.get("role"))) v.put("patient_id", null);
            if (v.containsKey("password_hash")) {
                v.put("failed_attempts", 0);
                v.put("locked_until", null);
            }
        }
        if (v.get("patient_id") != null && !Objects.equals(v.get("patient_id"), old.get("patient_id"))) {
            requireActivePatient(v.get("patient_id"));
        }
        merged.putAll(v);
        update(t, rid, v);
        log(a, "UPDATE", t, rid, safe(old), safe(merged));
        return Map.of("ok", true);
    }

    @DeleteMapping("/records/{t}/{rid}")
    @Transactional
    public Map<String, Boolean> delete(@PathVariable
    String t, @PathVariable
    long rid, HttpServletRequest r) {
        var a = actor(r);
        if ("patients".equals(t) || "appointments".equals(t)) {
            if (patient(a)) throw denied();
            access(t, a, false);
            return "patients".equals(t) ? deletePatient(rid, a, r.getParameter("patientAction")) : deleteAppointment(rid, a);
        }
        access(t, a, true);
        if (!owner(a) || Set.of("users", "messages", "bills", "payments").contains(t)) throw denied();
        var old = row("SELECT * FROM \"" + t + "\" WHERE id=? FOR UPDATE", rid);
        if (t.equals("income") && old.get("payment_id") != null) throw bad("Payment-linked income cannot be deleted directly");
        if (t.equals("reminders") && counted("SELECT COUNT(*) FROM appointment_reminder_deliveries WHERE reminder_id=?", rid) > 0) {
            throw new ResponseStatusException(HttpStatus.CONFLICT, "Cannot delete this reminder setting because it has delivery history.");
        }
        deleteRecord(t, rid, "record");
        log(a, "DELETE", t, rid, safe(old), null);
        return Map.of("ok", true);
    }

    private String patientRemovalAction(long patientId, Map<String, Object> patientRecord, List<Map<String, @Nullable Object>> accounts) {
        // Bills retain payment history and appointments retain reminder deliveries.
        if (patientRecord.get("archived_at") != null
            || counted("SELECT COUNT(*) FROM messages WHERE patient_id=?", patientId) > 0
            || counted("SELECT COUNT(*) FROM appointments WHERE patient_id=?", patientId) > 0
            || counted("SELECT COUNT(*) FROM notes WHERE patient_id=?", patientId) > 0
            || counted("SELECT COUNT(*) FROM programs WHERE patient_id=?", patientId) > 0
            || counted("SELECT COUNT(*) FROM bills WHERE patient_id=?", patientId) > 0
            || accounts.stream().anyMatch(account -> !"PATIENT".equals(account.get("role")))) {
            return "archive";
        }
        return "delete";
    }

    private Map<String, Boolean> deletePatient(long patientId, Map<String, Object> actor, @Nullable String expectedAction) {
        var patientRecord = row("SELECT * FROM \"patients\" WHERE id=? FOR UPDATE", patientId);
        var accounts = db.queryForList("SELECT id,role FROM users WHERE patient_id=? FOR UPDATE", patientId);
        String action = patientRemovalAction(patientId, patientRecord, accounts);
        if (expectedAction != null && !action.equals(expectedAction)) {
            throw new ResponseStatusException(HttpStatus.CONFLICT, "Patient history changed. Open the confirmation again to review the current action.");
        }
        if ("archive".equals(action)) {
            return patientRecord.get("archived_at") != null ? Map.of("ok", true, "archived", true) : archivePatient(patientId, actor);
        }
        for (var account : accounts) {
            long accountId = id(account.get("id"));
            if (db.update("DELETE FROM users WHERE id=? AND patient_id=? AND role='PATIENT'", accountId, patientId) != 1) {
                throw new ResponseStatusException(HttpStatus.CONFLICT, "The linked patient account changed. Refresh and retry.");
            }
            log(actor, "DELETE_PATIENT_ACCOUNT", "users", accountId,
                Map.of("patient_id", patientId, "actor_id", actor.get("id")), null);
        }
        deleteRecord("patients", patientId, "patient");
        log(actor, "DELETE", "patients", patientId,
            Map.of("patient_id", patientId, "actor_id", actor.get("id")), null);
        return Map.of("ok", true);
    }

    private Map<String, Boolean> archivePatient(long patientId, Map<String, Object> actor) {
        if (db.update("UPDATE patients SET archived_at=CURRENT_TIMESTAMP WHERE id=? AND archived_at IS NULL", patientId) != 1) {
            throw new ResponseStatusException(HttpStatus.CONFLICT, "The patient record changed. Refresh and retry.");
        }
        log(actor, "ARCHIVE", "patients", patientId, null,
            Map.of("patient_id", patientId, "actor_id", actor.get("id")));
        return Map.of("ok", true, "archived", true);
    }

    private Map<String, Boolean> deleteAppointment(long appointmentId, Map<String, Object> actor) {
        var old = row("SELECT * FROM \"appointments\" WHERE id=? FOR UPDATE", appointmentId);
        if (counted("SELECT COUNT(*) FROM notes WHERE appointment_id=?", appointmentId) > 0) {
            throw new ResponseStatusException(HttpStatus.CONFLICT, "Cannot delete this appointment because it has treatment notes.");
        }
        if (counted("SELECT COUNT(*) FROM bills WHERE appointment_id=?", appointmentId) > 0) {
            throw new ResponseStatusException(HttpStatus.CONFLICT, "Cannot delete this appointment because it has a bill.");
        }
        if (counted("SELECT COUNT(*) FROM appointment_reminder_deliveries WHERE appointment_id=?", appointmentId) > 0) {
            throw new ResponseStatusException(HttpStatus.CONFLICT, "Cannot delete this appointment because it has reminder delivery history.");
        }
        deleteRecord("appointments", appointmentId, "appointment");
        log(actor, "DELETE", "appointments", appointmentId, safe(old), null);
        return Map.of("ok", true);
    }

    private void deleteRecord(String table, long recordId, String label) {
        try {
            if (db.update("DELETE FROM " + table + " WHERE id=?", recordId) != 1) {
                throw new ResponseStatusException(HttpStatus.NOT_FOUND, "Record not found");
            }
        } catch (org.springframework.dao.DataIntegrityViolationException e) {
            throw new ResponseStatusException(HttpStatus.CONFLICT,
                "Cannot delete this " + label + " because protected related records exist.", e);
        }
    }

    @GetMapping("/audit")
    public List<Map<String, Object>> audit(HttpServletRequest r) {
        var a = actor(r);
        if (!owner(a)) throw denied();
        return db.queryForList("SELECT id,actor,action,record_type,record_id,old_value::text AS old_value,new_value::text AS new_value,created_at FROM audit_log ORDER BY id DESC LIMIT 1000");
    }

    @RestControllerAdvice
    static class Errors {

        // Spring MVC invokes the exception handlers through their annotations.
        @ExceptionHandler(ResponseStatusException.class)
        public ResponseEntity<?> status(ResponseStatusException e) {
            return ResponseEntity.status(e.getStatusCode()).body(Map.of("message", Objects.toString(e.getReason(), "Request failed")));
        }

        @ExceptionHandler(org.springframework.dao.DataIntegrityViolationException.class)
        public ResponseEntity<?> integrity() {
            return ResponseEntity.status(409).body(Map.of("message", "Duplicate, missing or linked record. Check the selected values."));
        }

        private static final Logger logger = LoggerFactory.getLogger(Errors.class);

        @ExceptionHandler(HttpMessageNotReadableException.class)
        public ResponseEntity<?> malformedRequest() {
            return ResponseEntity.badRequest().body(Map.of("message", "Invalid JSON request."));
        }

        @ExceptionHandler(org.springframework.web.multipart.MaxUploadSizeExceededException.class)
        public ResponseEntity<?> fileTooLarge() {
            return ResponseEntity.status(HttpStatus.CONTENT_TOO_LARGE).body(Map.of("message", "Choose a receipt file up to 5 MB."));
        }

        @ExceptionHandler({org.springframework.dao.DataAccessException.class, java.sql.SQLException.class})
        public ResponseEntity<?> databaseError(Exception e) {
            String sqlState = null;
            for (Throwable cause = e; cause != null; cause = cause.getCause()) {
                if (cause instanceof java.sql.SQLException sql) {
                    sqlState = sql.getSQLState();
                    break;
                }
            }
            boolean unavailable = e instanceof DataAccessResourceFailureException
                || (sqlState != null && sqlState.startsWith("08"));
            // Do not put SQL text, bound patient values, or credentials in HTTP responses or logs.
            logger.error("Database request failed: {}, SQLState={}", e == null ? null : e.getClass().getSimpleName(), sqlState);
            return ResponseEntity.status(unavailable ? 503 : 500).body(Map.of("message", unavailable
                ? "The database is currently unavailable. Check the backend terminal."
                : "A database query failed. Check the backend terminal for the SQLState."));
        }

        @ExceptionHandler(Exception.class)
        public ResponseEntity<?> genericError(Exception e) {
            if (e instanceof org.springframework.web.ErrorResponse requestError && requestError.getStatusCode().is4xxClientError()) {
                return ResponseEntity.status(requestError.getStatusCode())
                    .headers(requestError.getHeaders()).body(Map.of("message", "Invalid request. Check the submitted information."));
            }
            logger.error("Unexpected API failure: {}", e.getClass().getSimpleName());
            return ResponseEntity.status(500).body(Map.of("message", "An application error occurred. Check the backend terminal."));
        }
    }
}
