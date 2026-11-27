package ph.spinemotion;

import com.fasterxml.jackson.databind.*;
import com.fasterxml.jackson.core.type.TypeReference;
import jakarta.servlet.http.*;
import org.springframework.core.io.ClassPathResource;
import org.slf4j.Logger;
import org.slf4j.LoggerFactory;
import org.springframework.dao.DataAccessResourceFailureException;
import org.springframework.http.converter.HttpMessageNotReadableException;
import org.springframework.http.*;
import org.springframework.jdbc.core.*;
import org.springframework.jdbc.support.*;
import org.springframework.security.crypto.password.PasswordEncoder;
import org.springframework.security.web.csrf.CsrfToken;
import org.springframework.security.authentication.UsernamePasswordAuthenticationToken;
import org.springframework.security.core.authority.SimpleGrantedAuthority;
import org.springframework.security.core.context.SecurityContextHolder;
import org.springframework.security.web.context.HttpSessionSecurityContextRepository;
import java.nio.charset.StandardCharsets;
import org.springframework.transaction.annotation.Transactional;
import org.springframework.transaction.support.TransactionTemplate;
import org.springframework.web.bind.annotation.*;
import org.springframework.web.server.ResponseStatusException;
import java.util.*;
import java.math.BigDecimal;
import java.time.*;
import java.sql.PreparedStatement;

@RestController
@RequestMapping("/api")
public class ClinicApi {
    private static final Set<String> APPOINTMENT_SERVICES = Set.of("Physical Therapy", "Scoliosis Therapy");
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

    private Map<String, Object> row(String q, Object... args) {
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
        } catch (Exception e) {
            throw bad("Invalid record reference");
        }
    }

    private BigDecimal dec(Object x) {
        try {
            return new BigDecimal(String.valueOf(x)).setScale(2, java.math.RoundingMode.UNNECESSARY);
        } catch (Exception e) {
            throw bad("Enter a valid amount with at most two decimal places");
        }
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

    private boolean staffCanDeletePatients(Map<String, Object> a) {
        if (!"STAFF".equals(role(a))) return false;
        var permissions = (Map<?, ?>)a.get("permissions");
        return permissions != null && "edit".equals(permissions.get(PATIENT_DELETE_PERMISSION));
    }

    private void log(Map<String, Object> a, String action, String table, Long rid, Object old, Object next) {
        try {
            db.update("INSERT INTO audit_log(actor,action,record_type,record_id,old_value,new_value) VALUES(?,?,?,?,CAST(? AS jsonb),CAST(? AS jsonb))", a.get("username"), action, table, rid, old == null ? null : json.writeValueAsString(old), next == null ? null : json.writeValueAsString(next));
        } catch (com.fasterxml.jackson.core.JsonProcessingException e) {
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
                    "categories", "recurring", "reminders", "alerts", "audit_log", "staff_permissions");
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
        return Map.of("token", token.getToken());
    }

    private Map<String, Object> authenticate(String username, Object rawPassword, String invalidMessage) {
        if (rawPassword == null || rawPassword.toString().getBytes(StandardCharsets.UTF_8).length > 72) {
            throw new ResponseStatusException(HttpStatus.UNAUTHORIZED, invalidMessage);
        }
        var rows = db.queryForList("SELECT * FROM users WHERE username=?", username.trim());
        if (rows.isEmpty()) throw new ResponseStatusException(HttpStatus.UNAUTHORIZED, invalidMessage);
        var u = rows.get(0);
        var lock = u.get("locked_until");
        if (lock != null && db.queryForObject("SELECT COUNT(*) FROM users WHERE id=? AND locked_until>NOW()", Integer.class, u.get("id")) > 0) {
            throw new ResponseStatusException(HttpStatus.TOO_MANY_REQUESTS, "Account temporarily locked");
        }
        if (lock != null) {
            db.update("UPDATE users SET failed_attempts=0,locked_until=NULL WHERE id=? AND locked_until<=NOW()", u.get("id"));
        }
        if (!truth(u.get("active")) || u.get("password_hash") == null || !enc.matches(String.valueOf(rawPassword), u.get("password_hash").toString())) {
            db.update("UPDATE users SET failed_attempts=failed_attempts+1, locked_until=CASE WHEN failed_attempts+1>=5 THEN CURRENT_TIMESTAMP + INTERVAL '15 minutes' ELSE locked_until END WHERE id=?", u.get("id"));
            log(u, "LOGIN_FAILED", "users", id(u.get("id")), null, null);
            throw new ResponseStatusException(HttpStatus.UNAUTHORIZED, invalidMessage);
        }
        return u;
    }

    // Rotate the session on authentication and explicitly persist Spring Security's context.
    private Map<String, Object> startSession(HttpServletRequest req, HttpServletResponse response, Object uid) {
        var previous = req.getSession(false);
        if (previous != null) previous.invalidate();
        req.getSession(true).setAttribute("uid", uid);
        var user = actor(req);
        var authentication = UsernamePasswordAuthenticationToken.authenticated(
            user.get("username"), null,
            List.of(new SimpleGrantedAuthority("ROLE_" + role(user))));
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
    Map<String, Object> b, HttpServletRequest req, HttpServletResponse response) {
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
    Map<String, Object> b, HttpServletRequest req, HttpServletResponse response) {
        String portal = String.valueOf(b.getOrDefault("portal", ""));
        if (!portal.equals("patient") && !portal.equals("clinic")) throw bad("Choose a valid portal");
        String username = requiredText(b, "username", "Username");
        if (username.length() > 255) throw bad("Username is too long");
        if (!(b.get("password") instanceof String password)) throw bad("Password is required");
        validatePassword(password);
        if (!password.equals(b.get("confirmPassword"))) throw bad("Passwords do not match");
        if (db.queryForObject("SELECT COUNT(*) FROM users WHERE username=?", Integer.class, username) > 0) {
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
            patientInput.put("consent_date", LocalDate.now(ZoneId.of("Asia/Manila")).toString());
            patientData = clean("patients", patientInput, true);
            if (!truth(patientData.get("consent"))) throw bad("Privacy consent is required");
            if (LocalDate.parse(patientData.get("birth_date").toString()).isAfter(LocalDate.now(ZoneId.of("Asia/Manila")))) throw bad("Birth date cannot be in the future");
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
    public Map<String, Boolean> password(@RequestBody
    Map<String, String> b, HttpServletRequest r) {
        var a = actor(r);
        var u = row("SELECT password_hash FROM users WHERE id=?", a.get("id"));
        if (!enc.matches(b.getOrDefault("current", ""), String.valueOf(u.get("password_hash")))) throw bad("Current password is incorrect");
        String p = b.getOrDefault("password", "");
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
    // Account management, audit history and record deletion remain owner-only.
    private Map<String, String> staffPermissions() {
        var permissions = new TreeMap<String, String>();
        for (var entry : db.queryForList("SELECT module, access_level FROM staff_permissions")) {
            permissions.put(entry.get("module").toString(), entry.get("access_level").toString());
        }
        permissions.putIfAbsent(PATIENT_DELETE_PERMISSION, "none");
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
        var previous = staffPermissions();
        if (!proposed.keySet().equals(previous.keySet())) throw bad("Supply all staff module permissions");
        for (var entry : proposed.entrySet()) {
            if (entry.getValue() == null || !Set.of("none", "view", "edit").contains(entry.getValue())) {
                throw bad("Invalid permission for " + entry.getKey());
            }
            if (PATIENT_DELETE_PERMISSION.equals(entry.getKey())) {
                if ("view".equals(entry.getValue())) throw bad("Patient deletion permission must be No access or Delete patients");
                if ("edit".equals(entry.getValue()) && !"edit".equals(proposed.get("patients"))) {
                    throw bad("Patient deletion requires Patients view and edit access");
                }
                continue;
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
            if (PATIENT_DELETE_PERMISSION.equals(entry.getKey())) {
                db.update("INSERT INTO staff_permissions(module,access_level) VALUES(?,?) ON CONFLICT(module) DO UPDATE SET access_level=EXCLUDED.access_level",
                    entry.getKey(), entry.getValue());
            } else {
                db.update("UPDATE staff_permissions SET access_level=? WHERE module=?", entry.getValue(), entry.getKey());
            }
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

    private String select(String t) {
        return switch (t) {
        case "users" -> "SELECT id,username,name,role,patient_id,active,created_at FROM users";
        case "appointments" -> "SELECT a.*,s.name AS service_name FROM appointments a JOIN services s ON s.id=a.service_id";
        case "bills" -> "SELECT b.*,COALESCE((SELECT SUM(p.amount) FROM payments p WHERE p.bill_id=b.id),0) AS paid,b.amount-COALESCE((SELECT SUM(p.amount) FROM payments p WHERE p.bill_id=b.id),0) AS balance,CASE WHEN b.amount<=COALESCE((SELECT SUM(p.amount) FROM payments p WHERE p.bill_id=b.id),0) THEN \'Paid\' WHEN b.due_date<CURRENT_DATE THEN \'Overdue\' WHEN EXISTS(SELECT 1 FROM payments p WHERE p.bill_id=b.id) THEN \'Partially paid\' ELSE \'Unpaid\' END AS status FROM bills b";
        default -> "SELECT * FROM \"" + t + "\"";
        };
    }

    private List<Map<String, Object>> list(String t, Map<String, Object> a) {
        access(t, a, false);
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

    // Validate and normalize submitted fields using the shared module metadata.
    private Map<String, Object> clean(String t, Map<String, Object> b, boolean create) {
        var out = new LinkedHashMap<String, Object>();
        for (var f : fields(t)) {
            String k = f.get("key").toString();
            String type = f.get("type").toString();
            Object v = b.get(k);
            if (v == null || v.toString().isBlank()) {
                if (create && truth(f.get("required")) && !((t.equals("bills") && Set.of("patient_id", "amount").contains(k)))) throw bad(f.get("label") + " is required");
                if (b.containsKey(k) && !truth(f.get("required")) && !k.equals("password")) out.put(k, null);
                continue;
            }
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
            PreparedStatement s = con.prepareStatement("INSERT INTO \"" + t + "\" (" + cols + ") VALUES(" + marks + ")", new String[]{"id"});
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
        db.update("UPDATE \"" + t + "\" SET " + String.join(",", b.keySet().stream().map((k) -> "\"" + k + "\"=?").toList()) + " WHERE id=?", args.toArray());
    }

    private Map<String, Object> safe(Map<String, Object> b) {
        var m = new LinkedHashMap<>(b);
        m.remove("password_hash");
        m.remove("failed_attempts");
        m.remove("locked_until");
        return m;
    }

    // Check for appointment conflicts before saving.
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
        if (!Set.of("Pending", "Scheduled", "Completed").contains(String.valueOf(b.get("status")))) return;
        if (db.queryForObject("SELECT COUNT(*) FROM appointments WHERE visit_date=? AND visit_time=? AND status IN(\'Scheduled\',\'Completed\') AND id<>?", Integer.class, b.get("visit_date"), b.get("visit_time"), ignore == null ? -1 : ignore) > 0) throw bad("The selected time slot is already taken");
        if ("Online".equals(b.get("visit_type")) && "Scheduled".equals(b.get("status")) && (b.get("meeting_link") == null || b.get("meeting_link").toString().isBlank())) throw bad("Add the online consultation link");
    }

    private void validateAppointmentService(Object serviceId) {
        var matches = db.queryForList("SELECT id,name FROM services WHERE id=?", serviceId);
        if (matches.isEmpty()) throw bad("Choose a service configured in Services and rates");
        String name = String.valueOf(matches.get(0).get("name")).trim();
        String supported = APPOINTMENT_SERVICES.stream()
            .filter(option -> option.equalsIgnoreCase(name))
            .findFirst()
            .orElseThrow(() -> bad("Choose Physical Therapy or Scoliosis Therapy"));
        Integer duplicateCount = db.queryForObject(
            "SELECT COUNT(*) FROM services WHERE LOWER(BTRIM(name))=LOWER(BTRIM(?))",
            Integer.class, supported);
        if (duplicateCount > 1) {
            throw new ResponseStatusException(HttpStatus.CONFLICT,
                "Duplicate service records exist in Services and rates");
        }
    }

    private void validateAppointmentPatient(Object patientId) {
        Integer count = db.queryForObject("SELECT COUNT(*) FROM patients WHERE id=?", Integer.class, patientId);
        if (count == 0) throw bad("The selected patient was not found");
    }

    private void ensureUniqueServiceName(Map<String, Object> values, Long ignoreId) {
        if (!values.containsKey("name") || values.get("name") == null) return;
        Integer count = db.queryForObject(
            "SELECT COUNT(*) FROM services WHERE LOWER(BTRIM(name))=LOWER(BTRIM(?)) AND id<>?",
            Integer.class, values.get("name"), ignoreId == null ? -1L : ignoreId);
        if (count > 0) {
            throw new ResponseStatusException(HttpStatus.CONFLICT,
                "A service with this name already exists");
        }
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
        if (t.equals("appointments")) {
            if ("In clinic".equals(v.get("visit_type"))) v.put("meeting_link", null);
            else validateMeetingLink(v.get("meeting_link"));
            validateAppointmentPatient(v.get("patient_id"));
            validateAppointmentService(v.get("service_id"));
            validateClinicAppointmentTime(v.get("visit_date"), v.get("visit_time"));
            if (patient(a) && LocalDate.parse(v.get("visit_date").toString()).isBefore(LocalDate.now(ZoneId.of("Asia/Manila")))) throw bad("Choose today or a later date");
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
            var paid = db.queryForObject("SELECT COALESCE(SUM(amount),0) FROM payments WHERE bill_id=?", BigDecimal.class, bill.get("id"));
            var amount = dec(v.get("amount"));
            if (amount.signum() <= 0 || amount.compareTo(dec(bill.get("amount")).subtract(paid)) > 0) throw bad("Payment must be positive and cannot exceed the balance");
        }
        if (Set.of("income", "expenses", "recurring").contains(t) && dec(v.get("amount")).signum() <= 0) throw bad("Amount must be positive");
        long rid = insert(t, v);
        if (t.equals("payments")) {
            var income = new LinkedHashMap<String, Object>();
            income.put("description", "Payment for bill " + v.get("bill_id"));
            income.put("amount", v.get("amount"));
            income.put("transaction_date", v.get("payment_date"));
            income.put("source", v.get("method"));
            income.put("payment_id", rid);
            insert("income", income);
        }
        log(a, "CREATE", t, rid, null, safe(v));
        return Map.of("id", rid);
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
        if (t.equals("income") && old.get("payment_id") != null) throw bad("Payment-linked income cannot be edited directly");
        if (t.equals("users") && id(a.get("id")) == rid && ((b.containsKey("role") && !Objects.equals(b.get("role"), old.get("role"))) || (b.containsKey("active") && truth(b.get("active")) != truth(old.get("active"))))) throw bad("Cannot change your own role or activation here");
        var v = clean(t, b, false);
        var merged = new LinkedHashMap<>(old);
        merged.putAll(v);
        for (var f : fields(t)) if (truth(f.get("required")) && merged.get(f.get("key")) == null) throw bad(f.get("label") + " is required");
        if (t.equals("appointments")) {
            if (Set.of("Cancelled", "No-show").contains(String.valueOf(merged.get("status"))) && String.valueOf(merged.getOrDefault("reason", "")).isBlank()) throw bad("Enter the reason");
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
            if (v.containsKey("visit_date") || v.containsKey("visit_time")) {
                validateClinicAppointmentTime(merged.get("visit_date"), merged.get("visit_time"));
            }
            checkAppointment(merged, rid);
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
        access(t, a, true);
    if ("patients".equals(t)) {
        if (!owner(a) && !staffCanDeletePatients(a)) throw denied();
        return deletePatient(rid, a);
    }
    if (!owner(a) || Set.of("users", "messages", "bills", "payments").contains(t)) throw denied();
        var old = row("SELECT * FROM \"" + t + "\" WHERE id=?", rid);
        if (t.equals("income") && old.get("payment_id") != null) throw bad("Payment-linked income cannot be deleted directly");
        db.update("DELETE FROM \"" + t + "\" WHERE id=?", rid);
        log(a, "DELETE", t, rid, safe(old), null);
        return Map.of("ok", true);
    }

    private Map<String, Boolean> deletePatient(long patientId, Map<String, Object> actor) {
    row("SELECT * FROM \"patients\" WHERE id=? FOR UPDATE", patientId);

    var protectedRecords = new LinkedHashMap<String, String>();
    protectedRecords.put("appointments", "SELECT COUNT(*) FROM appointments WHERE patient_id=?");
    protectedRecords.put("treatment notes", "SELECT COUNT(*) FROM notes WHERE patient_id=?");
    protectedRecords.put("exercise programs", "SELECT COUNT(*) FROM programs WHERE patient_id=?");
    protectedRecords.put("messages", "SELECT COUNT(*) FROM messages WHERE patient_id=?");
    protectedRecords.put("billing records", "SELECT COUNT(*) FROM bills WHERE patient_id=?");
    protectedRecords.put("payments", "SELECT COUNT(*) FROM payments p JOIN bills b ON b.id=p.bill_id WHERE b.patient_id=?");
    for (var dependency : protectedRecords.entrySet()) {
        Integer count = db.queryForObject(dependency.getValue(), Integer.class, patientId);
        if (count != null && count > 0) {
            throw new ResponseStatusException(HttpStatus.CONFLICT,
                "Cannot delete this patient because associated " + dependency.getKey() + " exist. Protected records must be retained.");
        }
    }

    var accounts = db.queryForList("SELECT id,role FROM users WHERE patient_id=?", patientId);
    for (var account : accounts) {
        if (!"PATIENT".equals(account.get("role"))) {
            throw new ResponseStatusException(HttpStatus.CONFLICT,
                "Cannot delete this patient because a non-patient account references the record.");
        }
    }
    for (var account : accounts) {
        long accountId = id(account.get("id"));
        db.update("DELETE FROM users WHERE id=? AND patient_id=? AND role='PATIENT'", accountId, patientId);
        log(actor, "DELETE_PATIENT_ACCOUNT", "users", accountId,
            Map.of("patient_id", patientId, "actor_id", actor.get("id")), null);
    }
    try {
        db.update("DELETE FROM patients WHERE id=?", patientId);
    } catch (org.springframework.dao.DataIntegrityViolationException e) {
        throw new ResponseStatusException(HttpStatus.CONFLICT,
            "Cannot delete this patient because protected related records exist.", e);
    }
    log(actor, "DELETE", "patients", patientId,
        Map.of("patient_id", patientId, "actor_id", actor.get("id")), null);
    return Map.of("ok", true);
    }

    @GetMapping("/audit")
    public List<Map<String, Object>> audit(HttpServletRequest r) {
        var a = actor(r);
        if (!owner(a)) throw denied();
        return db.queryForList("SELECT id,actor,action,record_type,record_id,old_value::text AS old_value,new_value::text AS new_value,created_at FROM audit_log ORDER BY id DESC LIMIT 1000");
    }

    @RestControllerAdvice
    static class Errors {

        @ExceptionHandler(ResponseStatusException.class)
        ResponseEntity<?> status(ResponseStatusException e) {
            return ResponseEntity.status(e.getStatusCode()).body(Map.of("message", Objects.toString(e.getReason(), "Request failed")));
        }

        @ExceptionHandler(org.springframework.dao.DataIntegrityViolationException.class)
        ResponseEntity<?> integrity() {
            return ResponseEntity.status(409).body(Map.of("message", "Duplicate, missing or linked record. Check the selected values."));
        }

        private static final Logger logger = LoggerFactory.getLogger(Errors.class);

        @ExceptionHandler(HttpMessageNotReadableException.class)
        ResponseEntity<?> malformedRequest() {
            return ResponseEntity.badRequest().body(Map.of("message", "Invalid JSON request."));
        }

        @ExceptionHandler({org.springframework.dao.DataAccessException.class, java.sql.SQLException.class})
        ResponseEntity<?> databaseError(Exception e) {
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
            logger.error("Database request failed: {}, SQLState={}", e.getClass().getSimpleName(), sqlState);
            return ResponseEntity.status(unavailable ? 503 : 500).body(Map.of("message", unavailable
                ? "The database is currently unavailable. Check the backend terminal."
                : "A database query failed. Check the backend terminal for the SQLState."));
        }

        @ExceptionHandler(Exception.class)
        ResponseEntity<?> genericError(Exception e) {
            logger.error("Unexpected API failure: {}", e.getClass().getSimpleName());
            return ResponseEntity.status(500).body(Map.of("message", "An application error occurred. Check the backend terminal."));
        }
    }
}
