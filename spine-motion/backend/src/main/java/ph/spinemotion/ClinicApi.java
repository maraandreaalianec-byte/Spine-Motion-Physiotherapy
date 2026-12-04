package ph.spinemotion;

import tools.jackson.core.JacksonException;
import tools.jackson.core.type.TypeReference;
import tools.jackson.databind.ObjectMapper;
import jakarta.servlet.http.*;
import org.springframework.core.io.ClassPathResource;
import org.slf4j.Logger;
import org.slf4j.LoggerFactory;
import org.springframework.dao.DataAccessResourceFailureException;
import org.springframework.dao.DuplicateKeyException;
import org.springframework.dao.DataIntegrityViolationException;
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
import java.security.MessageDigest;
import java.security.NoSuchAlgorithmException;
import java.security.SecureRandom;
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
/**
 * Direct JDBC REST API for the clinic system. This class keeps existing SQL operations,
 * transactions, endpoint mappings, authorization checks, and feature behavior together.
 */
public class ClinicApi {
    private static final ZoneId CLINIC_TIME_ZONE = ZoneId.of("Asia/Manila");
    private static final String INVALID_RECURRING_AMOUNT =
        "Please enter a valid recurring expense amount greater than ₱0.00.";
    private static final String PATIENT_DELETE_PERMISSION = "patient_delete";
    private static final String TEMPORARY_PATIENT_PASSWORD = "123456";
    private static final String ACTIVATION_USER = "activationUser";
    private static final String ACTIVATION_DEADLINE = "activationDeadline";
    private static final String SESSION_VERSION = "sessionVersion";
    private static final List<String> ACCOUNT_PROFILE_FIELDS =
        List.of("birth_date", "sex", "mobile", "email", "address");
    private static final long MAX_PROFILE_PICTURE_BYTES = 5L * 1024 * 1024;
    private static final SecureRandom ACTIVATION_RANDOM = new SecureRandom();
    private final JdbcTemplate db;
    private final PasswordEncoder enc;
    private final ObjectMapper json;
    private final TransactionTemplate tx;
    private final HttpSessionSecurityContextRepository sessions;
    private final Map<String, Map<String, Object>> modules;
    private final TreatmentNotes treatmentNotes;

    public ClinicApi(JdbcTemplate db, PasswordEncoder enc, ObjectMapper json, TransactionTemplate tx, HttpSessionSecurityContextRepository sessions) throws Exception {
        this.db = db;
        this.enc = enc;
        this.json = json;
        this.tx = tx;
        this.sessions = sessions;
        this.treatmentNotes = new TreatmentNotes(db);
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

    private String role(Map<String, Object> a) {
        return a.get("role").toString();
    }

    private boolean owner(Map<String, Object> a) {
        return role(a).equals("OWNER");
    }

    private boolean patient(Map<String, Object> a) {
        return role(a).equals("PATIENT");
    }

    void log(Map<String, Object> a, String action, String table, Long rid, Object old, Object next) {
        try {
            db.update("INSERT INTO audit_log(actor,action,record_type,record_id,old_value,new_value) VALUES(?,?,?,?,CAST(? AS jsonb),CAST(? AS jsonb))", a.get("username"), action, table, rid, old == null ? null : json.writeValueAsString(old), next == null ? null : json.writeValueAsString(next));
        } catch (JacksonException e) {
            throw new IllegalStateException(e);
        }
    }

    // Public readiness check: no patient information or connection details are returned.
    // ==================================================
    // HEALTH, AUTHENTICATION, AND SESSION MANAGEMENT
    // ==================================================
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
                    "expense_receipts", "user_profile_pictures", "appointment_reminder_deliveries",
                    "note_amendments", "message_hides", "message_revisions");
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
        var rows = db.queryForList("SELECT * FROM users WHERE lower(username)=lower(?)", username.trim());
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
            failedAuthentication(u, "LOGIN_FAILED");
            throw new ResponseStatusException(HttpStatus.UNAUTHORIZED, invalidMessage);
        }
        return u;
    }

    private void failedAuthentication(Map<String, Object> user, String action) {
        db.update("UPDATE users SET failed_attempts=failed_attempts+1, locked_until=CASE WHEN failed_attempts+1>=5 THEN CURRENT_TIMESTAMP + INTERVAL '15 minutes' ELSE locked_until END WHERE id=?", user.get("id"));
        log(user, action, "users", id(user.get("id")), null, null);
    }

    // Rotate the session on authentication and explicitly persist Spring Security's context.
    private long sessionVersion(Object value) {
        return value instanceof Number number ? number.longValue() : 0;
    }

    private Map<String, Object> startSession(HttpServletRequest req, @NonNull HttpServletResponse response, Object uid, long version) {
        var previous = req.getSession(false);
        if (previous != null) previous.invalidate();
        req.getSession(true).setAttribute("uid", uid);
        req.getSession().setAttribute(SESSION_VERSION, version);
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
        long version = sessionVersion(u.get("session_version"));
        if (truth(u.get("must_change_password"))) {
            if (!pendingActivation(u)) throw denied();
            var previous = req.getSession(false);
            if (previous != null) previous.invalidate();
            SecurityContextHolder.clearContext();
            var activation = req.getSession(true);
            activation.setAttribute(ACTIVATION_USER, u.get("id"));
            activation.setAttribute(SESSION_VERSION, version);
            activation.setAttribute(ACTIVATION_DEADLINE, Instant.now().plus(Duration.ofMinutes(15)));
            activation.setMaxInactiveInterval(15 * 60);
            log(u, "START_ACTIVATION", "users", id(u.get("id")), null, null);
            return ResponseEntity.ok(activationPrompt(u));
        }
        db.update("UPDATE users SET failed_attempts=0,locked_until=NULL WHERE id=?", u.get("id"));
        log(u, "LOGIN", "users", id(u.get("id")), null, null);
        return ResponseEntity.ok(startSession(req, response, u.get("id"), version));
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
        if (counted("SELECT COUNT(*) FROM users WHERE lower(username)=lower(?)", username) > 0) {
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
                lockPatientRegistration(finalPatientData);
                long pid = insert("patients", finalPatientData);
                user.put("patient_id", pid);
                log(finalAuditActor, "REGISTER_PATIENT", "patients", pid, null, safe(finalPatientData));
            }
            long newUid = insert("users", user);
            log(finalAuditActor, "REGISTER", "users", newUid, null, safe(user));
            log(Map.of("username", username), "LOGIN", "users", newUid, null, null);
            return newUid;
        });
        return ResponseEntity.ok(startSession(req, response, uid, 0));
    }

    private boolean pendingPatientAccount(Map<String, Object> user) {
        return truth(user.get("active")) && hasLegacyPatientActivation(user);
    }

    private boolean hasLegacyPatientActivation(Map<String, Object> user) {
        return !truth(user.get("managed_password_reset")) && "PATIENT".equals(user.get("role"))
            && truth(user.get("must_change_password")) && user.get("patient_id") != null;
    }

    private boolean pendingActivation(Map<String, Object> user) {
        return pendingPatientAccount(user) || (truth(user.get("managed_password_reset"))
            && truth(user.get("active")) && truth(user.get("must_change_password")));
    }

    private Map<String, Object> activationPrompt(Map<String, Object> user) {
        if (!truth(user.get("managed_password_reset"))) {
            return Map.of("activationRequired", true, "name", user.get("name"));
        }
        return Map.of("activationRequired", true, "name", user.get("name"), "role", user.get("role"), "codeRequired", false);
    }

    private @Nullable Object activationUser(HttpServletRequest request) {
        var session = request.getSession(false);
        if (session == null || !(session.getAttribute(ACTIVATION_DEADLINE) instanceof Instant deadline)
            || !deadline.isAfter(Instant.now())) return null;
        return session.getAttribute(ACTIVATION_USER);
    }

    @GetMapping("/activation")
    public Map<String, Object> activationStatus(HttpServletRequest request) {
        Object uid = activationUser(request);
        if (uid != null) {
            var users = db.queryForList("SELECT name,active,role,patient_id,must_change_password,managed_password_reset,session_version FROM users WHERE id=?", uid);
            if (!users.isEmpty() && pendingActivation(users.get(0))
                && sessionVersion(users.get(0).get("session_version")) == sessionVersion(request.getSession().getAttribute(SESSION_VERSION))) {
                return activationPrompt(users.get(0));
            }
            request.getSession().invalidate();
        }
        return Map.of("activationRequired", false);
    }

    @DeleteMapping("/activation")
    public Map<String, Boolean> cancelActivation(HttpServletRequest request) {
        var session = request.getSession(false);
        if (session != null && session.getAttribute(ACTIVATION_USER) != null) session.invalidate();
        return Map.of("ok", true);
    }

    @PostMapping("/activation")
    public ResponseEntity<?> activate(@RequestBody Map<String, Object> input, HttpServletRequest request,
        @NonNull HttpServletResponse response) {
        Object uid = activationUser(request);
        if (uid == null) return activationError(HttpStatus.UNAUTHORIZED, "Activation session expired. Sign in again.");
        if (!(input.get("password") instanceof String password)) throw bad("New password is required");
        validatePassword(password);
        if (!password.equals(input.get("confirmPassword"))) throw bad("Passwords do not match");
        long version = sessionVersion(request.getSession().getAttribute(SESSION_VERSION));
        // A rejected attempt must commit its lockout counter before returning the error.
        var error = tx.execute(status -> {
            var users = db.queryForList("""
                SELECT id,username,active,role,patient_id,must_change_password,activation_code_hash,
                    managed_password_reset,session_version,password_hash,
                    locked_until,locked_until>CURRENT_TIMESTAMP AS locked,
                    activation_expires_at>CURRENT_TIMESTAMP AS code_valid
                FROM users WHERE id=? FOR UPDATE
                """, uid);
            if (users.isEmpty() || !pendingActivation(users.get(0))
                || sessionVersion(users.get(0).get("session_version")) != version) {
                return activationError(HttpStatus.UNAUTHORIZED, "Activation session expired. Sign in again.");
            }
            var user = users.get(0);
            if (truth(user.get("locked"))) {
                return activationError(HttpStatus.TOO_MANY_REQUESTS, "Account temporarily locked. Try again later.");
            }
            if (!truth(user.get("managed_password_reset"))) {
                String code = requiredText(input, "code", "Activation code");
                if (!truth(user.get("code_valid")) || !(user.get("activation_code_hash") instanceof byte[] hash)) {
                    return activationError(HttpStatus.GONE, "Activation code expired. Contact the clinic for a replacement.");
                }
                if (!code.matches("[A-Za-z0-9_-]{32}") || !MessageDigest.isEqual(hash, activationHash(code))) {
                    if (user.get("locked_until") != null) {
                        db.update("UPDATE users SET failed_attempts=0,locked_until=NULL WHERE id=?", uid);
                    }
                    failedAuthentication(user, "ACTIVATION_FAILED");
                    return activationError(HttpStatus.BAD_REQUEST, "Activation code is incorrect.");
                }
            }
            if (enc.matches(password, Objects.toString(user.get("password_hash"), ""))) {
                return activationError(HttpStatus.BAD_REQUEST, "Choose a password different from the temporary password.");
            }
            db.update("""
                UPDATE users SET password_hash=?,must_change_password=false,password_changed_at=CURRENT_TIMESTAMP,
                    managed_password_reset=false,activation_code_hash=NULL,activation_expires_at=NULL,
                    failed_attempts=0,locked_until=NULL WHERE id=?
                """, enc.encode(password), uid);
            log(user, truth(user.get("managed_password_reset")) ? "CHANGE_TEMPORARY_PASSWORD" : "ACTIVATE_PATIENT_ACCOUNT",
                "users", id(uid), null, null);
            log(user, "LOGIN", "users", id(uid), null, null);
            return null;
        });
        if (error != null && error.getStatusCode().value() == 401) request.getSession().invalidate();
        return error != null ? error : ResponseEntity.ok(startSession(request, response, uid, version));
    }

    private ResponseEntity<Map<String, String>> activationError(HttpStatus status, String message) {
        return ResponseEntity.status(status).body(Map.of("message", message));
    }

    @GetMapping("/me")
    public Map<String, Object> me(HttpServletRequest r) {
        var account = actor(r);
        var pictures = db.queryForList(
            "SELECT updated_at FROM user_profile_pictures WHERE user_id=?", account.get("id"));
        account.put("profile_picture_updated_at",
            pictures.isEmpty() ? null : pictures.get(0).get("updated_at"));
        return account;
    }

    @GetMapping("/profile-picture")
    public ResponseEntity<byte[]> profilePicture(HttpServletRequest request) {
        return readProfilePicture(id(actor(request).get("id")));
    }

    @GetMapping("/profile-pictures/{userId}")
    public ResponseEntity<byte[]> sharedProfilePicture(@PathVariable long userId, HttpServletRequest request) {
        var viewer = actor(request);
        if (id(viewer.get("id")) != userId && !owner(viewer) && !canSeeProfilePicture(viewer, userId)) {
            throw new ResponseStatusException(HttpStatus.NOT_FOUND, "Profile picture not found");
        }
        return readProfilePicture(userId);
    }

    private boolean canSeeProfilePicture(Map<String, Object> viewer, long userId) {
        boolean patientViewer = patient(viewer);
        if (!patientViewer) {
            if (!"STAFF".equals(role(viewer))) return false;
            var permissions = (Map<?, ?>) viewer.get("permissions");
            if (Set.of("view", "edit").contains(Objects.toString(permissions.get("patients"), "none"))
                && !db.queryForList("""
                    SELECT 1 FROM users u JOIN patients p ON p.id=u.patient_id
                    WHERE u.id=? AND u.role='PATIENT' AND p.archived_at IS NULL
                    """, userId).isEmpty()) return true;
            if (!Set.of("view", "edit").contains(Objects.toString(permissions.get("messages"), "none"))) return false;
        }
        String sql = """
            SELECT 1 FROM messages m JOIN patients p ON p.id=m.patient_id
            JOIN users sender_user ON sender_user.id=m.sender_id
            WHERE m.sender_id=? AND p.archived_at IS NULL AND
            """ + MESSAGE_VISIBLE;
        if (patientViewer) {
            return !db.queryForList(sql + " AND p.id=? AND sender_user.role IN ('OWNER','STAFF') LIMIT 1",
                userId, viewer.get("id"), viewer.get("patient_id")).isEmpty();
        }
        return !db.queryForList(sql + " LIMIT 1", userId, viewer.get("id")).isEmpty();
    }

    private ResponseEntity<byte[]> readProfilePicture(long userId) {
        var pictures = db.queryForList(
            "SELECT content_type,content FROM user_profile_pictures WHERE user_id=?", userId);
        if (pictures.isEmpty()) {
            throw new ResponseStatusException(HttpStatus.NOT_FOUND, "Profile picture not found");
        }
        var picture = pictures.get(0);
        return ResponseEntity.ok()
            .contentType(MediaType.parseMediaType(String.valueOf(picture.get("content_type"))))
            .cacheControl(CacheControl.noStore())
            .header("X-Content-Type-Options", "nosniff")
            .body((byte[]) picture.get("content"));
    }

    @PutMapping(path = "/profile-picture", consumes = MediaType.MULTIPART_FORM_DATA_VALUE)
    @Transactional
    public Map<String, Boolean> saveProfilePicture(@RequestPart("picture") MultipartFile picture,
            HttpServletRequest request) throws java.io.IOException {
        var account = actor(request);
        if (picture.isEmpty() || picture.getSize() > MAX_PROFILE_PICTURE_BYTES) {
            throw bad("Choose a JPG, JPEG, PNG, or WebP image up to 5 MB.");
        }
        byte[] content = picture.getBytes();
        String contentType = profilePictureContentType(content);
        String suppliedType = picture.getContentType();
        if (suppliedType != null && !suppliedType.isBlank()
            && !suppliedType.equalsIgnoreCase(contentType)
            && !(contentType.equals("image/jpeg") && suppliedType.equalsIgnoreCase("image/jpg"))) {
            throw bad("Unsupported image format. Use JPG, JPEG, PNG, or WebP.");
        }
        long userId = id(account.get("id"));
        db.update("""
            INSERT INTO user_profile_pictures(user_id,content_type,content,updated_at)
            VALUES(?,?,?,CURRENT_TIMESTAMP)
            ON CONFLICT(user_id) DO UPDATE SET content_type=EXCLUDED.content_type,
                content=EXCLUDED.content,updated_at=CURRENT_TIMESTAMP
            """, userId, contentType, content);
        log(account, "PROFILE_PICTURE_CHANGED", "user_profile_pictures", userId, null,
            Map.of("content_type", contentType, "size_bytes", content.length));
        return Map.of("ok", true);
    }

    @DeleteMapping("/profile-picture")
    @Transactional
    public Map<String, Boolean> removeProfilePicture(HttpServletRequest request) {
        var account = actor(request);
        long userId = id(account.get("id"));
        db.update("DELETE FROM user_profile_pictures WHERE user_id=?", userId);
        log(account, "PROFILE_PICTURE_REMOVED", "user_profile_pictures", userId, null, null);
        return Map.of("ok", true);
    }

    private String profilePictureContentType(byte[] content) {
        if (content.length >= 8
            && (content[0] & 0xff) == 0x89 && content[1] == 0x50 && content[2] == 0x4e
            && content[3] == 0x47 && content[4] == 0x0d && content[5] == 0x0a
            && content[6] == 0x1a && content[7] == 0x0a) {
            return "image/png";
        }
        if (content.length >= 4
            && (content[0] & 0xff) == 0xff && (content[1] & 0xff) == 0xd8
            && (content[2] & 0xff) == 0xff
            && (content[content.length - 2] & 0xff) == 0xff
            && (content[content.length - 1] & 0xff) == 0xd9) {
            return "image/jpeg";
        }
        if (content.length >= 12 && content[0] == 'R' && content[1] == 'I'
            && content[2] == 'F' && content[3] == 'F' && content[8] == 'W'
            && content[9] == 'E' && content[10] == 'B' && content[11] == 'P') {
            long riffSize = (content[4] & 0xffL) | ((content[5] & 0xffL) << 8)
                | ((content[6] & 0xffL) << 16) | ((content[7] & 0xffL) << 24);
            if (riffSize == content.length - 8L) return "image/webp";
        }
        throw bad("Unsupported image format. Use JPG, JPEG, PNG, or WebP.");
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
            || !enc.matches(current, String.valueOf(u.get("password_hash")))) {
            throw bad("Current password is incorrect.");
        }
        String p = b.get("password");
        if (p == null) throw bad("Password is required");
        String confirmation = b.get("confirmPassword");
        if (confirmation != null && !p.equals(confirmation)) throw bad("Passwords do not match.");
        validatePassword(p);
        if (enc.matches(p, String.valueOf(u.get("password_hash")))) {
            throw bad("New password must be different from your current password.");
        }
        db.update("UPDATE users SET password_hash=?,password_changed_at=CURRENT_TIMESTAMP WHERE id=?", enc.encode(p), a.get("id"));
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
    // ==================================================
    // USER MANAGEMENT AND STAFF PERMISSIONS
    // ==================================================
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

    @NonNull
    private String select(String t) {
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
            + PATIENT_PROFILE_JOINS;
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

    private static final String MESSAGE_VISIBLE = """
        NOT EXISTS (SELECT 1 FROM message_hides h WHERE h.user_id=? AND h.message_id=m.id)
        """;

    private static final String PATIENT_PROFILE_JOINS = """
        LEFT JOIN users patient_user ON patient_user.patient_id=p.id AND patient_user.role='PATIENT'
        LEFT JOIN user_profile_pictures picture ON picture.user_id=patient_user.id
        """;

    // ==================================================
    // SECURE MESSAGING
    // ==================================================
    private List<Map<String, Object>> visibleMessages(Map<String, Object> actor, @Nullable Long patientId, boolean ascending) {
        String sql = """
            SELECT m.id,m.patient_id,
                   CASE WHEN m.deleted_at IS NULL THEN m.message ELSE 'This message was deleted.' END AS message,
                   m.sender,m.sender_id,COALESCE(sender_user.name,m.former_sender_name,m.sender) AS sender_name,
                   COALESCE(sender_user.role,m.former_sender_role) AS sender_role,
                   sender_picture.updated_at AS sender_profile_picture_updated_at,
                   m.created_at AT TIME ZONE 'UTC' AS created_at,
                   m.delivered_at,m.seen_at,m.sender_side,m.revision,m.edited_at,m.deleted_at,
                   COALESCE(m.sender_id=?,false) AS owned
            FROM messages m JOIN patients p ON p.id=m.patient_id
            LEFT JOIN users sender_user ON sender_user.id=m.sender_id
            LEFT JOIN user_profile_pictures sender_picture ON sender_picture.user_id=sender_user.id
            WHERE p.archived_at IS NULL AND """ + " " + MESSAGE_VISIBLE;
        var arguments = new ArrayList<Object>(List.of(actor.get("id"), actor.get("id")));
        if (patientId != null) {
            sql += " AND m.patient_id=?";
            arguments.add(patientId);
        }
        return db.queryForList(sql + (ascending ? " ORDER BY m.id" : " ORDER BY m.id DESC"), arguments.toArray());
    }

    private Map<String, Object> financeDates(Map<String, Object> row) {
        var result = new LinkedHashMap<>(row);
        for (String field : List.of("payment_date", "bill_date", "due_date", "transaction_date", "first_due",
            "next_due", "end_date", "archived_on", "recurring_due_date", "paused_on", "resumed_on")) {
            if (result.get(field) instanceof java.sql.Date date) result.put(field, date.toLocalDate().toString());
        }
        return result;
    }

    private boolean staffCanRead(Map<String, Object> actor, String module) {
        return "STAFF".equals(role(actor)) && Set.of("view", "edit").contains(
            Objects.toString(((Map<?, ?>) actor.get("permissions")).get(module), "none"));
    }

    // ==================================================
    // INCOME, EXPENSES, BILLING, AND PAYMENT PROCESSING
    // ==================================================
    private String incomeQuery(Map<String, Object> actor) {
        boolean details = owner(actor) || (staffCanRead(actor, "payments") && staffCanRead(actor, "bills"));
        String paymentDetails = details ? """
            , pay.bill_id,b.patient_id,COALESCE(pay.receipt_patient_name,person.name) AS patient_name,
              pay.reference_no
            """ : "";
        String service = (details || staffCanRead(actor, "services"))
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

    private List<Map<String, Object>> list(String t, Map<String, Object> a) {
        access(t, a, false);
        if (t.equals("notes")) return treatmentNotes.list(null);
        if (t.equals("messages")) return visibleMessages(a, patient(a) ? id(a.get("patient_id")) : null, false);
        if (t.equals("bills") || t.equals("payments")) {
            var query = select(t) + (patient(a) ? " WHERE b.patient_id=?" : "")
                + (t.equals("bills") ? " ORDER BY b.id DESC" : " ORDER BY pay.id DESC");
            return (patient(a) ? db.queryForList(query, a.get("patient_id")) : db.queryForList(query))
                .stream().map(row -> {
                    var result = financeDates(row);
                    if (patient(a)) result.remove("discount_source");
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
        if (patient(a)) {
            Object pid = a.get("patient_id");
            return switch (t) {
            case "patients" -> db.queryForList(q + " WHERE p.id=?", pid);
            case "appointments" -> db.queryForList(q + " WHERE a.patient_id=? ORDER BY a.id DESC", pid);
            case "programs" -> programRows(db.queryForList(q + " WHERE p.patient_id=? ORDER BY p.id DESC", pid));
            case "exercises" -> db.queryForList(q + " WHERE id IN(SELECT exercise_id FROM programs WHERE patient_id=? AND exercise_id IS NOT NULL)", pid);
            case "services" -> db.queryForList("SELECT id,name,rate FROM services WHERE active AND rate BETWEEN 0 AND 999999999999.99 ORDER BY lower(name),id");
            default -> throw denied();
            };
        }
        if (t.equals("patients")) return db.queryForList(q + " WHERE p.archived_at IS NULL ORDER BY p.id DESC");
        if (t.equals("users")) return db.queryForList(q + " ORDER BY u.id DESC");
        if (t.equals("programs")) return programRows(db.queryForList(q + " ORDER BY p.id DESC"));
        return db.queryForList(q + (t.equals("appointments") ? " ORDER BY a.id DESC" : " ORDER BY id DESC"));
    }

    @GetMapping("/records/income/{incomeId}")
    public Map<String, Object> incomeDetails(@PathVariable long incomeId, HttpServletRequest request) {
        var a = actor(request);
        access("income", a, false);
        var income = financeDates(row(incomeQuery(a) + " WHERE i.id=?", incomeId));
        log(a, "READ", "income", incomeId, null, null);
        return income;
    }

    @GetMapping("/records/users/{accountId}")
    public Map<String, Object> accountDetails(@PathVariable long accountId, HttpServletRequest request) {
        access("users", actor(request), false);
        var account = new LinkedHashMap<>(row("""
            SELECT u.id,u.username,u.name,u.role,u.patient_id,u.active,u.clinical_notes_access,u.created_at,
                   u.must_change_password,(u.must_change_password AND NOT u.managed_password_reset) AS legacy_activation_pending,
                   picture.updated_at AS profile_picture_updated_at,
                   p.name AS patient_name,p.archived_at AS patient_archived_at,p.consent,p.consent_date,
                   CASE WHEN p.id IS NULL THEN u.birth_date ELSE p.birth_date END AS birth_date,
                   CASE WHEN p.id IS NULL THEN u.sex ELSE p.sex END AS sex,
                   CASE WHEN p.id IS NULL THEN u.mobile ELSE p.mobile END AS mobile,
                   CASE WHEN p.id IS NULL THEN u.email ELSE p.email END AS email,
                   CASE WHEN p.id IS NULL THEN u.address ELSE p.address END AS address
            FROM users u LEFT JOIN patients p ON p.id=u.patient_id
            LEFT JOIN user_profile_pictures picture ON picture.user_id=u.id WHERE u.id=?
            """, accountId));
        if ("STAFF".equals(account.get("role"))) account.put("permissions", staffPermissions());
        return account;
    }

    private Map<String, Object> accountAdministrator(HttpServletRequest request) {
        access("users", actor(request), true);
        // Serialize account administration, then recheck the actor after waiting for the lock.
        db.queryForList("SELECT pg_advisory_xact_lock(40522, 1)");
        var administrator = actor(request);
        access("users", administrator, true);
        return administrator;
    }

    private Map<String, Object> accountValues(Map<String, Object> input, boolean create) {
        for (String key : List.of("active", "clinical_notes_access", "consent", "create_patient")) {
            if (input.containsKey(key) && !(input.get(key) instanceof Boolean)) throw bad("Invalid " + key.replace('_', ' '));
        }
        if (input.get("password") != null && !(input.get("password") instanceof String)) throw bad("Invalid temporary password");
        var values = clean("users", input, create);
        if (values.get("name") instanceof String name) values.put("name", normalizePatientName(name));
        if (values.get("birth_date") instanceof LocalDate birth && birth.getYear() < 1) {
            throw bad("Enter a valid date of birth.");
        }
        if (values.get("consent_date") instanceof LocalDate consent
            && (consent.getYear() < 1 || consent.isAfter(LocalDate.now(CLINIC_TIME_ZONE)))) {
            throw bad("Enter a valid consent date that is today or earlier.");
        }
        if (values.get("patient_id") instanceof Long patientId && patientId < 1) throw bad("Select an existing patient record.");
        return values;
    }

    private Map<String, Object> createAccount(Map<String, Object> input, Map<String, Object> administrator) {
        var values = accountValues(input, true);
        String generatedPassword = null;
        if (!values.containsKey("password_hash")) {
            generatedPassword = newActivationCode();
            values.put("password_hash", enc.encode(generatedPassword));
        }
        values.put("must_change_password", true);
        values.put("managed_password_reset", true);
        values.putIfAbsent("active", true);
        prepareAccountProfile(values, Map.of(), truth(input.get("create_patient")), administrator);

        long accountId;
        try {
            accountId = insert("users", values);
        } catch (DuplicateKeyException error) {
            throw accountIdentityConflict(error);
        }
        log(administrator, "CREATE", "users", accountId, null, safe(values));
        return generatedPassword == null ? Map.of("id", accountId)
            : Map.of("id", accountId, "temporaryPassword", generatedPassword);
    }

    private Map<String, Boolean> editAccount(long accountId, Map<String, Object> input, Map<String, Object> administrator) {
        var values = accountValues(input, false);
        var currentLink = row("SELECT patient_id FROM users WHERE id=?", accountId).get("patient_id");
        db.queryForList("SELECT id FROM patients WHERE id IN (?,?) ORDER BY id FOR UPDATE",
            currentLink, values.get("patient_id"));
        var previous = row("SELECT * FROM users WHERE id=? FOR UPDATE", accountId);
        Object nextRole = values.getOrDefault("role", previous.get("role"));
        boolean roleChanged = !Objects.equals(nextRole, previous.get("role"));
        boolean nextActive = truth(values.getOrDefault("active", previous.get("active")));
        boolean activeChanged = nextActive != truth(previous.get("active"));
        boolean passwordReset = values.containsKey("password_hash");
        if (id(administrator.get("id")) == accountId && (roleChanged || activeChanged || passwordReset)) {
            throw bad("Use Account Profile to change your own password. Your own role and status cannot be changed here.");
        }
        if ("OWNER".equals(previous.get("role")) && (roleChanged || activeChanged || passwordReset)) {
            requireRemainingOwner(accountId, roleChanged, !"OWNER".equals(nextRole) || !nextActive || passwordReset);
        }
        if (hasLegacyPatientActivation(previous) && (passwordReset || roleChanged || truth(input.get("create_patient"))
            || (values.containsKey("patient_id") && !Objects.equals(values.get("patient_id"), previous.get("patient_id"))))) {
            throw bad("Complete the Patient Records activation before changing this account’s credentials, role, or patient link.");
        }
        prepareAccountProfile(values, previous, truth(input.get("create_patient")), administrator);
        if (passwordReset) {
            if (enc.matches(input.get("password").toString(), Objects.toString(previous.get("password_hash"), ""))) {
                throw bad("Choose a different temporary password for this reset.");
            }
            values.put("must_change_password", true);
            values.put("managed_password_reset", true);
            values.put("activation_code_hash", null);
            values.put("activation_expires_at", null);
            values.put("failed_attempts", 0);
            values.put("locked_until", null);
            values.put("password_changed_at", OffsetDateTime.now(ZoneOffset.UTC));
        }
        if (passwordReset || roleChanged || activeChanged
            || !Objects.equals(values.getOrDefault("patient_id", previous.get("patient_id")), previous.get("patient_id"))) {
            values.put("session_version", sessionVersion(previous.get("session_version")) + 1);
        }
        try {
            update("users", accountId, values);
        } catch (DuplicateKeyException error) {
            throw accountIdentityConflict(error);
        }
        var result = new LinkedHashMap<>(previous);
        result.putAll(values);
        log(administrator, passwordReset ? "RESET_PASSWORD" : "UPDATE", "users", accountId, safe(previous), safe(result));
        return Map.of("ok", true);
    }

    private ResponseStatusException accountIdentityConflict(DuplicateKeyException error) {
        return new ResponseStatusException(HttpStatus.CONFLICT, "That username is already in use. Choose a different username.", error);
    }

    private void prepareAccountProfile(Map<String, Object> account, Map<String, Object> previous, boolean createPatient,
        Map<String, Object> administrator) {
        Object role = account.getOrDefault("role", previous.get("role"));
        if (!"STAFF".equals(role)) account.put("clinical_notes_access", false);
        var profile = new LinkedHashMap<String, Object>();
        for (String field : List.of("consent", "consent_date")) {
            if (account.containsKey(field)) profile.put(field, account.remove(field));
        }
        if (!"PATIENT".equals(role)) {
            if (previous.get("patient_id") != null) {
                var patient = row("SELECT * FROM patients WHERE id=?", previous.get("patient_id"));
                for (String key : ACCOUNT_PROFILE_FIELDS) {
                    if (!account.containsKey(key)) account.put(key, patient.get(key));
                }
            }
            account.put("patient_id", null);
            return;
        }

        for (String field : ACCOUNT_PROFILE_FIELDS) {
            if (account.containsKey(field)) profile.put(field, account.remove(field));
        }
        if (account.containsKey("name")) profile.put("name", account.get("name"));
        Object patientId = account.getOrDefault("patient_id", previous.get("patient_id"));
        if (createPatient) {
            if (previous.get("patient_id") != null || patientId != null) {
                throw bad("Choose either a new patient record or an existing patient record.");
            }
            profile.putIfAbsent("name", previous.get("name"));
            if (profile.get("birth_date") == null) throw bad("Date of birth is required for a new patient record.");
            if (profile.get("mobile") == null) throw bad("Mobile number is required for a new patient record.");
            requirePatientConsent(profile);
            lockPatientRegistration(profile);
            long newPatientId = insert("patients", profile);
            account.put("patient_id", newPatientId);
            log(administrator, "CREATE", "patients", newPatientId, null, safe(profile));
            return;
        }
        if (patientId == null) throw bad("Link an existing patient record or choose to create a new patient record.");

        var patient = row("SELECT * FROM patients WHERE id=? FOR UPDATE", patientId);
        boolean newLink = !Objects.equals(patientId, previous.get("patient_id"));
        if (newLink && patient.get("archived_at") != null) throw bad("Select an active patient record.");
        if (newLink && counted("SELECT COUNT(*) FROM users WHERE patient_id=?", patientId) > 0) {
            throw new ResponseStatusException(HttpStatus.CONFLICT, "That patient record already has a login account.");
        }
        profile.entrySet().removeIf(field -> Objects.equals(patient.get(field.getKey()), field.getValue())
            || (field.getValue() instanceof LocalDate date && patient.get(field.getKey()) instanceof java.sql.Date saved
                && saved.toLocalDate().equals(date)));
        if (!profile.isEmpty() && patient.get("archived_at") != null) {
            throw bad("An archived patient record cannot be changed here.");
        }
        var merged = new LinkedHashMap<>(patient);
        merged.putAll(profile);
        if (newLink || profile.keySet().stream().anyMatch(Set.of("consent", "consent_date", "birth_date")::contains)) {
            requirePatientConsent(merged);
        }
        if (merged.get("birth_date") == null || merged.get("mobile") == null) {
            throw bad("The patient record requires a date of birth and mobile number.");
        }
        if (profile.keySet().stream().anyMatch(Set.of("name", "birth_date", "mobile", "email")::contains)) {
            lockPatientRegistration(merged, id(patientId));
        }
        if (!profile.isEmpty()) {
            update("patients", id(patientId), profile);
            log(administrator, "UPDATE", "patients", id(patientId), safe(patient), safe(merged));
        }
        account.put("name", merged.get("name"));
        account.put("patient_id", patientId);
    }

    private void requirePatientConsent(Map<String, Object> profile) {
        if (!truth(profile.get("consent"))) throw bad("Privacy consent is required for patient accounts.");
        LocalDate consentDate = localDate(profile.get("consent_date"));
        if (consentDate == null) throw bad("Enter the date privacy consent was given.");
        LocalDate birthDate = localDate(profile.get("birth_date"));
        if ((birthDate != null && consentDate.isBefore(birthDate)) || consentDate.isAfter(LocalDate.now(CLINIC_TIME_ZONE))) {
            throw bad("Consent date must be between the patient's birth date and today.");
        }
    }

    private void requireRemainingOwner(long accountId, boolean losingOwner, boolean losingAvailableOwner) {
        if (losingOwner && counted("SELECT COUNT(*) FROM users WHERE role='OWNER' AND id<>?", accountId) == 0) {
            throw new ResponseStatusException(HttpStatus.CONFLICT, "The last Owner account must be retained.");
        }
        if (losingAvailableOwner && counted("""
            SELECT COUNT(*) FROM users WHERE role='OWNER' AND active AND NOT must_change_password
                AND password_hash IS NOT NULL AND id<>?
            """, accountId) == 0) {
            throw new ResponseStatusException(HttpStatus.CONFLICT, "At least one active Owner with a completed password setup is required.");
        }
    }

    @GetMapping("/records/payments/{paymentId}/receipt")
    public Map<String, Object> paymentReceipt(@PathVariable long paymentId, HttpServletRequest request) {
        var a = actor(request);
        access("payments", a, false);
        access("bills", a, false);
        var payment = financeDates(patient(a)
            ? row(select("payments") + " WHERE pay.id=? AND b.patient_id=?", paymentId, a.get("patient_id"))
            : row(select("payments") + " WHERE pay.id=?", paymentId));
        var bill = financeDates(row(select("bills") + " WHERE b.id=?", payment.get("bill_id")));
        if (payment.get("service_name") == null) payment.put("service_name", bill.get("service_name"));
        payment.put("receipt_number", paymentId);
        if (patient(a)) {
            bill.remove("discount_source");
        } else {
            var creation = db.queryForList("""
                SELECT actor FROM audit_log WHERE record_type='payments' AND action='CREATE' AND record_id=?
                ORDER BY id LIMIT 1
                """, paymentId);
            if (!creation.isEmpty()) payment.put("recorded_by", creation.get(0).get("actor"));
        }
        log(a, "READ_RECEIPT", "payments", paymentId, null, null);
        return Map.of("payment", payment, "bill", bill);
    }

    @GetMapping("/records/bills/{billId}/payments")
    public List<Map<String, Object>> billPayments(@PathVariable long billId, HttpServletRequest request) {
        var a = actor(request);
        access("bills", a, false);
        access("payments", a, false);
        var sql = select("payments") + " WHERE pay.bill_id=?";
        var payments = patient(a)
            ? db.queryForList(sql + " AND b.patient_id=? ORDER BY pay.id DESC", billId, a.get("patient_id"))
            : db.queryForList(sql + " ORDER BY pay.id DESC", billId);
        return payments.stream().map(this::financeDates).toList();
    }

    @GetMapping("/records/{t}")
    public List<Map<String, Object>> records(@PathVariable
    String t, HttpServletRequest r) {
        var a = actor(r);
        var result = list(t, a);
        log(a, "READ", t, null, null, null);
        return result;
    }

    // ==================================================
    // TREATMENT NOTES AND PATIENT CLINICAL SUMMARY
    // ==================================================
    @GetMapping("/records/notes")
    public List<Map<String, Object>> notes(@RequestParam(name = "patientId", required = false) Long patientId,
        HttpServletRequest request) {
        var user = actor(request);
        access("notes", user, false);
        log(user, "READ", "notes", null, null, null);
        return treatmentNotes.list(patientId);
    }

    // ==================================================
    // EXERCISE LIBRARY AND HOME EXERCISE PROGRAMS
    // ==================================================
    @GetMapping("/records/programs/names")
    public List<String> exerciseProgramNames(HttpServletRequest request) {
        access("programs", actor(request), true);
        return db.queryForList("SELECT name FROM exercise_program_names ORDER BY name_key", String.class);
    }

    private List<Map<String, Object>> programRows(List<Map<String, Object>> rows) {
        return rows.stream().map(row -> {
            Map<String, Object> result = new LinkedHashMap<>(row);
            Object repetitions = result.remove("repetitions_text");
            if (repetitions != null) result.put("repetitions", repetitions);
            if (result.get("assigned_date") instanceof java.sql.Date assignedDate) {
                result.put("assigned_date", assignedDate.toLocalDate().toString());
            }
            return result;
        }).toList();
    }

    private String optionName(Object value, String label) {
        if (!(value instanceof String text)) throw bad(label + " is required");
        String name = text.replaceAll("(?U)\\s+", " ").strip();
        if (name.isEmpty() || name.length() > 255 || name.matches("(?i)others([.:]+)?")) {
            throw bad("Enter a valid " + label.toLowerCase(Locale.ROOT));
        }
        return name;
    }

    private String exerciseOptionKey(String name) {
        return Objects.requireNonNull(db.queryForObject("SELECT spine_motion.exercise_option_key(?)", String.class, name));
    }

    private void resolveProgramName(Map<String, Object> v, boolean custom) {
        String name = optionName(v.get("name"), "Program name");
        String key = exerciseOptionKey(name);
        if (custom) {
            db.update("INSERT INTO exercise_program_names (name_key,name) VALUES (?,?) ON CONFLICT (name_key) DO NOTHING", key, name);
        }
        var names = db.queryForList("SELECT name FROM exercise_program_names WHERE name_key=?", String.class, key);
        if (names.isEmpty()) throw bad("Select a saved program name or choose Others to add one.");
        v.put("name", names.get(0));
    }

    static void validateExerciseVideoUrl(@Nullable Object urlObj) {
        if (urlObj == null) return;
        String url = urlObj.toString().strip();
        if (url.isEmpty()) return;
        try {
            var uri = new java.net.URI(url);
            if ("https".equalsIgnoreCase(uri.getScheme()) && uri.getHost() != null && uri.getHost().contains(".")
                && uri.getRawUserInfo() == null && url.chars().noneMatch(c -> "<>\"'\\".indexOf(c) >= 0 || c == 96)
                && uri.getPort() <= 65535) return;
        } catch (java.net.URISyntaxException e) {
            // Malformed links get the same message as unsupported schemes.
        }
        throw new ResponseStatusException(HttpStatus.BAD_REQUEST, "Please enter a valid HTTPS exercise video URL.");
    }

    private void storePrescribedRepetitions(Map<String, Object> v) {
        if (!v.containsKey("repetitions")) return;
        String text = Objects.toString(v.get("repetitions"), "");
        if (text.length() > 100) throw bad("Repetitions is too long");
        BigDecimal number;
        try {
            number = new BigDecimal(text);
        } catch (NumberFormatException e) {
            v.put("repetitions", null);
            v.put("repetitions_text", text);
            return;
        }
        if (number.signum() < 0 || number.precision() - (long) number.scale() > 12
                || (number.signum() != 0 && number.stripTrailingZeros().scale() > 2)) {
            throw bad("Enter a non-negative repetition count with up to two decimal places, or a description.");
        }
        v.put("repetitions", number.signum() == 0 ? BigDecimal.ZERO : number);
        v.put("repetitions_text", null);
    }

    private List<Long> exercisesWithName(String key) {
        // Include historical duplicates without name keys, using the stable lowest ID.
        return db.queryForList("""
            SELECT id FROM exercises WHERE name_key=? OR
            (name_key IS NULL AND spine_motion.exercise_option_key(name)=?) ORDER BY id
            """, Long.class, key, key);
    }

    private void lockExerciseName(String key) {
        db.queryForList("SELECT pg_advisory_xact_lock(hashtextextended(?, 0))", "exercise-library:" + key);
    }

    private void validateExerciseLibraryRecord(Map<String, Object> v, @Nullable Map<String, Object> old) {
        validateExerciseVideoUrl(v.get("video_url"));
        if (Objects.toString(v.get("suggested_sets"), "").length() > 50
                || Objects.toString(v.get("suggested_repetitions"), "").length() > 100) {
            throw bad("Suggested sets or repetitions are too long");
        }
        if (v.containsKey("name") && (old == null || !Objects.equals(old.get("name"), v.get("name")))) {
            String name = optionName(v.get("name"), "Exercise name");
            String key = exerciseOptionKey(name);
            lockExerciseName(key);
            var matches = exercisesWithName(key);
            if (matches.stream().anyMatch(found -> old == null || id(old.get("id")) != found.longValue())
                && (old == null || !key.equals(exerciseOptionKey(old.get("name").toString())))) {
                throw new ResponseStatusException(HttpStatus.CONFLICT, "An exercise with this name already exists in the library.");
            }
            v.put("name", name);
            // A spelling or spacing change on an existing legacy duplicate must not claim another row's key.
            if (old == null || !key.equals(exerciseOptionKey(old.get("name").toString()))) v.put("name_key", key);
        }
    }

    private boolean resolveAssignmentExercise(Map<String, Object> v, Map<String, Object> body,
            Map<String, Object> actor, @Nullable Map<String, Object> old) {
        validateExerciseVideoUrl(v.get("video_url"));
        if (old != null && !v.containsKey("exercise_id") && !v.containsKey("custom_exercise_name")) return false;
        var custom = v.get("custom_exercise_name");
        if (old != null && custom != null && Objects.equals(custom, old.get("custom_exercise_name"))
            && v.get("exercise_id") == null && old.get("exercise_id") == null
            && !body.containsKey("custom_exercise_category")) {
            v.remove("custom_exercise_name");
            v.remove("exercise_id");
            return false;
        }
        if (custom == null) {
            if (v.get("exercise_id") == null) throw bad("Exercise is required");
            if (counted("SELECT COUNT(*) FROM exercises WHERE id=?", v.get("exercise_id")) == 0) {
                throw bad("Selected exercise does not exist");
            }
            v.put("custom_exercise_name", null);
            return false;
        }
        if (v.get("exercise_id") != null) throw bad("Select an existing exercise or enter a custom exercise name.");
        access("exercises", actor, false);
        String name = optionName(custom, "Exercise name");
        String key = exerciseOptionKey(name);
        lockExerciseName(key);
        var existing = exercisesWithName(key);
        boolean reused = !existing.isEmpty();
        long exerciseId;
        if (reused) {
            exerciseId = existing.get(0);
        } else {
            access("exercises", actor, true);
            var library = new LinkedHashMap<String, Object>();
            library.put("name", name);
            library.put("name_key", key);
            if (!(body.get("custom_exercise_category") instanceof String category)
                || category.isBlank() || category.strip().length() > 255) throw bad("Enter a valid exercise category");
            library.put("category", category.strip());
            if (!(body.get("custom_exercise_instructions") instanceof String instructions) || instructions.isBlank()) {
                throw bad("Reusable exercise instructions are required");
            }
            library.put("instructions", instructions.strip());
            library.put("suggested_sets", v.get("sets") == null ? null : dec(v.get("sets")).stripTrailingZeros().toPlainString());
            library.put("suggested_repetitions", v.get("repetitions"));
            library.put("suggested_duration", v.get("duration"));
            library.put("suggested_frequency", v.get("frequency"));
            library.put("video_url", v.get("video_url"));
            if (Objects.toString(library.get("suggested_repetitions"), "").length() > 100) {
                throw bad("Repetitions is too long");
            }
            exerciseId = insert("exercises", library);
            log(actor, "CREATE", "exercises", exerciseId, null, safe(library));
        }
        v.put("exercise_id", exerciseId);
        v.put("custom_exercise_name", null);
        return reused;
    }

    @GetMapping("/records/notes/{noteId}")
    public Map<String, Object> treatmentNote(@PathVariable long noteId, HttpServletRequest request) {
        var user = actor(request);
        access("notes", user, false);
        var note = treatmentNotes.detail(noteId);
        log(user, "READ", "notes", noteId, null, null);
        return note;
    }

    @GetMapping("/records/notes/appointment-links")
    public List<Map<String, Object>> treatmentNoteLinks(HttpServletRequest request) {
        access("notes", actor(request), false);
        return treatmentNotes.appointmentLinks();
    }

    @GetMapping("/records/notes/options")
    public Map<String, Object> treatmentNoteOptions(
        @RequestParam(name = "patientId", required = false) Long patientId,
        @RequestParam(name = "patientsOnly", defaultValue = "false") boolean patientsOnly,
        HttpServletRequest request) {
        var user = actor(request);
        access("notes", user, true);
        access("patients", user, false);
        access("appointments", user, false);
        boolean programs = owner(user) || Set.of("view", "edit").contains(
            Objects.toString(((Map<?, ?>) user.get("permissions")).get("programs"), "none"));
        return treatmentNotes.options(programs, patientId, patientsOnly);
    }

    @PostMapping("/records/notes/import")
    @Transactional
    public Map<String, Long> importTreatmentNote(@RequestBody Map<String, Object> input, HttpServletRequest request) {
        var user = actor(request);
        if (!owner(user)) throw denied();
        long id = treatmentNotes.save(null, input, user, true);
        log(user, "IMPORT", "notes", id, null, null);
        return Map.of("id", id);
    }

    @PostMapping("/records/notes/{noteId}/amendments")
    @Transactional
    public Map<String, Long> amendTreatmentNote(@PathVariable long noteId, @RequestBody Map<String, Object> input,
        HttpServletRequest request) {
        var user = actor(request);
        access("notes", user, true);
        long amendmentId = treatmentNotes.amend(noteId, input, user);
        log(user, "AMEND", "notes", noteId, null, Map.of("amendment_id", amendmentId));
        return Map.of("id", amendmentId);
    }

    @GetMapping("/patient/treatment-summaries")
    public List<Map<String, Object>> patientTreatmentSummaries(HttpServletRequest request) {
        var user = actor(request);
        if (!patient(user) || user.get("patient_id") == null) throw denied();
        return treatmentNotes.shared(user.get("patient_id"));
    }

    @GetMapping("/appointments/sync")
    public List<Map<String, Object>> syncPatientAppointments(HttpServletRequest request) {
        var a = actor(request);
        if (!patient(a)) throw denied();
        return list("appointments", a);
    }

    @GetMapping("/appointments/{appointmentId}")
    Map<String, Object> patientAppointment(@PathVariable long appointmentId, HttpServletRequest request) {
        var a = actor(request);
        if (!patient(a) || a.get("patient_id") == null) throw denied();
        return row(select("appointments") + """
            WHERE a.id=? AND a.patient_id=?
              AND EXISTS (SELECT 1 FROM patients p WHERE p.id=a.patient_id AND p.archived_at IS NULL)
            """, appointmentId, a.get("patient_id"));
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
        return visibleMessages(a, conversationPatientId, true);
    }

    @GetMapping("/messages/workspace")
    @Transactional(readOnly = true, isolation = org.springframework.transaction.annotation.Isolation.REPEATABLE_READ)
    public Map<String, Object> messageWorkspace(@RequestParam(name = "patient_id", required = false) Long patientId,
            HttpServletRequest request) {
        var a = actor(request);
        access("messages", a, false);
        boolean patientWorkspace = patient(a);
        if (patientWorkspace) patientId = id(a.get("patient_id"));
        else access("patients", a, false);
        String sql = """
            SELECT p.id,p.name,latest.id AS last_message_id,latest.preview,latest.sent_at,
                   unread.unread_count,patient_user.id AS profile_user_id, picture.updated_at AS profile_picture_updated_at
            FROM patients p
            """ + PATIENT_PROFILE_JOINS + """
            LEFT JOIN LATERAL (
                SELECT m.id,CASE WHEN m.deleted_at IS NULL THEN LEFT(m.message,120)
                                 ELSE 'This message was deleted.' END AS preview,
                       m.created_at AT TIME ZONE 'UTC' AS sent_at
                FROM messages m
                WHERE m.patient_id=p.id AND """ + " " + MESSAGE_VISIBLE + """
                ORDER BY m.id DESC LIMIT 1
            ) latest ON true
            CROSS JOIN LATERAL (
                SELECT COUNT(*) AS unread_count FROM messages m
                WHERE m.patient_id=p.id AND m.seen_at IS NULL AND m.deleted_at IS NULL
                  AND m.sender_side=? AND """ + " " + MESSAGE_VISIBLE + """
            ) unread
            WHERE p.archived_at IS NULL
            """;
        var args = new ArrayList<Object>(List.of(a.get("id"), patientWorkspace ? "CLINIC" : "PATIENT", a.get("id")));
        if (patientWorkspace) {
            sql += " AND p.id=?";
            args.add(patientId);
        }
        var recipients = db.queryForList(sql + " ORDER BY lower(p.name),p.id", args.toArray());
        String pending = """
            SELECT m.id FROM messages m JOIN patients p ON p.id=m.patient_id
            WHERE p.archived_at IS NULL AND m.delivered_at IS NULL AND m.deleted_at IS NULL
              AND m.sender_side=? AND """ + " " + MESSAGE_VISIBLE
            + (patientWorkspace ? " AND m.patient_id=?" : "") + " ORDER BY m.id LIMIT 100";
        var pendingArgs = new ArrayList<Object>(List.of(patientWorkspace ? "CLINIC" : "PATIENT", a.get("id")));
        if (patientWorkspace) pendingArgs.add(patientId);
        return Map.of("patients", recipients, "messages", patientId == null ? List.of() : visibleMessages(a, patientId, true),
            "pending_delivery_ids", db.queryForList(pending, Long.class, pendingArgs.toArray()));
    }

    @PutMapping("/messages/{messageId}")
    @Transactional
    public Map<String, Object> editMessage(@PathVariable long messageId, @RequestBody Map<String, Object> body,
            HttpServletRequest request) {
        var a = actor(request);
        access("messages", a, true);
        if (!(body.get("message") instanceof String supplied) || supplied.isBlank()) throw bad("Enter a message.");
        if (!(body.get("revision") instanceof Integer revision) || revision < 0) throw bad("A message revision is required.");
        String text = supplied.strip();
        var current = messageForChange(messageId, a);
        requireMessageOwner(current, a);
        if (current.get("deleted_at") != null || !revision.equals(current.get("revision"))) {
            throw new ResponseStatusException(HttpStatus.CONFLICT, "This message changed. Close the editor and try again.");
        }
        if (text.equals(current.get("message"))) return Map.of("revision", revision);
        db.update("""
            INSERT INTO message_revisions(message_id,revision,previous_message,editor_id) VALUES (?,?,?,?)
            """, messageId, revision, current.get("message"), a.get("id"));
        var updated = row("""
            UPDATE messages SET message=?, edited_at=clock_timestamp(), revision=revision+1 WHERE id=?
            RETURNING revision,edited_at
            """, text, messageId);
        log(a, "EDIT_MESSAGE", "messages", messageId, null, Map.of("revision", revision + 1));
        return updated;
    }

    @DeleteMapping("/messages/{messageId}")
    @Transactional
    public Map<String, Boolean> removeMessage(@PathVariable long messageId, @RequestParam String scope,
            HttpServletRequest request) {
        var a = actor(request);
        access("messages", a, true);
        if (!Set.of("me", "everyone").contains(scope)) throw bad("Select a deletion scope.");
        var message = messageForChange(messageId, a);
        if ("me".equals(scope)) {
            if (db.update("INSERT INTO message_hides(user_id,message_id) VALUES (?,?) ON CONFLICT DO NOTHING",
                    a.get("id"), messageId) > 0) {
                log(a, "HIDE_MESSAGE", "messages", messageId, null, null);
            }
        } else {
            requireMessageOwner(message, a);
            if (db.update("UPDATE messages SET deleted_at=clock_timestamp(),deleted_by=? WHERE id=? AND deleted_at IS NULL",
                    a.get("id"), messageId) > 0) {
                log(a, "DELETE_MESSAGE_FOR_EVERYONE", "messages", messageId, null, null);
            }
        }
        return Map.of("ok", true);
    }

    @DeleteMapping("/messages/conversations/{patientId}")
    @Transactional
    public Map<String, Boolean> removeConversation(@PathVariable long patientId, HttpServletRequest request) {
        var a = actor(request);
        access("messages", a, true);
        requireConversationAccess(a, patientId);
        int hidden = db.update("""
            INSERT INTO message_hides(user_id,message_id)
            SELECT ?,m.id FROM messages m
            WHERE m.patient_id=? ORDER BY m.id
            ON CONFLICT DO NOTHING
            """, a.get("id"), patientId);
        if (hidden > 0) log(a, "HIDE_CONVERSATION", "messages", null, null, Map.of("patient_id", patientId, "hidden", hidden));
        return Map.of("ok", true);
    }

    private Map<String, Object> messageForChange(long messageId, Map<String, Object> a) {
        return row("""
            SELECT m.sender_id,m.message,m.revision,m.deleted_at
            FROM messages m JOIN patients p ON p.id=m.patient_id
            WHERE m.id=? AND p.archived_at IS NULL
            """ + (patient(a) ? " AND m.patient_id=?" : "") + " FOR KEY SHARE OF p FOR NO KEY UPDATE OF m",
            patient(a) ? new Object[]{messageId, a.get("patient_id")} : new Object[]{messageId});
    }

    private void requireConversationAccess(Map<String, Object> a, long patientId) {
        if (patient(a) && id(a.get("patient_id")) != patientId) throw denied();
        requireActivePatient(patientId);
    }

    private void requireMessageOwner(Map<String, Object> message, Map<String, Object> a) {
        if (message.get("sender_id") == null || id(message.get("sender_id")) != id(a.get("id"))) throw denied();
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
            + "AND m.sender_side=? AND m.deleted_at IS NULL "
            + "AND EXISTS (SELECT 1 FROM patients p WHERE p.id=m.patient_id AND p.archived_at IS NULL) AND "
            + MESSAGE_VISIBLE + patientConstraint + unacknowledged;
        var arguments = new ArrayList<Object>(messageIds);
        arguments.add(recipientSide);
        arguments.add(a.get("id"));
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
        db.update("UPDATE \"" + t + "\" SET " + String.join(",", b.keySet().stream().map((k) -> "\"" + k + "\"=?").toList()) + " WHERE id=?", args.toArray(size -> new @Nullable Object[size]));
    }

    private Map<String, Object> safe(Map<String, Object> b) {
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

    private String normalizePatientName(String name) {
        String normalized = name.replaceAll("(?U)\\s+", " ").trim();
        if (normalized.isEmpty()) throw bad("Full name is required");
        return normalized;
    }

    private void lockPatientRegistration(Map<String, Object> patient) {
        lockPatientRegistration(patient, null);
    }

    private void lockPatientRegistration(Map<String, Object> patient, @Nullable Long existingId) {
        // Serialize registration for the same date of birth before checking matching identities.
        db.queryForList("SELECT pg_advisory_xact_lock(40521, CAST(? AS date) - DATE '1900-01-01')",
            patient.get("birth_date"));
        if (matchingPatient(patient, existingId).isPresent()) {
            throw new ResponseStatusException(HttpStatus.CONFLICT,
                "A matching patient record already exists. Contact the clinic if you need help accessing it.");
        }
    }

    private Optional<Object> matchingPatient(Map<String, Object> patient, @Nullable Long existingId) {
        String digits = patient.get("mobile").toString().replaceAll("[^0-9]", "");
        var duplicate = db.queryForList("""
            SELECT id FROM patients
            WHERE lower(btrim(regexp_replace(name, '[[:space:]]+', ' ', 'g')))=lower(?)
              AND birth_date=? AND id IS DISTINCT FROM ?
              AND (right(regexp_replace(mobile, '[^0-9]', '', 'g'), 10)=?
                   OR lower(NULLIF(btrim(email), ''))=lower(?))
            LIMIT 1
            """, normalizePatientName(patient.get("name").toString()), patient.get("birth_date"), existingId,
            digits.substring(Math.max(0, digits.length() - 10)), patient.get("email"));
        return duplicate.stream().findFirst().map(row -> row.get("id"));
    }

    private String newActivationCode() {
        byte[] random = new byte[24];
        ACTIVATION_RANDOM.nextBytes(random);
        return Base64.getUrlEncoder().withoutPadding().encodeToString(random);
    }

    private byte[] activationHash(String code) {
        try {
            return MessageDigest.getInstance("SHA-256").digest(code.getBytes(StandardCharsets.UTF_8));
        } catch (NoSuchAlgorithmException e) {
            throw new IllegalStateException("SHA-256 is unavailable", e);
        }
    }

    private Map<String, Object> initialPatientCredentials(Object username, String code) {
        return Map.of("username", username, "temporaryPassword", TEMPORARY_PATIENT_PASSWORD,
            "activationCode", code, "role", "PATIENT");
    }

    private Map<String, Object> provisionPatientAccount(long patientId, String name, Map<String, Object> actor) {
        return provisionPatientAccount(patientId, name, actor, false);
    }

    private Map<String, Object> provisionPatientAccount(long patientId, String name, Map<String, Object> actor, boolean managed) {
        String base = normalizePatientName(name);
        String temporaryPassword = managed ? newActivationCode() : TEMPORARY_PATIENT_PASSWORD;
        String passwordHash = enc.encode(temporaryPassword);
        String code = managed ? "" : newActivationCode();
        byte[] codeHash = managed ? null : activationHash(code);
        for (int number = 1; ; number++) {
            String suffix = number == 1 ? "" : " " + number;
            int baseLength = base.offsetByCodePoints(0, Math.min(base.codePointCount(0, base.length()), 255 - suffix.length()));
            String username = base.substring(0, baseLength).stripTrailing() + suffix;
            var inserted = db.queryForList("""
                INSERT INTO users(username,name,role,patient_id,active,password_hash,must_change_password,
                    activation_code_hash,activation_expires_at,managed_password_reset)
                VALUES (?,?,'PATIENT',?,true,?,true,?,CASE WHEN ? THEN NULL ELSE CURRENT_TIMESTAMP + INTERVAL '24 hours' END,?)
                ON CONFLICT DO NOTHING
                RETURNING id
                """, username, name, patientId, passwordHash, codeHash, managed, managed);
            if (!inserted.isEmpty()) {
                log(actor, "PROVISION_PATIENT_ACCOUNT", "users", id(inserted.get(0).get("id")), null,
                    Map.of("patient_id", patientId, "username", username));
                return managed ? Map.of("username", username, "temporaryPassword", temporaryPassword) : initialPatientCredentials(username, code);
            }
            if (counted("SELECT COUNT(*) FROM users WHERE patient_id=?", patientId) > 0) {
                throw new ResponseStatusException(HttpStatus.CONFLICT, "That patient record already has a login account.");
            }
            if (counted("SELECT COUNT(*) FROM users WHERE lower(username)=lower(?)", username) == 0) {
                throw new ResponseStatusException(HttpStatus.CONFLICT, "A database constraint prevented creating the patient login.");
            }
        }
    }

    private Map<String, Object> activePatientForAccount(long patientId, boolean lock) {
        if (lock) return row("SELECT name FROM patients WHERE id=? AND archived_at IS NULL FOR UPDATE", patientId);
        return row("SELECT name FROM patients WHERE id=? AND archived_at IS NULL", patientId);
    }

    @GetMapping("/records/patients/{patientId}/account")
    public Map<String, String> patientAccountStatus(@PathVariable long patientId, HttpServletRequest request) {
        access("patients", actor(request), true);
        activePatientForAccount(patientId, false);
            var accounts = db.queryForList("SELECT active,role,patient_id,must_change_password,managed_password_reset FROM users WHERE patient_id=?", patientId);
        if (accounts.isEmpty()) return Map.of("status", "unlinked");
        return Map.of("status", pendingPatientAccount(accounts.get(0)) ? "pending" : "linked");
    }

    @PostMapping("/records/patients/{patientId}/account")
    @Transactional
    public Map<String, Object> createPatientAccount(@PathVariable long patientId, HttpServletRequest request) {
        var actor = actor(request);
        access("patients", actor, true);
        var patient = activePatientForAccount(patientId, true);
        if (counted("SELECT COUNT(*) FROM users WHERE patient_id=?", patientId) > 0) {
            throw new ResponseStatusException(HttpStatus.CONFLICT, "This patient already has a linked account.");
        }
        return provisionPatientAccount(patientId, patient.get("name").toString(), actor);
    }

    @PostMapping("/records/patients/{patientId}/activation-code")
    @Transactional
    public Map<String, Object> replaceActivationCode(@PathVariable long patientId, HttpServletRequest request) {
        var actor = actor(request);
        access("patients", actor, true);
        activePatientForAccount(patientId, true);
        var user = row("""
            SELECT id,username,active,role,patient_id,must_change_password,managed_password_reset FROM users WHERE patient_id=? FOR UPDATE
            """, patientId);
        if (!pendingPatientAccount(user)) {
            throw new ResponseStatusException(HttpStatus.CONFLICT, "This account is inactive or no longer needs activation.");
        }
        String code = newActivationCode();
        db.update("""
            UPDATE users SET activation_code_hash=?,activation_expires_at=CURRENT_TIMESTAMP + INTERVAL '24 hours' WHERE id=?
            """, activationHash(code), user.get("id"));
        log(actor, "REISSUE_PATIENT_ACTIVATION", "users", id(user.get("id")), null, Map.of("patient_id", patientId));
        return initialPatientCredentials(user.get("username"), code);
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
            if (!"https".equalsIgnoreCase(uri.getScheme()) || uri.getHost() == null
                || uri.getRawUserInfo() != null || uri.getPort() > 65535) {
                throw bad("Meeting link must be a valid HTTPS URL without embedded credentials.");
            }
        } catch (java.net.URISyntaxException e) {
            throw bad("Meeting link must be a valid HTTPS URL without embedded credentials.");
        }
    }

    private void checkAppointment(Map<String, Object> b, Long ignore) {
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

    private void snapshotAppointmentService(Map<String, Object> values, Map<String, Object> submitted) {
        var matches = db.queryForList("SELECT id,name,rate FROM services WHERE id=? AND active AND rate BETWEEN 0 AND 999999999999.99 FOR SHARE", values.get("service_id"));
        if (matches.isEmpty()) throw bad("Choose an active service configured in Services and rates.");
        var service = matches.get(0);
        String name = String.valueOf(service.get("name")).trim();
        int duplicateCount = counted("SELECT COUNT(*) FROM services WHERE LOWER(BTRIM(name))=LOWER(BTRIM(?))", name);
        if (duplicateCount > 1) {
            throw new ResponseStatusException(HttpStatus.CONFLICT,
                "Duplicate service records exist in Services and rates");
        }
        BigDecimal rate = dec(service.get("rate"));
        if (submitted.get("expected_service_rate") != null && rate.compareTo(dec(submitted.get("expected_service_rate"))) != 0) {
            throw new ResponseStatusException(HttpStatus.CONFLICT, "The service rate changed. Review the current rate before saving the appointment.");
        }
        values.put("service_name_snapshot", name);
        values.put("service_rate", rate);
    }

    private void requireActivePatient(Object patientId) {
        // Hold the reference until commit so creation and archival cannot race.
        if (db.queryForList("SELECT id FROM patients WHERE id=? AND archived_at IS NULL FOR KEY SHARE", patientId).isEmpty()) {
            throw bad("The selected patient was not found or is no longer active");
        }
    }

    private void ensureUniqueServiceName(Map<String, Object> values, Long ignoreId) {
        if (!values.containsKey("name") || values.get("name") == null) return;
        String name = values.get("name").toString();
        if (name.codePoints().noneMatch(Character::isLetterOrDigit) || name.codePoints().anyMatch(Character::isISOControl)) {
            throw bad("Enter a valid service name.");
        }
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

    private void ensureUniqueExpenseCategory(Map<String, Object> values, @Nullable Object oldName, long ignoreId) {
        if (!values.containsKey("name") || Objects.equals(values.get("name"), oldName)) return;
        String name = values.get("name").toString();
        if (name.codePoints().noneMatch(Character::isLetterOrDigit) || name.codePoints().anyMatch(Character::isISOControl)) {
            throw bad("Enter a valid expense category name.");
        }
        if (oldName instanceof String previous && name.equalsIgnoreCase(previous.strip())) return;
        db.queryForList("SELECT pg_advisory_xact_lock(hashtext('spine_motion.categories'), hashtext(lower(btrim(?))))", name);
        if (counted("SELECT COUNT(*) FROM categories WHERE lower(btrim(name))=lower(btrim(?)) AND id<>?", name, ignoreId) > 0) {
            throw new ResponseStatusException(HttpStatus.CONFLICT, "An expense category with this name already exists.");
        }
    }

    private String requireExpenseCategoryStatus(Object value) {
        try {
            return ExpenseCategoryStatus.require(value);
        } catch (IllegalArgumentException e) {
            throw bad("Choose a valid expense category status.");
        }
    }

    private void requireActiveExpenseCategory(Object categoryId) {
        if (db.queryForList("SELECT id FROM categories WHERE id=? AND status='Active' FOR SHARE", categoryId).isEmpty()) {
            throw bad("Select an active expense category.");
        }
    }

    private record RecurringPause(LocalDate pausedOn, @Nullable LocalDate resumedOn) {}

    private @Nullable LocalDate localDate(@Nullable Object value) {
        if (value == null) return null;
        if (value instanceof java.sql.Date date) return date.toLocalDate();
        if (value instanceof LocalDate date) return date;
        return LocalDate.parse(value.toString());
    }

    private List<RecurringPause> recurringPausePeriods(long recurringId) {
        return db.queryForList("""
            SELECT paused_on,resumed_on FROM recurring_pause_periods
            WHERE recurring_id=? ORDER BY paused_on,id
            """, recurringId).stream().map(period -> new RecurringPause(
                Objects.requireNonNull(localDate(period.get("paused_on"))),
                localDate(period.get("resumed_on"))
            )).toList();
    }

    private Set<LocalDate> recurringPaidDates(long recurringId) {
        return db.queryForList("""
            SELECT recurring_due_date FROM expenses
            WHERE recurring_id=? AND recurring_due_date IS NOT NULL
            """, java.sql.Date.class, recurringId).stream()
            .map(date -> Objects.requireNonNull(date).toLocalDate())
            .collect(java.util.stream.Collectors.toSet());
    }

    private LocalDate nextUnpaidOccurrence(LocalDate start, String frequency, int anchorDay,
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
        throw bad("This recurring schedule has too many consecutive occurrences to update safely.");
    }

    private void requireUnpaidRecurringOccurrence(Map<String, Object> schedule, LocalDate dueDate) {
        long recurringId = id(schedule.get("id"));
        LocalDate firstUnpaid = Objects.requireNonNull(localDate(schedule.get("next_due")));
        String frequency = Objects.toString(schedule.get("frequency"), "");
        int anchorDay = schedule.get("anchor_day") instanceof Number day
            ? day.intValue() : Objects.requireNonNull(localDate(schedule.get("first_due"))).getDayOfMonth();
        LocalDate endDate = localDate(schedule.get("end_date"));
        LocalDate today = LocalDate.now(CLINIC_TIME_ZONE);
        if (dueDate.isAfter(today) || dueDate.isBefore(firstUnpaid)
            || endDate != null && dueDate.isAfter(endDate)) {
            throw new ResponseStatusException(HttpStatus.CONFLICT, "Select an unpaid scheduled occurrence that is due.");
        }
        boolean archived = truth(schedule.get("archived"));
        LocalDate archivedOn = localDate(schedule.get("archived_on"));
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

    // ==================================================
    // EXPENSE AND RECURRING EXPENSE PROCESSING
    // ==================================================
    @PostMapping(path = "/records/expenses", consumes = MediaType.MULTIPART_FORM_DATA_VALUE)
    @Transactional(rollbackFor = java.io.IOException.class)
    public Map<String, Object> createExpenseWithReceipt(@RequestPart("record") Map<String, Object> record,
            @RequestPart("receipt") MultipartFile receipt, HttpServletRequest request) throws java.io.IOException {
        var a = actor(request);
        access("expenses", a, true);
        return recordExpense(a, record, readExpenseUpload(receipt));
    }

    @PutMapping(path = "/records/expenses/{expenseId}", consumes = MediaType.MULTIPART_FORM_DATA_VALUE)
    @Transactional(rollbackFor = java.io.IOException.class)
    public Map<String, Boolean> editExpenseWithReceipt(@PathVariable long expenseId,
            @RequestPart("record") Map<String, Object> record,
            @RequestPart("receipt") MultipartFile receipt, HttpServletRequest request) throws java.io.IOException {
        var a = actor(request);
        access("expenses", a, true);
        var upload = readExpenseUpload(receipt);
        if (truth(record.get("remove_receipt"))) throw bad("Choose replacement or removal for this receipt.");
        var values = new LinkedHashMap<>(record);
        values.put("receipt_name", upload.name());
        var result = edit("expenses", expenseId, values, request);
        saveExpenseReceipt(a, expenseId, upload);
        return result;
    }

    private record ExpenseUpload(String name, MediaType type, byte[] bytes) {}

    private ExpenseUpload readExpenseUpload(MultipartFile receipt) throws java.io.IOException {
        if (receipt.isEmpty() || receipt.getSize() > 5 * 1024 * 1024) {
            throw bad("Choose a receipt file up to 5 MB");
        }
        String name = Objects.toString(receipt.getOriginalFilename(), "").replace('\\', '/');
        name = name.substring(name.lastIndexOf('/') + 1).replaceAll("[\\p{Cntrl}]", "").trim();
        if (name.isBlank() || name.length() > 255) throw bad("Enter a valid receipt filename");
        byte[] bytes = receipt.getBytes();
        var type = expenseReceiptType(bytes);
        String extension = name.substring(name.lastIndexOf('.') + 1).toLowerCase(Locale.ROOT);
        if (!(type.equals(MediaType.APPLICATION_PDF) && extension.equals("pdf")
            || type.equals(MediaType.IMAGE_JPEG) && Set.of("jpg", "jpeg").contains(extension)
            || type.equals(MediaType.IMAGE_PNG) && extension.equals("png"))) {
            throw bad("Upload a valid PDF, JPG, or PNG receipt with a matching filename extension.");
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

    private void saveExpenseReceipt(Map<String, Object> actor, long expenseId, ExpenseUpload upload) {
        db.update("""
            INSERT INTO expense_receipts(expense_id,file_name,content,content_type,uploaded_at) VALUES (?,?,?,?,CURRENT_TIMESTAMP)
            ON CONFLICT(expense_id) DO UPDATE SET file_name=EXCLUDED.file_name,content=EXCLUDED.content,
                content_type=EXCLUDED.content_type,uploaded_at=EXCLUDED.uploaded_at
            """, expenseId, upload.name(), upload.bytes(), upload.type().toString());
        log(actor, "ATTACH", "expenses", expenseId, null, Map.of("receipt_name", upload.name()));
    }

    @GetMapping("/records/expenses/{expenseId}")
    public Map<String, Object> expenseDetail(@PathVariable long expenseId, HttpServletRequest request) {
        var a = actor(request);
        access("expenses", a, false);
        var expense = financeDates(row(select("expenses") + " WHERE e.id=?", expenseId));
        var creation = db.queryForList("""
            SELECT actor FROM audit_log WHERE record_type='expenses' AND action='CREATE' AND record_id=? ORDER BY id LIMIT 1
            """, expenseId);
        if (!creation.isEmpty()) expense.put("recorded_by", creation.get(0).get("actor"));
        log(a, "READ", "expenses", expenseId, null, null);
        return expense;
    }

    @GetMapping("/records/expenses/{expenseId}/receipt")
    public ResponseEntity<byte[]> expenseReceipt(@PathVariable long expenseId, HttpServletRequest request) {
        var a = actor(request);
        access("expenses", a, false);
        var receipt = row("SELECT file_name,content FROM expense_receipts WHERE expense_id=?", expenseId);
        byte[] bytes = (byte[])receipt.get("content");
        log(a, "READ_RECEIPT", "expenses", expenseId, null, null);
        return ResponseEntity.ok()
            .contentType(expenseReceiptType(bytes))
            .cacheControl(CacheControl.noStore())
            .header("X-Content-Type-Options", "nosniff")
            .header(HttpHeaders.CONTENT_DISPOSITION, ContentDisposition.attachment()
                .filename((String)receipt.get("file_name"), StandardCharsets.UTF_8).build().toString())
            .body(bytes);
    }

    private Map<String, Object> recordExpense(Map<String, Object> actor, Map<String, Object> body, @Nullable ExpenseUpload upload) {
        return recordExpense(actor, body, upload, false);
    }

    private Map<String, Object> recordExpense(Map<String, Object> actor, Map<String, Object> body,
        @Nullable ExpenseUpload upload, boolean historicalBatch) {
        var values = clean("expenses", body, true);
        if (historicalBatch && values.containsKey("receipt_name")) values.put("source_receipt_name", values.remove("receipt_name"));
        if (dec(values.get("amount")).signum() <= 0) throw bad("Please enter a valid expense amount greater than ₱0.00.");
        if (upload != null) values.put("receipt_name", upload.name());
        Long recurringId = body.get("recurring_id") == null ? null : id(body.get("recurring_id"));
        if (recurringId != null) {
            access("recurring", actor, true);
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
                throw bad("Invalid expense request ID. Reopen the form and try again.");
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
        if (historicalBatch) row("SELECT id FROM categories WHERE id=? FOR SHARE", values.get("category_id"));
        else requireActiveExpenseCategory(values.get("category_id"));
        Map<String, Object> schedule = null;
        if (recurringId != null) {
            schedule = row("SELECT * FROM recurring WHERE id=? FOR UPDATE", recurringId);
            requireUnpaidRecurringOccurrence(schedule, Objects.requireNonNull(localDate(values.get("recurring_due_date"))));
        }
        long expenseId = insert("expenses", values);
        log(actor, "CREATE", "expenses", expenseId, null, safe(values));
        if (upload != null) saveExpenseReceipt(actor, expenseId, upload);
        if (recurringId != null && schedule != null) {
            LocalDate oldNextDue = Objects.requireNonNull(localDate(schedule.get("next_due")));
            LocalDate endDate = localDate(schedule.get("end_date"));
            LocalDate archivedOn = localDate(schedule.get("archived_on"));
            if (truth(schedule.get("archived")) && archivedOn != null
                && (endDate == null || archivedOn.isBefore(endDate))) endDate = archivedOn;
            LocalDate next = nextUnpaidOccurrence(oldNextDue,
                Objects.toString(schedule.get("frequency"), ""),
                ((Number) schedule.get("anchor_day")).intValue(), endDate,
                recurringPausePeriods(recurringId), recurringPaidDates(recurringId), true);
            db.update("UPDATE recurring SET next_due=? WHERE id=?", next, recurringId);
            log(actor, "ADVANCE", "recurring", recurringId,
                Map.of("next_due", oldNextDue.toString()), Map.of("next_due", next.toString()));
        }
        return Map.of("id", expenseId);
    }

    private void validateReminder(Map<String, Object> values, Map<String, Object> candidate, Long id) {
        if (!(candidate.get("active") instanceof Boolean)) throw bad("Choose an active or inactive reminder status.");
        if (id != null && values.size() == 1 && Boolean.FALSE.equals(values.get("active"))) return;
        int minutes = ReminderTemplates.minutes(candidate.get("minutes_before"));
        ReminderTemplates.channel(candidate.get("channel"));
        String template = ReminderTemplates.body(candidate.get("template"));
        ReminderTemplates.renderNotification(template, ReminderTemplates.SAMPLE);
        if (Boolean.TRUE.equals(candidate.get("appointment_specific"))) {
            var target = db.queryForList("""
                SELECT ((a.visit_date+a.visit_time) AT TIME ZONE 'Asia/Manila') - (? * INTERVAL '1 minute')
                    >= CURRENT_TIMESTAMP - INTERVAL '2 hours' AS within_window
                FROM appointments a JOIN patients p ON p.id=a.patient_id
                WHERE a.id=? AND p.id=? AND p.archived_at IS NULL AND
                """ + ReminderApi.ACTIVE_RECIPIENT + " AND " + ReminderApi.ELIGIBLE_APPOINTMENT + " FOR SHARE OF a,p",
                minutes, candidate.get("target_appointment_id"), candidate.get("target_patient_id"));
            if (target.isEmpty()) throw bad("Select an eligible upcoming appointment for this patient with an active Patient account.");
            if (!Boolean.TRUE.equals(target.get(0).get("within_window"))) {
                throw bad("This reminder time is outside the two-hour catch-up window. Choose a shorter interval.");
            }
        } else if (Boolean.TRUE.equals(candidate.get("active"))) {
            db.queryForList("SELECT pg_advisory_xact_lock(hashtext('spine_motion.reminder_rules'))");
            if (counted("""
                SELECT COUNT(*) FROM reminders WHERE active AND channel='In-App'
                  AND NOT appointment_specific AND minutes_before=? AND id<>?
                """,
                minutes, id == null ? -1L : id) > 0) {
                throw new ResponseStatusException(HttpStatus.CONFLICT, "An active reminder already uses this timing.");
            }
        }
    }

    private void reminderTarget(Map<String, Object> input, Map<String, Object> values, Map<String, Object> old) {
        if (!input.containsKey("target_patient_id") && !input.containsKey("target_appointment_id")) return;
        if (old != null && !Boolean.TRUE.equals(old.get("appointment_specific"))) {
            throw bad("A clinic-wide rule must remain clinic-wide.");
        }
        long patientId = id(input.get("target_patient_id"));
        long appointmentId = id(input.get("target_appointment_id"));
        if (patientId < 1 || appointmentId < 1) throw bad("Select a patient and an appointment.");
        values.put("appointment_specific", true);
        values.put("target_patient_id", patientId);
        values.put("target_appointment_id", appointmentId);
    }

    private ResponseStatusException duplicateTargetReminder() {
        return new ResponseStatusException(HttpStatus.CONFLICT, "A reminder for this appointment already uses this timing.");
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
        var a = actor(request);
        access("bills", a, true);
        access("appointments", a, false);
        return db.queryForList(BILL_APPOINTMENTS + " ORDER BY a.visit_date DESC,a.visit_time DESC,a.id DESC");
    }

    @GetMapping("/records/bills/appointments/{appointmentId}")
    public Map<String, Object> billAppointment(@PathVariable long appointmentId, HttpServletRequest request) {
        var a = actor(request);
        access("bills", a, true);
        access("appointments", a, false);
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

    private Map<String, Object> recordBill(Map<String, Object> a, Map<String, Object> body, boolean historical) {
        return recordBill(a, body, historical, false);
    }

    private Map<String, Object> recordBill(Map<String, Object> a, Map<String, Object> body, boolean historical,
        boolean grossImportAmount) {
        access("appointments", a, false);
        Object selected = body.get("appointment_id");
        if (selected == null || selected.toString().isBlank()) {
            throw new FinanceValidation(HttpStatus.BAD_REQUEST, "appointment_id", "Please select a completed appointment.");
        }
        long appointmentId = id(selected);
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
        if (counted("SELECT COUNT(*) FROM bills WHERE appointment_id=?", appointmentId) != 0) {
            throw new FinanceValidation(HttpStatus.CONFLICT, "appointment_id", "This appointment already has a bill.");
        }
        var visit = visits.get(0);
        Object patientId = visit.get("patient_id");
        Object serviceId = visit.get("service_id");
        if (body.get("patient_id") != null && !Objects.toString(body.get("patient_id")).isBlank()
            && id(body.get("patient_id")) != id(patientId)) {
            throw new FinanceValidation(HttpStatus.BAD_REQUEST, "appointment_id", "This appointment belongs to a different patient.");
        }
        var rate = dec(visit.get("service_rate"));
        if (rate.signum() < 0) throw unavailableBillAppointment();
        if ((body.get("expected_service_id") != null && id(body.get("expected_service_id")) != id(serviceId))
            || (body.get("expected_service_rate") != null && rate.compareTo(dec(body.get("expected_service_rate"))) != 0)) {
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
        long billId = insert("bills", values);
        log(a, "CREATE", "bills", billId, null, safe(values));
        return Map.of("id", billId);
    }

    @GetMapping("/records/payments/bills")
    public List<Map<String, Object>> paymentBills(HttpServletRequest request) {
        var a = actor(request);
        access("payments", a, true);
        access("bills", a, false);
        return db.queryForList(select("bills") + " WHERE b.amount>0 AND b.amount>ledger.paid ORDER BY b.id DESC")
            .stream().map(this::financeDates).toList();
    }

    @GetMapping("/records/payments/bills/{billId}")
    public Map<String, Object> paymentBill(@PathVariable long billId, HttpServletRequest request) {
        var a = actor(request);
        access("payments", a, true);
        access("bills", a, false);
        return financeDates(row(select("bills") + " WHERE b.id=?", billId));
    }

    private static class FinanceValidation extends ResponseStatusException {
        private final String field;

        FinanceValidation(HttpStatus status, String field, String message) {
            super(status, message);
            this.field = field;
        }
    }

    private FinanceValidation paymentError(String field, String message) {
        return new FinanceValidation(HttpStatus.BAD_REQUEST, field, message);
    }

    private BigDecimal paymentAmount(Object raw) {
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

    private LocalDate paymentDate(Object raw) {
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
        if (result.isAfter(LocalDate.now(CLINIC_TIME_ZONE))) {
            throw paymentError("payment_date", "Payment date cannot be in the future.");
        }
        return result;
    }

    private static final Map<String, String> REQUIRED_PAYMENT_REFERENCES = Map.of(
        "GCash", "Please enter the GCash reference number.",
        "PayPal", "Please enter the PayPal transaction ID.",
        "Bank transfer", "Please enter the bank transfer reference number."
    );

    private void validatePaymentReference(String method, Object raw, String reference) {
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

    private Map<String, Object> recordPayment(Map<String, Object> a, Map<String, Object> body, boolean historical) {
        access("bills", a, false);
        String billRef = Objects.toString(body.get("bill_id"), "");
        if (billRef.isBlank()) throw paymentError("bill_id", "Please select a bill first.");
        long billId = id(billRef);
        var amount = paymentAmount(body.get("amount"));
        var date = paymentDate(body.get("payment_date"));
        String method = Objects.toString(body.get("method"), "");
        if (method.isBlank()) throw paymentError("method", "Please select a payment method.");
        if ("Bank transfer".equalsIgnoreCase(method)) method = "Bank transfer";
        var methodField = fields("payments").stream().filter(f -> "method".equals(f.get("key"))).findFirst().orElseThrow();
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
                throw bad("Invalid payment request ID. Reopen Record Payment and try again.");
            }
        }

        // Take the bill lock first. A separate SELECT then sees payments committed by the previous writer.
        var bill = row("SELECT id,patient_id FROM bills WHERE id=? FOR UPDATE", billId);
        if (body.get("patient_id") != null && (bill.get("patient_id") == null
            || id(body.get("patient_id")) != id(bill.get("patient_id")))) {
            throw paymentError("bill_id", "The selected bill does not belong to that patient.");
        }
        if (requestId != null) {
            var previous = savedPaymentRequest(requestId, billId, amount, date, method, reference);
            if (previous.isPresent()) return paymentResult(previous.get(), billId, true);
        }
        validatePaymentReference(method, rawReference, reference);
        if (historical && counted("""
            SELECT count(*) FROM payments WHERE bill_id=? AND amount=? AND payment_date=?
              AND lower(method)=lower(?) AND lower(COALESCE(btrim(reference_no),''))=lower(?)
            """, billId, amount, date, method, reference) > 0) {
            throw importConflict();
        }
        if (historical && counted("""
            SELECT count(*) FROM income
            WHERE payment_id IS NULL AND lower(btrim(source))='patient payment'
              AND lower(btrim(description))=lower(?) AND amount=? AND transaction_date=?
            """, "Payment for bill " + billId, amount, date) > 0) {
            throw new ResponseStatusException(HttpStatus.CONFLICT,
                "A historical income entry already refers to this bill and payment. Review the source before importing.");
        }
        var latest = row(select("bills") + " WHERE b.id=?", billId);
        if (latest.get("balance") == null || dec(latest.get("amount")).signum() <= 0) {
            throw paymentError("bill_id", "This bill has no payable balance. Select another bill.");
        }
        var balance = dec(latest.get("balance"));
        if (amount.compareTo(balance) > 0) {
            throw paymentError("amount", String.format(Locale.US,
                "Payment cannot exceed the outstanding balance of \u20B1%,.2f.", balance));
        }
        if (body.get("expected_balance") != null && balance.compareTo(dec(body.get("expected_balance"))) != 0) {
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
        long paymentId = id(inserted.get(0).get("id"));
        var income = new LinkedHashMap<String, Object>();
        income.put("description", "Payment for bill " + billId);
        income.put("amount", amount);
        income.put("transaction_date", date);
        income.put("source", "Patient payment");
        income.put("payment_id", paymentId);
        long incomeId = insert("income", income);
        log(a, "CREATE", "income", incomeId, null, income);
        log(a, "CREATE", "payments", paymentId, null,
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
        if (id(existing.get("bill_id")) != billId || amount.compareTo(dec(existing.get("amount"))) != 0
            || !date.toString().equals(existing.get("payment_date").toString())
            || !method.equals(existing.get("method"))
            || (!"Cash".equals(method) && !reference.equals(Objects.toString(existing.get("reference_no"), "")))) {
            throw new ResponseStatusException(HttpStatus.CONFLICT, "This payment request was used with different details. Review the payment history.");
        }
        return Optional.of(id(existing.get("id")));
    }

    private Map<String, Object> paymentResult(long paymentId, long billId, boolean replayed) {
        return Map.of("id", paymentId, "bill", financeDates(row(select("bills") + " WHERE b.id=?", billId)), "replayed", replayed);
    }

    // ==================================================
    // PREVIOUS RECORDS IMPORT
    // ==================================================
    private static final Set<String> IMPORT_TYPES = Set.of(
        "patients", "services", "appointments", "expenses", "income", "categories", "notes", "bills", "payments");
    private static final List<String> IMPORT_ORDER = List.of(
        "patients", "appointments", "notes", "bills", "payments", "expenses", "services", "categories", "income");
    private static final Set<String> IMPORT_REFERENCE_TYPES = Set.of("patients", "appointments", "bills", "services", "categories", "programs");

    @GetMapping("/imports/schema")
    public Map<String, List<Map<String, Object>>> importSchema(HttpServletRequest request) {
        importOwner(request);
        var schema = new LinkedHashMap<String, List<Map<String, Object>>>();
        for (String type : IMPORT_ORDER) schema.put(type, batchImportFields(type));
        return schema;
    }

    @GetMapping("/imports/sources")
    public List<String> importSources(HttpServletRequest request) {
        importOwner(request);
        return db.queryForList("""
            SELECT source FROM (
                SELECT source FROM import_record_mappings
                UNION
                SELECT new_value->>'source' AS source FROM audit_log
                WHERE action='IMPORT_BATCH' AND new_value->>'status'='committed'
                  AND NULLIF(new_value->>'source','') IS NOT NULL
            ) sources
            ORDER BY source
            """, String.class);
    }

    private Map<String, Object> importOwner(HttpServletRequest request) {
        var user = actor(request);
        if (!owner(user)) throw denied();
        return user;
    }

    private List<Map<String, Object>> batchImportFields(String type) {
        if (!IMPORT_TYPES.contains(type)) throw bad("This record type cannot be imported.");
        var result = new ArrayList<Map<String, Object>>();
        for (var field : fields(type)) {
            var copy = new LinkedHashMap<>(field);
            String key = String.valueOf(copy.get("key"));
            if (("notes".equals(type) && "appointment_id".equals(key))
                || ("bills".equals(type) && Set.of("patient_id", "amount").contains(key))) copy.put("required", true);
            if ("appointments".equals(type) && Set.of("patient_id", "service_id").contains(key)) copy.put("required", false);
            result.add(copy);
        }
        if ("appointments".equals(type)) {
            result.add(Map.of("key", "patient_name", "label", "Patient name", "type", "refName", "ref", "patients"));
            result.add(Map.of("key", "service_name", "label", "Service name", "type", "refName", "ref", "services"));
        }
        if ("payments".equals(type)) result.add(Map.of("key", "patient_id", "label", "Patient", "type", "ref", "ref", "patients"));
        if ("notes".equals(type)) result.add(Map.of("key", "program_id", "label", "Exercise program", "type", "ref", "ref", "programs"));
        result.add(Map.of("key", "source_id", "label", "External record ID", "type", "text"));
        return result;
    }

    private String importSource(String source) {
        if (!source.matches("[a-z0-9][a-z0-9_-]{0,63}")) throw bad("Use a source name of up to 64 lowercase letters, digits, hyphens or underscores.");
        return source;
    }

    private String externalId(Object value) {
        String key = Objects.toString(value, "");
        if (key.isBlank() || key.length() > 128 || key.matches("(?s).*[\\p{Cc}\\p{Cf}].*")) throw bad("Enter a valid external identifier of up to 128 characters.");
        return key;
    }

    private record ImportKey(String type, String external, @Nullable String column, @Nullable Integer line) {
        ImportKey(String type, String external) { this(type, external, null, null); }
    }
    private record ImportMapping(String type, String external, String id, @Nullable String column, @Nullable Integer line) {}
    private record ImportIssue(String kind, String message) {}
    private record ImportRow(int line, String external, Map<String, Object> values, String fingerprint,
        List<Map<String, String>> references, List<ImportIssue> issues) {
        boolean ready() { return issues.stream().allMatch(issue -> "warning".equals(issue.kind())); }
    }

    private record ImportPlan(String revision, List<ImportRow> rows) {
        private static boolean rowReady(@Nullable ImportRow row) {
            return Objects.requireNonNull(row).ready();
        }

        boolean ready() { return rows.stream().allMatch(ImportPlan::rowReady); }
        long count(String kind) {
            return rows.stream().filter(row -> row.issues().stream().anyMatch(issue -> kind.equals(issue.kind()))).count();
        }
        Map<String, Object> report() {
            var reportRows = rows.stream().map(row -> Map.of("line", row.line(), "ready", row.ready(),
                "issues", row.issues(), "references", row.references())).toList();
            long valid = rows.stream().filter(ImportPlan::rowReady).count();
            return Map.of("revision", revision, "ready", ready(), "rows", reportRows, "total", rows.size(),
                "valid", valid, "invalid", rows.size() - valid, "warnings", count("warning"),
                "duplicates", count("duplicate"), "unresolved", count("reference"));
        }
    }

    private String importReferenceSql(String type) {
        return switch (type) {
            case "patients" -> """
                SELECT id,name,name AS summary,concat_ws(' · ',name,'born '||birth_date::text,'mobile ending '||right(mobile,4)) AS label
                FROM patients WHERE archived_at IS NULL
                """;
            case "services" -> "SELECT id,name,name AS summary,name||' · ₱'||rate::text||CASE WHEN active THEN '' ELSE ' · inactive' END AS label FROM services";
            case "categories" -> "SELECT id,name AS summary,name||' · '||status AS label FROM categories";
            case "appointments" -> """
                SELECT a.id,p.name||' · '||a.visit_date||' '||to_char(a.visit_time,'FMHH12:MI AM') AS summary,
                    p.name||' · '||a.visit_date||' '||to_char(a.visit_time,'FMHH12:MI AM')||' · '||
                        COALESCE(a.service_name_snapshot,s.name)||' · '||a.status AS label
                FROM appointments a JOIN patients p ON p.id=a.patient_id JOIN services s ON s.id=a.service_id
                WHERE p.archived_at IS NULL
                """;
            case "bills" -> """
                SELECT b.id,p.name||' · billed '||b.bill_date AS summary,
                    p.name||' · visit '||a.visit_date||' '||to_char(a.visit_time,'FMHH12:MI AM')||
                    ' · billed '||b.bill_date::text||' · ₱'||b.amount::text AS label
                FROM bills b JOIN patients p ON p.id=b.patient_id JOIN appointments a ON a.id=b.appointment_id
                WHERE p.archived_at IS NULL AND b.patient_id=a.patient_id AND b.amount IS NOT NULL AND b.amount>=0
                """;
            case "programs" -> """
                SELECT ep.id,p.name||' · '||ep.name AS label FROM programs ep
                JOIN patients p ON p.id=ep.patient_id WHERE p.archived_at IS NULL
                """;
            default -> throw bad("Unsupported import reference type.");
        };
    }

    @GetMapping("/imports/reference-options/{type}")
    public List<Map<String, Object>> importReferenceOptions(@PathVariable String type, @RequestParam(defaultValue = "") String q,
        HttpServletRequest request) {
        importOwner(request);
        if (q.length() > 255) throw bad("The reference search is too long.");
        return db.queryForList("SELECT id::text AS id,label FROM (" + importReferenceSql(type)
            + ") refs WHERE strpos(lower(regexp_replace(label,'[[:space:]]+',' ','g')),lower(?))>0 OR id::text=? "
            + "ORDER BY label,refs.id LIMIT 100", q.strip().replaceAll("(?U)\\s+", " "), q.strip());
    }

    @GetMapping("/imports/reference-list/{type}")
    public List<Map<String, Object>> importReferenceList(@PathVariable String type, HttpServletRequest request) {
        importOwner(request);
        if (!Set.of("patients", "services", "appointments", "bills", "categories").contains(type)) {
            throw bad("A reference list is unavailable for this record type.");
        }
        return db.queryForList("SELECT id::text AS id,summary AS label FROM (" + importReferenceSql(type) + ") refs ORDER BY summary,refs.id");
    }

    @GetMapping("/imports/mappings")
    public List<Map<String, Object>> importMappings(@RequestParam String source, HttpServletRequest request) {
        importOwner(request);
        return db.queryForList("""
            SELECT record_type,source_id,record_id::text AS record_id FROM import_record_mappings
            WHERE source=? ORDER BY record_type,source_id
            """, importSource(source));
    }

    private Map<ImportKey, Long> submittedImportMappings(String mappings) {
        if (mappings.length() > 600_000) throw bad("Too many mappings in this import.");
        List<ImportMapping> entries;
        try {
            entries = json.readValue(mappings, new TypeReference<>() {});
        } catch (JacksonException e) {
            throw bad("The supplied reference mappings are invalid.");
        }
        if (entries == null || entries.size() > 3000) throw bad("Use at most 3,000 reference mappings in a batch.");
        var result = new LinkedHashMap<ImportKey, Long>();
        for (var mapping : entries) {
            if (mapping == null || mapping.type() == null || !IMPORT_REFERENCE_TYPES.contains(mapping.type())) {
                throw bad("Unsupported import reference type.");
            }
            String external = Objects.toString(mapping.external(), "");
            String column = mapping.column();
            Integer line = mapping.line();
            if (column == null) {
                if (line != null) throw bad("A row mapping requires a reference column.");
                externalId(external);
            } else {
                String prefix = switch (mapping.type()) {
                    case "patients" -> "patient_";
                    case "services" -> "service_";
                    default -> throw bad("Row mapping is only supported for appointment patients and services.");
                };
                if ((!column.equals(prefix + "id") && !column.equals(prefix + "name")) || (line != null && line < 2)) {
                    throw bad("Invalid appointment reference mapping.");
                }
                if (!external.isEmpty() || line == null) {
                    if (column.endsWith("_name")) importReferenceName(external);
                    else externalId(external);
                }
            }
            long clinicId = id(mapping.id());
            if (clinicId < 1 || result.putIfAbsent(new ImportKey(mapping.type(), external, column, line), clinicId) != null) {
                throw bad("An external identifier has multiple mappings. Select one clinic record.");
            }
        }
        return result;
    }

    private String importDigest(Object value) {
        try {
            return HexFormat.of().formatHex(MessageDigest.getInstance("SHA-256").digest(json.writeValueAsBytes(value)));
        } catch (NoSuchAlgorithmException | JacksonException e) {
            throw new IllegalStateException(e);
        }
    }

    private String importFingerprint(Map<String, Object> normalized) {
        var byField = new TreeMap<String, String>();
        normalized.forEach((key, value) -> {
            if (value != null) byField.put(key, value instanceof BigDecimal number ? number.stripTrailingZeros().toPlainString()
                : value.toString().replace("\r\n", "\n").toLowerCase(Locale.ROOT));
        });
        return importDigest(byField);
    }

    private boolean previouslyImported(String type, String fingerprint) {
        return counted("""
            SELECT count(*) FROM audit_log WHERE action='IMPORT' AND record_type=? AND new_value->>'fingerprint'=?
            """, type, fingerprint) > 0;
    }

    private ImportCsv.File batchCsv(String type, MultipartFile file) {
        var columns = batchImportFields(type);
        var required = new LinkedHashSet<String>();
        for (var column : columns) {
            String key = column.get("key").toString();
            if (truth(column.get("required"))) required.add(key);
        }
        var alternatives = "appointments".equals(type)
            ? List.of(List.of("patient_id", "patient_name"), List.of("service_id", "service_name")) : List.<List<String>>of();
        return ImportCsv.read(file, ImportCsv.headerNames(type, columns), required, alternatives);
    }

    private ImportPlan planImport(String type, String source, ImportCsv.File file, Map<ImportKey, Long> submitted, Object actorId,
                                  boolean clinicIds) {
        var stored = new HashMap<ImportKey, Long>();
        db.queryForList("SELECT record_type,source_id,record_id FROM import_record_mappings WHERE source=?", source)
            .forEach(mapping -> stored.put(new ImportKey(mapping.get("record_type").toString(), mapping.get("source_id").toString()),
                id(mapping.get("record_id"))));
        var resolved = new HashMap<ImportKey, Optional<Map<String, Object>>>();
        var byName = new HashMap<ImportKey, List<Map<String, Object>>>();
        var seen = new HashMap<String, Integer>();
        var paid = new HashMap<Long, BigDecimal>();
        var rows = new ArrayList<ImportRow>();
        var columns = batchImportFields(type);
        for (var csvRow : file.rows()) {
            var values = new LinkedHashMap<>(csvRow.values());
            String external = Objects.toString(values.remove("source_id"), "");
            var issues = new ArrayList<ImportIssue>();
            var references = new ArrayList<Map<String, String>>();
            String fingerprint = "";
            if (csvRow.wrongWidth()) issues.add(new ImportIssue("error", "The number of fields differs from the header."));
            if (values.values().stream().mapToInt(value -> value.toString().length()).sum() > 250_000) {
                issues.add(new ImportIssue("error", "This CSV row is too large."));
            }
            if (!external.isEmpty()) {
                try {
                    externalId(external);
                    Long mapped = stored.get(new ImportKey(type, external));
                    if (mapped != null) issues.add(new ImportIssue("duplicate", "This external record was already mapped to clinic record #" + mapped + "."));
                } catch (ResponseStatusException e) {
                    issues.add(new ImportIssue("error", e.getReason()));
                }
            }
            if ("appointments".equals(type)) {
                for (String entity : List.of("patient", "service")) {
                    resolveAppointmentReference(entity, csvRow.line(), clinicIds, values, stored, submitted, resolved, byName, references, issues);
                }
            }
            for (var column : columns) {
                String key = column.get("key").toString();
                if ("appointments".equals(type) && Set.of("patient_id", "service_id", "patient_name", "service_name").contains(key)) continue;
                Object value = values.get(key);
                if (value == null) {
                    if (truth(column.get("required"))) issues.add(new ImportIssue("error", column.get("label") + " is required."));
                    continue;
                }
                try {
                    switch (column.get("type").toString()) {
                        case "ref" -> resolveImportReference(key, column.get("ref").toString(), externalId(value), values,
                            stored, submitted, resolved, references, issues);
                        case "date" -> values.put(key, ImportCsv.parseDate(value.toString(), column.get("label").toString()).toString());
                        case "time" -> values.put(key, ImportCsv.parseTime(value.toString()).toString());
                        case "checkbox" -> {
                            String consent = value.toString().toLowerCase(Locale.ROOT);
                            if (!Set.of("true","1","yes","false","0","no").contains(consent)) throw bad("Use TRUE or FALSE for consent.");
                            values.put(key, Set.of("true","1","yes").contains(consent));
                        }
                        case "number" -> {
                            if (!value.toString().matches("[0-9]{1,12}(\\.[0-9]{1,2})?")) {
                                throw bad("Enter a nonnegative " + column.get("label") + " with up to two decimal places.");
                            }
                        }
                        default -> { }
                    }
                } catch (ResponseStatusException e) {
                    issues.add(new ImportIssue("error", e.getReason()));
                }
            }
            if (issues.isEmpty()) {
                try {
                    if ("payments".equals(type) && "Bank transfer".equalsIgnoreCase(Objects.toString(values.get("method"), ""))) {
                        values.put("method", "Bank transfer");
                    }
                    if ("payments".equals(type) && "Cash".equals(values.get("method"))) values.remove("reference_no");
                    var normalized = clean(type, values, true);
                    fingerprint = importFingerprint(normalized);
                    var keys = new ArrayList<>(List.of("fingerprint:" + fingerprint));
                    if (!external.isEmpty()) keys.add("source:" + external);
                    if (previouslyImported(type, fingerprint)) throw importConflict();
                    checkImportBusinessRules(type, values, normalized, keys, paid, issues);
                    for (String key : keys) {
                        Integer previous = seen.get(key);
                        if (previous != null) throw duplicateImport("Conflicts with CSV row " + previous + ".");
                    }
                    for (String key : keys) seen.put(key, csvRow.line());
                    if ("payments".equals(type)) {
                        long billId = id(values.get("bill_id"));
                        BigDecimal amount = paymentAmount(values.get("amount"));
                        BigDecimal previous = paid.get(billId);
                        paid.put(billId, previous == null ? amount : previous.add(amount));
                    }
                } catch (ResponseStatusException e) {
                    issues.add(new ImportIssue(e instanceof ImportDuplicate ? "duplicate" : "error",
                        Objects.toString(e.getReason(), "Check the values in this row.")));
                }
            }
            rows.add(new ImportRow(csvRow.line(), external, values, fingerprint, references, issues));
        }
        String revision = importDigest(List.of(actorId, type, source, clinicIds, file.name(), rows));
        return new ImportPlan(revision, rows);
    }

    private void resolveImportReference(String column, String type, String external, Map<String, Object> values,
        Map<ImportKey, Long> stored, Map<ImportKey, Long> submitted,
        Map<ImportKey, Optional<Map<String, Object>>> resolved, List<Map<String, String>> references, List<ImportIssue> issues) {
        var key = new ImportKey(type, external);
        Long saved = stored.get(key);
        Long manual = submitted.get(key);
        Long chosen = saved == null ? manual : saved;
        var reference = new TreeMap<>(Map.of("column", column, "type", type, "external", external));
        references.add(reference);
        if (manual != null && saved != null && !manual.equals(saved)) {
            issues.add(new ImportIssue("reference", "This external identifier already has a different saved mapping."));
        } else if (chosen == null) {
            issues.add(new ImportIssue("reference", "No saved mapping exists for external " + column + " ID " + external
                + ". Import the related record first under the same source, or correct the CSV to use a verified reference."));
        } else {
            var match = cachedImportReference(type, chosen, resolved);
            if (match.isEmpty()) {
                issues.add(new ImportIssue("reference", "The mapped " + column + " is missing or unavailable."));
            } else {
                reference.put("id", chosen.toString());
                reference.put("label", match.get().get("label").toString());
                values.put(column, chosen);
            }
        }
    }

    private Optional<Map<String, Object>> cachedImportReference(String type, long id,
            Map<ImportKey, Optional<Map<String, Object>>> resolved) {
        return resolved.computeIfAbsent(new ImportKey(type, Long.toString(id)), ignored -> db.queryForList(
            "SELECT * FROM (" + importReferenceSql(type) + ") refs WHERE id=?", id).stream().findFirst());
    }

    private String importReferenceName(String raw) {
        if (raw.length() > 255 || raw.matches("(?s).*[\\p{Cc}\\p{Cf}&&[^\\t]].*")) {
            throw bad("Enter a name of up to 255 characters without control characters.");
        }
        return normalizePatientName(raw);
    }

    private boolean useClinicIds(String type, String mode) {
        if ("external".equals(mode)) return false;
        if ("appointments".equals(type) && "clinic".equals(mode)) return true;
        throw bad("Choose whether the appointment IDs are external references or current clinic IDs.");
    }

    private void resolveAppointmentReference(String entity, int line, boolean clinicIds, Map<String, Object> values,
        Map<ImportKey, Long> stored, Map<ImportKey, Long> submitted, Map<ImportKey, Optional<Map<String, Object>>> resolved,
        Map<ImportKey, List<Map<String, Object>>> byName, List<Map<String, String>> references, List<ImportIssue> issues) {
        boolean patient = "patient".equals(entity);
        String type = patient ? "patients" : "services";
        String label = patient ? "Patient" : "Service";
        String idColumn = entity + "_id";
        String nameColumn = entity + "_name";
        String identifier = Objects.toString(values.remove(idColumn), "");
        String rawName = Objects.toString(values.remove(nameColumn), "");
        boolean hasId = !identifier.isEmpty();
        String column = hasId ? idColumn : nameColumn;
        String original = hasId ? identifier : rawName;
        var reference = new TreeMap<>(Map.of("column", column, "type", type, "external", original,
            "search", rawName, "persist", "false"));
        references.add(reference);

        String name;
        try {
            if (hasId) externalId(identifier);
            name = rawName.isEmpty() ? "" : importReferenceName(rawName);
        } catch (ResponseStatusException invalid) {
            reference.put("canMap", "false");
            issues.add(new ImportIssue("error", label + ": " + invalid.getReason()));
            return;
        }

        var externalKey = new ImportKey(type, identifier);
        boolean externalIdMode = hasId && !clinicIds;
        Long saved = externalIdMode ? stored.get(externalKey) : null;
        Long shared = submitted.get(new ImportKey(type, original, column, null));
        if (shared == null && externalIdMode) shared = submitted.get(externalKey);
        Long rowChoice = submitted.get(new ImportKey(type, original, column, line));
        Long manual = rowChoice == null ? shared : rowChoice;
        if (externalIdMode && shared != null && rowChoice != null && !shared.equals(rowChoice)) {
            issues.add(new ImportIssue("reference", "The row selection conflicts with the shared mapping for this external " + entity + " ID."));
            return;
        }
        if (saved != null && manual != null && !saved.equals(manual)) {
            issues.add(new ImportIssue("reference", "This " + entity + " identifier already has a different saved mapping."));
            return;
        }

        Optional<Map<String, Object>> match = Optional.empty();
        if (hasId) {
            Long direct = clinicIds ? clinicReferenceId(identifier) : saved;
            if (direct != null) match = cachedImportReference(type, direct, resolved);
            if (match.isPresent() && manual != null && id(match.get().get("id")) != manual) {
                issues.add(new ImportIssue("reference", "The " + entity + " ID and selected record conflict. Correct the CSV or choose the same record."));
                return;
            }
        }

        if (match.isEmpty() && manual != null) {
            match = cachedImportReference(type, manual, resolved);
            if (match.isEmpty()) {
                issues.add(new ImportIssue("reference", "The selected " + entity + " is unavailable. Select an eligible record."));
                return;
            }
        }

        if (!hasId && !name.isEmpty()) {
            var matches = byName.computeIfAbsent(new ImportKey(type, name.toLowerCase(Locale.ROOT)), ignored -> db.queryForList(
                "SELECT id,name,label FROM (" + importReferenceSql(type) + ") refs "
                + "WHERE lower(btrim(regexp_replace(name,'[[:space:]]+',' ','g')))=lower(?) ORDER BY id LIMIT 2", name));
            if (manual == null && matches.size() == 1) match = Optional.of(matches.get(0));
            if (manual == null && matches.size() > 1) {
                issues.add(new ImportIssue("reference", "Multiple " + type + " match the supplied name. Include a verified ID or correct the name to identify one record."));
                reference.put("ambiguous", "true");
                return;
            }
            if (manual != null && !matches.isEmpty() && match.isPresent()
                    && !name.equalsIgnoreCase(normalizePatientName(match.get().get("name").toString()))) {
                issues.add(new ImportIssue("reference", "Select a " + entity + " that matches the supplied name."));
                return;
            }
        }

        if (match.isEmpty()) {
            String nextStep = patient
                ? "Import or register this patient first, or include the exact unique patient name in the CSV."
                : "Add the service under Services and Rates first, or include its exact unique name in the CSV.";
            String reason;
            if (hasId) {
                reason = clinicIds ? label + " ID " + identifier + " was not found among eligible clinic records."
                    : saved != null ? "The saved " + entity + " mapping is unavailable."
                    : label + " ID " + identifier + " is not mapped for this source.";
            } else {
                reason = name.isEmpty() ? label + " ID or name is required." : label + " not found.";
            }
            issues.add(new ImportIssue("reference", reason + " " + nextStep));
            return;
        }

        var target = match.get();
        if (hasId && !name.isEmpty() && !name.equalsIgnoreCase(normalizePatientName(target.get("name").toString()))) {
            if (saved != null || clinicIds && manual == null) reference.put("canMap", "false");
            issues.add(new ImportIssue("reference", label + " ID and name identify different records. Correct the ID or name before importing."));
            return;
        }
        long chosen = id(target.get("id"));
        reference.put("id", Long.toString(chosen));
        reference.put("label", target.get("label").toString());
        if (externalIdMode && (saved != null || rowChoice == null && shared != null)) reference.put("persist", "true");
        values.put(idColumn, chosen);
    }

    private @Nullable Long clinicReferenceId(String identifier) {
        if (!identifier.matches("[0-9]+")) return null;
        try {
            long id = Long.parseLong(identifier);
            return id > 0 ? id : null;
        } catch (NumberFormatException error) {
            return null;
        }
    }

    private static final class ImportDuplicate extends ResponseStatusException {
        ImportDuplicate(String message) { super(HttpStatus.CONFLICT, message); }
    }

    private ImportDuplicate duplicateImport(String message) { return new ImportDuplicate(message); }

    private void checkImportBusinessRules(String type, Map<String, Object> values, Map<String, Object> normalized,
        List<String> keys, Map<Long, BigDecimal> paid, List<ImportIssue> issues) {
        switch (type) {
            case "patients" -> {
                requirePatientConsent(normalized);
                matchingPatient(normalized, null).ifPresent(match -> {
                    throw duplicateImport("Already matches patient #" + match
                        + ". The existing patient was not changed; use its verified clinic ID in dependent CSV records.");
                });
                String identity = normalizePatientName(normalized.get("name").toString()).toLowerCase(Locale.ROOT)
                    + ":" + normalized.get("birth_date") + ":";
                String digits = normalized.get("mobile").toString().replaceAll("[^0-9]", "");
                keys.add(identity + digits.substring(digits.length() - 10));
                if (normalized.get("email") instanceof String email) keys.add(identity + email.toLowerCase(Locale.ROOT));
                issues.add(new ImportIssue("warning", "A new patient login will require a password change at first sign-in."));
            }
            case "appointments" -> {
                validateImportedAppointment(normalized, false);
                keys.add("visit:" + normalized.get("patient_id") + ":" + normalized.get("service_id") + ":"
                    + normalized.get("visit_date") + ":" + normalized.get("visit_time"));
                if (openImportedAppointment(normalized)) keys.add("slot:" + normalized.get("visit_date") + ":" + normalized.get("visit_time"));
            }
            case "notes", "bills" -> {
                long appointmentId = id(normalized.get("appointment_id"));
                var visit = row("SELECT patient_id,status,visit_date FROM appointments WHERE id=?", appointmentId);
                if (!Objects.equals(visit.get("patient_id"), normalized.get("patient_id"))) throw bad("The appointment belongs to a different patient.");
                String status = visit.get("status").toString();
                keys.add("appointment:" + appointmentId);
                var existing = db.queryForList("SELECT id FROM " + type + " WHERE appointment_id=? ORDER BY id LIMIT 1", appointmentId);
                if (!existing.isEmpty()) throw duplicateImport("This appointment already has " + ("bills".equals(type) ? "bill #" : "treatment note #") + existing.get(0).get("id") + ".");
                if ("notes".equals(type)) {
                    if (!Set.of("Scheduled","Completed").contains(status)) throw bad("Choose a Scheduled or Completed appointment.");
                    LocalDate date = (LocalDate) normalized.get("session_date");
                    if (!date.equals(localDate(visit.get("visit_date"))) || date.isAfter(LocalDate.now(CLINIC_TIME_ZONE))) {
                        throw bad("The session date must match the appointment date and be today or earlier.");
                    }
                    if (List.of("subjective","objective","assessment","plan").stream().anyMatch(key -> values.get(key).toString().length() > 12000)) {
                        throw bad("Each SOAP field must be 12,000 characters or fewer.");
                    }
                    if (values.get("program_id") != null && counted("SELECT count(*) FROM programs WHERE id=? AND patient_id=?",
                        values.get("program_id"), normalized.get("patient_id")) == 0) throw bad("The exercise program belongs to a different patient.");
                    issues.add(new ImportIssue("warning", "The treatment note will be a private draft for clinical review."));
                } else {
                    if (!"Completed".equals(status)) throw bad("Choose a Completed appointment for this bill.");
                    if (localDate(normalized.get("due_date")).isBefore(localDate(normalized.get("bill_date")))) {
                        throw bad("Due date cannot be earlier than the bill date.");
                    }
                    BigDecimal discount = dec(normalized.getOrDefault("discount", BigDecimal.ZERO));
                    if (discount.compareTo(dec(normalized.get("amount"))) > 0) throw bad("Discount cannot exceed the original bill amount.");
                    if (discount.signum() > 0 && normalized.get("discount_type") == null) {
                        issues.add(new ImportIssue("warning", "Discount is preserved without a discount classification from the source."));
                    }
                    if (discount.signum() > 0 && "Others".equals(normalized.get("discount_type"))) {
                        String description = Objects.toString(normalized.get("discount_source"), "");
                        if (description.isBlank() || description.matches("(?s).*[\\p{Cc}\\p{Cf}].*")) throw bad("Enter a valid discount source for Others.");
                    }
                }
            }
            case "payments" -> validateImportedPayment(values, keys, paid);
            case "expenses", "income" -> {
                if (dec(normalized.get("amount")).signum() <= 0) throw bad("Amount must be greater than zero.");
                if ("income".equals(type) && "Patient payment".equalsIgnoreCase(normalized.get("source").toString())) {
                    throw bad("Import patient payments through Payment History. Their income is linked automatically.");
                }
                if ("expenses".equals(type)) {
                    if (values.get("receipt_name") != null) {
                        issues.add(new ImportIssue("warning", "The source receipt filename is kept as a reference. Receipt files are uploaded separately."));
                    }
                }
                var comparable = new LinkedHashMap<>(normalized);
                comparable.remove("receipt_name");
                if (matchingImportedRecord(type, fields(type).stream().map(f -> f.get("key").toString())
                    .filter(key -> !key.equals("receipt_name")).toList(), comparable)) throw importConflict();
            }
            case "services", "categories" -> {
                String label = normalized.get("name").toString();
                var existing = db.queryForList("SELECT id FROM " + type + " WHERE lower(btrim(name))=lower(?) ORDER BY id LIMIT 1", label);
                if (!existing.isEmpty()) throw duplicateImport("This name already exists as clinic record #" + existing.get(0).get("id") + ".");
                if (label.codePoints().noneMatch(Character::isLetterOrDigit) || label.codePoints().anyMatch(Character::isISOControl)) {
                    throw bad("Enter a valid record name.");
                }
                keys.add("name:" + label.toLowerCase(Locale.ROOT));
            }
            default -> throw bad("This record type cannot be imported.");
        }
    }

    private boolean openImportedAppointment(Map<String, Object> appointment) {
        return Set.of("Pending", "Scheduled").contains(appointment.get("status"));
    }

    private void validateImportedAppointment(Map<String, Object> values, boolean locking) {
        var date = (LocalDate) values.get("visit_date");
        var time = (LocalTime) values.get("visit_time");
        String status = values.get("status").toString();
        if (locking) {
            db.queryForList("SELECT pg_advisory_xact_lock(hashtext('spine_motion.appointments'), "
                + "hashtext(CAST(CAST(? AS date) AS text) || 'T' || CAST(CAST(? AS time) AS text)))", date, time);
        }
        var existing = db.queryForList("""
            SELECT id FROM appointments WHERE patient_id=? AND service_id=? AND visit_date=? AND visit_time=?
            ORDER BY id LIMIT 1
            """, values.get("patient_id"), values.get("service_id"), date, time);
        if (!existing.isEmpty()) throw duplicateImport("This visit matches appointment #" + existing.get(0).get("id") + ".");
        if (openImportedAppointment(values)) {
            if (counted("""
                SELECT COUNT(*) FROM appointments WHERE visit_date=? AND visit_time=? AND status IN ('Pending','Scheduled','Completed')
                """, date, time) > 0) throw duplicateImport("Another active or completed appointment occupies this time slot.");
            if (!LocalDateTime.of(date, time).isBefore(LocalDateTime.now(CLINIC_TIME_ZONE))) validateClinicAppointmentTime(date, time);
        }
        if (Set.of("Cancelled", "No-show").contains(status) && values.get("reason") == null) {
            throw bad("Enter the original reason for a Cancelled or No-show appointment.");
        }
        if ("Online".equals(values.get("visit_type"))) {
            validateMeetingLink(values.get("meeting_link"));
            requireOnlineMeetingLink(values);
        }
        var services = db.queryForList("SELECT id,name,rate FROM services WHERE id=? AND rate BETWEEN 0 AND 999999999999.99"
            + (locking ? " FOR SHARE" : ""), values.get("service_id"));
        if (services.isEmpty()) throw bad("Choose an existing service with a valid rate from Services and Rates.");
        values.put("service_name_snapshot", services.get(0).get("name"));
        values.put("service_rate", services.get(0).get("rate"));
        if ("In clinic".equals(values.get("visit_type"))) values.put("meeting_link", null);
    }

    private void validateImportedPayment(Map<String, Object> values, List<String> keys, Map<Long, BigDecimal> paid) {
        long billId = id(values.get("bill_id"));
        var bill = row(select("bills") + " WHERE b.id=?", billId);
        if (values.get("patient_id") != null && !Objects.equals(values.get("patient_id"), bill.get("patient_id"))) {
            throw bad("The selected bill belongs to a different patient.");
        }
        var amount = paymentAmount(values.get("amount"));
        var date = paymentDate(values.get("payment_date"));
        String method = values.get("method").toString();
        String reference = Objects.toString(values.get("reference_no"), "");
        validatePaymentReference(method, values.get("reference_no"), reference);
        var existing = db.queryForList("""
            SELECT id FROM payments WHERE bill_id=? AND amount=? AND payment_date=?
              AND lower(method)=lower(?) AND lower(COALESCE(btrim(reference_no),''))=lower(?)
            ORDER BY id LIMIT 1
            """, billId, amount, date, method, reference);
        if (!existing.isEmpty()) throw duplicateImport("Already recorded as payment #" + existing.get(0).get("id") + ".");
        if (counted("""
            SELECT count(*) FROM income WHERE payment_id IS NULL AND lower(btrim(source))='patient payment'
              AND lower(btrim(description))=lower(?) AND amount=? AND transaction_date=?
            """, "Payment for bill " + billId, amount, date) > 0) {
            throw duplicateImport("A historical income entry already refers to this payment. Reconcile it before importing.");
        }
        if (REQUIRED_PAYMENT_REFERENCES.containsKey(method)) {
            var reused = db.queryForList("""
                SELECT id FROM payments WHERE reference_no IS NOT NULL AND lower(method)=lower(?)
                  AND lower(btrim(reference_no))=lower(?) ORDER BY id LIMIT 1
                """, method, reference);
            if (!reused.isEmpty()) throw duplicateImport("The transaction reference already belongs to payment #" + reused.get(0).get("id") + ".");
            keys.add("payment:" + method + ":" + reference.toLowerCase(Locale.ROOT));
        }
        BigDecimal balance = dec(bill.get("balance")).subtract(paid.getOrDefault(billId, BigDecimal.ZERO));
        if (amount.compareTo(balance) > 0) throw bad("This payment exceeds the bill's remaining balance after earlier CSV rows.");
    }

    @PostMapping(path = "/imports/{type}/validate", consumes = MediaType.MULTIPART_FORM_DATA_VALUE)
    @Transactional(readOnly = true)
    public Map<String, Object> validateImportBatch(@PathVariable String type, @RequestParam MultipartFile file,
        @RequestParam String source, @RequestParam(defaultValue = "[]") String mappings,
        @RequestParam(name = "reference_mode", defaultValue = "external") String referenceMode, HttpServletRequest request) {
        var actor = importOwner(request);
        return planImport(type, importSource(source), batchCsv(type, file), submittedImportMappings(mappings), actor.get("id"),
            useClinicIds(type, referenceMode)).report();
    }

    @PostMapping(path = "/imports/{type}/commit", consumes = MediaType.MULTIPART_FORM_DATA_VALUE)
    public ResponseEntity<Map<String, Object>> commitImportBatch(@PathVariable String type, @RequestParam MultipartFile file,
        @RequestParam String source, @RequestParam(defaultValue = "[]") String mappings, @RequestParam String revision,
        @RequestParam(name = "reference_mode", defaultValue = "external") String referenceMode, HttpServletRequest request) {
        var administrator = importOwner(request);
        String namespace = importSource(source);
        var csv = batchCsv(type, file);
        var submitted = submittedImportMappings(mappings);
        boolean clinicIds = useClinicIds(type, referenceMode);
        String batch = UUID.randomUUID().toString();
        var lastRow = new int[]{0};
        var duplicates = new long[]{0};
        try {
            return ResponseEntity.ok(Objects.requireNonNull(tx.execute(status -> {
                db.queryForList("SELECT pg_advisory_xact_lock(hashtextextended('spine_motion.import.batch',0))");
                var actor = importOwner(request);
                var plan = planImport(type, namespace, csv, submitted, actor.get("id"), clinicIds);
                duplicates[0] = plan.count("duplicate");
                if (!plan.ready() || !plan.revision().equals(revision)) {
                    throw new ResponseStatusException(HttpStatus.CONFLICT, "The import changed or contains rejected rows. Validate the CSV again.");
                }
                var results = new ArrayList<Map<String, Object>>();
                var credentials = new ArrayList<Map<String, Object>>();
                for (var row : plan.rows()) {
                    lastRow[0] = row.line();
                    db.queryForList("SELECT pg_advisory_xact_lock(hashtext(?),hashtext(?))", "spine_motion.import." + type, row.fingerprint());
                    if (previouslyImported(type, row.fingerprint())) throw importConflict();
                    checkImportBusinessRules(type, row.values(), clean(type, row.values(), true),
                        new ArrayList<>(), Map.of(), new ArrayList<>());
                    var saved = saveImportedRow(type, row.values(), actor);
                    long recordId = id(saved.get("id"));
                    for (var ref : row.references()) {
                        if (!"false".equals(ref.get("persist"))) {
                            persistImportMapping(namespace, ref.get("type"), ref.get("external"), id(ref.get("id")));
                        }
                    }
                    if (!row.external().isEmpty()) persistImportMapping(namespace, type, row.external(), recordId);
                    log(actor, "IMPORT", type, recordId, null,
                        Map.of("fingerprint", row.fingerprint(), "actor_id", actor.get("id"), "batch_id", batch, "row", row.line()));
                    results.add(Map.of("line", row.line(), "source_id", row.external(), "id", Long.toString(recordId)));
                    if (saved.get("credentials") instanceof Map<?, ?> record) {
                        credentials.add(Map.of("line", row.line(), "username", record.get("username"),
                            "temporaryPassword", record.get("temporaryPassword")));
                    }
                }
                log(actor, "IMPORT_BATCH", type, null, null, importAudit(batch, namespace, csv, results.size(), 0, "committed", "passed"));
                return Map.of("batch_id", batch, "status", "committed", "saved", results.size(),
                    "total", plan.rows().size(), "duplicates", duplicates[0], "invalid", 0,
                    "rows", results, "credentials", credentials);
            })));
        } catch (ResponseStatusException | DataIntegrityViolationException failure) {
            recordFailedImport(administrator, type, batch, namespace, csv, duplicates[0], "rolled_back",
                lastRow[0] == 0 ? "rejected" : "failed at row " + lastRow[0]);
            String message = failure instanceof ResponseStatusException status
                ? Objects.toString(status.getReason(), "Import failed.") : "A conflicting database record prevented the import.";
            HttpStatusCode code = failure instanceof ResponseStatusException status ? status.getStatusCode() : HttpStatus.CONFLICT;
            return ResponseEntity.status(code).body(Map.of("batch_id", batch, "status", "rolled_back", "saved", 0,
                "line", lastRow[0], "message", (lastRow[0] == 0 ? "" : "Row " + lastRow[0] + ": ") + message));
        } catch (org.springframework.dao.DataAccessException | org.springframework.transaction.TransactionException failure) {
            recordFailedImport(administrator, type, batch, namespace, csv, duplicates[0], "unconfirmed", "database error");
            return ResponseEntity.status(HttpStatus.SERVICE_UNAVAILABLE).body(Map.of("batch_id", batch, "status", "unconfirmed",
                "message", "The database could not confirm this batch. Check Audit Log and the saved ID mappings before retrying."));
        }
    }

    private void recordFailedImport(Map<String, Object> actor, String type, String batch, String source,
        ImportCsv.File csv, long duplicates, String status, String validation) {
        try {
            tx.executeWithoutResult(transaction -> {
                var details = new LinkedHashMap<>(importAudit(batch, source, csv, 0, duplicates, status, validation));
                if ("unconfirmed".equals(status)) {
                    details.remove("saved");
                    details.remove("rejected");
                }
                log(actor, "IMPORT_BATCH", type, null, null, details);
            });
        } catch (org.springframework.dao.DataAccessException | org.springframework.transaction.TransactionException unavailable) {
            LoggerFactory.getLogger(ClinicApi.class).warn("Could not record import result for batch {}", batch);
        }
    }

    private Map<String, Object> importAudit(String batch, String source, ImportCsv.File csv, int saved,
        long duplicates, String status, String validation) {
        return Map.of("batch_id", batch, "source", source, "filename", csv.name(), "submitted", csv.rows().size(),
            "saved", saved, "rejected", csv.rows().size() - saved, "duplicates", duplicates, "status", status, "validation", validation);
    }

    private void persistImportMapping(String source, String type, String external, long recordId) {
        db.update("""
            INSERT INTO import_record_mappings(source,record_type,source_id,record_id) VALUES(?,?,?,?)
            ON CONFLICT DO NOTHING
            """, source, type, external, recordId);
        if (counted("SELECT COUNT(*) FROM import_record_mappings WHERE source=? AND record_type=? AND source_id=? AND record_id=?",
            source, type, external, recordId) != 1) throw new ResponseStatusException(HttpStatus.CONFLICT, "An external ID was mapped differently.");
    }

    private Map<String, Object> saveImportedRow(String type, Map<String, Object> row, Map<String, Object> actor) {
        return switch (type) {
            case "patients" -> {
                long patientId = id(createRecord(type, row, actor, true).get("id"));
                yield Map.of("id", patientId, "credentials", provisionPatientAccount(patientId, row.get("name").toString(), actor, true));
            }
            case "appointments" -> {
                var values = clean(type, row, true);
                requireActivePatient(values.get("patient_id"));
                validateImportedAppointment(values, true);
                yield Map.of("id", insert(type, values));
            }
            case "notes" -> Map.of("id", treatmentNotes.save(null, row, actor, true, true));
            case "bills" -> recordBill(actor, row, true, true);
            case "expenses" -> recordExpense(actor, row, null, true);
            default -> createRecord(type, row, actor, true);
        };
    }

    @PostMapping("/imports/{type}")
    @Transactional
    public Map<String, Object> importRecord(@PathVariable String type, @RequestBody Map<String, Object> input,
                                            HttpServletRequest request) {
        var user = actor(request);
        if (!owner(user)) throw denied();
        if (!IMPORT_TYPES.contains(type)) throw bad("This record type cannot be imported.");
        if (input.values().stream().mapToLong(value -> Objects.toString(value, "").length()).sum() > 250_000) {
            throw bad("This CSV row is too large.");
        }
        var values = new LinkedHashMap<>(input);
        var allowed = fields(type).stream().map(field -> field.get("key").toString()).toList();
        if (!allowed.containsAll(values.keySet())) throw bad("Use the listed CSV column headers.");
        values.replaceAll((key, value) -> value instanceof String text ? (text.isBlank() ? null : text.strip()) : value);
        var normalized = clean(type, values, true);
        String fingerprint = importFingerprint(normalized);
        db.queryForList("SELECT pg_advisory_xact_lock(hashtext(?),hashtext(?))", "spine_motion.import." + type, fingerprint);
        if (previouslyImported(type, fingerprint)) throw importConflict();
        if ("income".equals(type) && "Patient payment".equalsIgnoreCase(normalized.get("source").toString())) {
            throw bad("Import patient payments through Payment History. Their income entries are recorded automatically.");
        }
        if ("patients".equals(type)) {
            var consentDate = (LocalDate) normalized.get("consent_date");
            if (consentDate.isBefore((LocalDate) normalized.get("birth_date")) || consentDate.isAfter(LocalDate.now(CLINIC_TIME_ZONE))) {
                throw bad("Use a consent date between the patient's birth date and today.");
            }
        }
        if (Set.of("income", "expenses", "notes").contains(type) && matchingImportedRecord(type, allowed, normalized)) {
            throw importConflict();
        }
        if ("appointments".equals(type) && counted("""
            SELECT count(*) FROM appointments WHERE patient_id=? AND service_id=? AND visit_date=? AND visit_time=?
              AND status=? AND visit_type=?
            """, normalized.get("patient_id"), normalized.get("service_id"), normalized.get("visit_date"),
            normalized.get("visit_time"), normalized.get("status"), normalized.get("visit_type")) > 0) throw importConflict();
        var result = createRecord(type, values, user, true);
        long recordId = id(result.get("id"));
        log(user, "IMPORT", type, recordId, null, Map.of("fingerprint", fingerprint, "actor_id", user.get("id")));
        return Map.of("id", recordId);
    }

    private boolean matchingImportedRecord(String type, List<String> fields, Map<String, Object> values) {
        // The table and fields come from the fixed module definitions. Compare the whole record.
        var comparisons = new ArrayList<String>();
        var arguments = new ArrayList<Object>();
        for (String field : fields) {
            Object value = values.get(field);
            String column = '"' + field + '"';
            if (value instanceof String text) {
                comparisons.add("lower(btrim(" + column + "))=lower(?)");
                arguments.add(text);
            } else {
                comparisons.add(column + " IS NOT DISTINCT FROM ?");
                arguments.add(value);
            }
        }
        return counted("SELECT count(*) FROM " + type + " WHERE " + String.join(" AND ", comparisons), arguments.toArray()) > 0;
    }

    private ResponseStatusException importConflict() {
        return duplicateImport(
            "A matching record already exists. Review the source and existing record before entering a distinct transaction.");
    }

    // ==================================================
    // GENERIC RECORD CREATION, UPDATES, AND REMOVALS
    // ==================================================
    @PostMapping("/records/{t}")
    @Transactional
    public Map<String, Object> create(@PathVariable
    String t, @RequestBody
    Map<String, Object> b, HttpServletRequest r) {
        if (t.equals("users")) return createAccount(b, accountAdministrator(r));
        var a = actor(r);
        access(t, a, true);
        return createRecord(t, b, a, false);
    }

    private Map<String, Object> createRecord(String t, Map<String, Object> b, Map<String, Object> a, boolean historical) {
        if (t.equals("payments")) return recordPayment(a, b, historical);
        if (t.equals("bills")) return recordBill(a, b, historical);
        if (t.equals("expenses")) return recordExpense(a, b, null);
        if (t.equals("notes")) {
            if (b.get("program_id") != null) access("programs", a, false);
            long noteId = treatmentNotes.save(null, b, a, historical);
            if (!historical) log(a, "Finalized".equals(b.get("status")) ? "FINALIZE" : "CREATE", t, noteId, null, null);
            return Map.of("id", noteId);
        }
        b = new LinkedHashMap<>(b);
        if (t.equals("reminders")) {
            if (b.containsKey("channel")) ReminderTemplates.channel(b.get("channel"));
            b.put("channel", ReminderTemplates.CHANNEL);
        }
        if (patient(a)) {
            b.put("patient_id", a.get("patient_id"));
            if (t.equals("appointments")) {
                b.put("status", "Pending");
                b.remove("meeting_link");
            }
        }
        boolean customProgram = t.equals("programs") && b.containsKey("custom_program_name");
        if (customProgram) b.put("name", optionName(b.get("custom_program_name"), "Program name"));
        var v = clean(t, b, true);
        boolean exerciseReused = false;
        if (t.equals("programs")) {
            resolveProgramName(v, customProgram);
            exerciseReused = resolveAssignmentExercise(v, b, a, null);
            storePrescribedRepetitions(v);
        }
        if (t.equals("exercises")) validateExerciseLibraryRecord(v, null);
        if (t.equals("services")) ensureUniqueServiceName(v, null);
        if (t.equals("categories")) {
            ensureUniqueExpenseCategory(v, null, -1);
            String status = b.containsKey("status")
                ? requireExpenseCategoryStatus(v.get("status"))
                : b.containsKey("active") && b.get("active") instanceof Boolean active
                    ? ExpenseCategoryStatus.fromActive(active) : ExpenseCategoryStatus.ACTIVE;
            if (b.containsKey("active") && !(b.get("active") instanceof Boolean)) {
                throw bad("Choose a valid expense category status.");
            }
            if (b.containsKey("status") && b.containsKey("active")
                && ((Boolean) b.get("active")) != ExpenseCategoryStatus.isAvailable(status)) {
                throw bad("Expense category status and availability must match.");
            }
            v.put("status", status);
            v.put("active", ExpenseCategoryStatus.isAvailable(status));
        }
        if (t.equals("recurring")) {
            requireActiveExpenseCategory(v.get("category_id"));
            LocalDate firstDue = Objects.requireNonNull(localDate(v.get("next_due")));
            LocalDate endDate = localDate(v.get("end_date"));
            if (endDate != null && endDate.isBefore(firstDue)) {
                throw bad("The end date cannot be earlier than the first scheduled occurrence.");
            }
            v.put("first_due", firstDue);
            v.put("anchor_day", firstDue.getDayOfMonth());
            v.put("active", true);
            v.put("archived", false);
        }
        if (t.equals("patients")) {
            if (!truth(v.get("consent"))) throw bad("Privacy consent is required");
            lockPatientRegistration(v);
            long patientId = insert(t, v);
            if (historical) return Map.of("id", patientId);
            var credentials = provisionPatientAccount(patientId, v.get("name").toString(), a);
            log(a, "CREATE", t, patientId, null, safe(v));
            return Map.of("id", patientId, "credentials", credentials);
        }
        if (t.equals("messages") && v.get("patient_id") == null) throw bad("Select a patient conversation.");
        if (v.get("patient_id") != null) {
            requireActivePatient(v.get("patient_id"));
        }
        if (t.equals("appointments")) {
            if (v.get("status") instanceof String status && Set.of("Cancelled", "No-show").contains(status)
                && Objects.toString(v.get("reason"), "").isBlank()) throw bad("Enter the reason for changing the appointment");
            if ("In clinic".equals(v.get("visit_type"))) v.put("meeting_link", null);
            else validateMeetingLink(v.get("meeting_link"));
            snapshotAppointmentService(v, b);
            validateClinicAppointmentTime(v.get("visit_date"), v.get("visit_time"));
            if (patient(a) && LocalDate.parse(v.get("visit_date").toString()).isBefore(LocalDate.now(CLINIC_TIME_ZONE))) throw bad("Choose today or a later date");
            requireOnlineMeetingLink(v);
            checkAppointment(v, null);
        }
        if (t.equals("messages")) {
            v.put("sender", a.get("username"));
            v.put("sender_id", a.get("id"));
            v.put("sender_side", patient(a) ? "PATIENT" : "CLINIC");
        }
        if (Set.of("income", "expenses", "recurring").contains(t) && dec(v.get("amount")).signum() <= 0) {
            throw bad(t.equals("expenses") ? "Please enter a valid expense amount greater than ₱0.00."
                : t.equals("recurring") ? INVALID_RECURRING_AMOUNT : "Amount must be positive");
        }
        if (t.equals("reminders")) {
            v.putIfAbsent("active", true);
            reminderTarget(b, v, null);
            v.put("created_by", a.get("id"));
            validateReminder(v, v, null);
        }
        final long rid;
        try {
            rid = insert(t, v);
        } catch (DuplicateKeyException error) {
            if (t.equals("reminders") && Boolean.TRUE.equals(v.get("appointment_specific"))) throw duplicateTargetReminder();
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
        log(a, "CREATE", t, rid, null, t.equals("messages") ? Map.of("patient_id", v.get("patient_id")) : safe(v));
        return exerciseReused ? Map.of("id", rid, "exercise_reused", true) : Map.of("id", rid);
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
        if (t.equals("users")) return editAccount(rid, b, accountAdministrator(r));
        var a = actor(r);
        access(t, a, true);
        if (t.equals("notes")) {
            if (b.get("program_id") != null) access("programs", a, false);
            treatmentNotes.save(rid, b, a, false);
            log(a, "Finalized".equals(b.get("status")) ? "FINALIZE" : "UPDATE", t, rid, null, null);
            return Map.of("ok", true);
        }
        if (patient(a) || Set.of("payments", "bills", "messages").contains(t)) throw denied();
        String reminderScope = "reminders".equals(t) ? " AND channel='In-App'" : "";
        var old = row("SELECT * FROM \"" + t + "\" WHERE id=?" + reminderScope + " FOR UPDATE", rid);
        if (t.equals("patients") && old.get("archived_at") != null) {
            throw new ResponseStatusException(HttpStatus.NOT_FOUND, "Active patient record not found");
        }
        if (t.equals("appointments") && "Cancelled".equals(old.get("status"))
            && b.containsKey("status") && !"Cancelled".equals(b.get("status"))) {
            throw new ResponseStatusException(HttpStatus.CONFLICT, "Cancelled appointments cannot be approved or reopened.");
        }
        if (t.equals("income") && old.get("payment_id") != null) throw bad("Payment-linked income cannot be edited directly");
        boolean customProgram = t.equals("programs") && b.containsKey("custom_program_name");
        if (customProgram) {
            b = new LinkedHashMap<>(b);
            b.put("name", optionName(b.get("custom_program_name"), "Program name"));
        } else if (t.equals("programs") && Objects.equals(b.get("name"), old.get("name"))) {
            // Retain the original value of a historical program, including its spelling and spacing.
            b = new LinkedHashMap<>(b);
            b.remove("name");
        }
        var v = clean(t, b, false);
        boolean exerciseReused = false;
        if (t.equals("programs")) {
            if (v.containsKey("name")) resolveProgramName(v, customProgram);
            exerciseReused = resolveAssignmentExercise(v, b, a, old);
            storePrescribedRepetitions(v);
        }
        if (t.equals("exercises")) validateExerciseLibraryRecord(v, old);
        if (t.equals("programs") && v.containsKey("patient_id") && !Objects.equals(v.get("patient_id"), old.get("patient_id"))
            && counted("SELECT COUNT(*) FROM notes WHERE program_id=?", rid) > 0) {
            throw new ResponseStatusException(HttpStatus.CONFLICT, "An exercise program linked to a treatment note must remain with its patient.");
        }
        if (t.equals("reminders")) reminderTarget(b, v, old);
        var merged = new LinkedHashMap<>(old);
        merged.putAll(v);
        for (var f : fields(t)) {
            if (t.equals("programs") && "repetitions".equals(f.get("key")) && merged.get("repetitions_text") != null) continue;
            if (truth(f.get("required")) && (!(f.get("key") instanceof String key) || merged.get(key) == null)) {
                throw bad(f.get("label") + " is required");
            }
        }
        if (Set.of("income", "expenses", "recurring").contains(t) && v.containsKey("amount")
            && dec(v.get("amount")).signum() <= 0) {
            throw bad(t.equals("expenses") ? "Please enter a valid expense amount greater than ₱0.00."
                : t.equals("recurring") ? INVALID_RECURRING_AMOUNT : "Amount must be positive");
        }
        if (t.equals("reminders")) {
            validateReminder(v, merged, rid);
            v.put("updated_at", java.sql.Timestamp.from(Instant.now()));
        }
        if (t.equals("appointments")) {
            if (v.containsKey("patient_id") && !Objects.equals(v.get("patient_id"), old.get("patient_id"))
                && counted("SELECT COUNT(*) FROM notes WHERE appointment_id=?", rid) > 0) {
                throw new ResponseStatusException(HttpStatus.CONFLICT, "An appointment with a treatment note must remain linked to its patient.");
            }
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
            boolean serviceChanged = v.containsKey("service_id") && id(v.get("service_id")) != id(old.get("service_id"));
            boolean patientChanged = v.containsKey("patient_id") && id(v.get("patient_id")) != id(old.get("patient_id"));
            if ((serviceChanged || patientChanged) && counted("SELECT COUNT(*) FROM bills WHERE appointment_id=?", rid) > 0) {
                throw new ResponseStatusException(HttpStatus.CONFLICT, "An appointment with an issued bill must keep its service and patient.");
            }
            if (serviceChanged) snapshotAppointmentService(v, b);
            boolean typeChanged = !Objects.equals(old.get("visit_type"), merged.get("visit_type"));
            if (statusChanged || typeChanged) requireOnlineMeetingLink(merged);
            if (rescheduled || statusChanged) checkAppointment(merged, rid);
        }
        if (t.equals("services") && !v.isEmpty()) {
            ensureUniqueServiceName(v, rid);
            v.put("updated_at", OffsetDateTime.now(ZoneOffset.UTC));
        }
        if (t.equals("categories")) {
            ensureUniqueExpenseCategory(v, old.get("name"), rid);
            if (b.containsKey("status") || b.containsKey("active")) {
                String status;
                if (b.containsKey("status")) {
                    status = requireExpenseCategoryStatus(v.get("status"));
                } else {
                    if (!(b.get("active") instanceof Boolean active)) {
                        throw bad("Choose a valid expense category status.");
                    }
                    status = ExpenseCategoryStatus.fromActive(active);
                }
                if (b.containsKey("active")) {
                    if (!(b.get("active") instanceof Boolean active)
                        || active != ExpenseCategoryStatus.isAvailable(status)) {
                        throw bad("Expense category status and availability must match.");
                    }
                }
                v.put("status", status);
                v.put("active", ExpenseCategoryStatus.isAvailable(status));
            }
        }
        if (t.equals("recurring")) {
            LocalDate today = LocalDate.now(CLINIC_TIME_ZONE);
            boolean wasActive = truth(old.get("active"));
            boolean wasArchived = truth(old.get("archived"));
            boolean archiveRequested = truth(v.get("archived")) && !wasArchived;
            boolean resumeAdjustedNextDue = false;
            if (wasArchived) {
                throw new ResponseStatusException(HttpStatus.CONFLICT, "Archived recurring schedules are read-only.");
            }
            if (v.containsKey("frequency")
                && !Set.of("Weekly", "Every Two Weeks", "Monthly", "Quarterly", "Semi-annually", "Annually")
                    .contains(v.get("frequency"))) {
                throw bad("Choose a valid recurrence frequency.");
            }
            if (v.containsKey("end_date") && localDate(v.get("end_date")) != null
                && localDate(v.get("end_date")).isBefore(Objects.requireNonNull(localDate(merged.get("first_due"))))) {
                throw bad("The end date cannot be earlier than the first scheduled occurrence.");
            }
            if (archiveRequested) {
                v.put("active", false);
                v.put("archived_on", today);
            }
            if (v.containsKey("active") && !archiveRequested) {
                boolean willBeActive = truth(v.get("active"));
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
                        LocalDate start = Objects.requireNonNull(localDate(merged.get("next_due")));
                        LocalDate endDate = localDate(merged.get("end_date"));
                        if (truth(merged.get("archived")) && localDate(merged.get("archived_on")) != null
                            && (endDate == null || localDate(merged.get("archived_on")).isBefore(endDate))) {
                            endDate = localDate(merged.get("archived_on"));
                        }
                        LocalDate next = nextUnpaidOccurrence(start,
                            Objects.toString(merged.get("frequency"), ""),
                            ((Number) merged.get("anchor_day")).intValue(), endDate,
                            recurringPausePeriods(rid), recurringPaidDates(rid), true);
                        v.put("next_due", next);
                        merged.put("next_due", next);
                        resumeAdjustedNextDue = true;
                    }
                }
            }
            if (v.containsKey("next_due")) {
                LocalDate oldDue = Objects.requireNonNull(localDate(old.get("next_due")));
                LocalDate newDue = Objects.requireNonNull(localDate(v.get("next_due")));
                if (!newDue.equals(oldDue) && !resumeAdjustedNextDue) {
                    if (!oldDue.isAfter(today)) {
                        throw new ResponseStatusException(HttpStatus.CONFLICT,
                            "Resolve the current due occurrence before changing its schedule date.");
                    }
                    if (newDue.isBefore(today)) throw bad("The next scheduled date cannot be in the past.");
                    v.put("anchor_day", newDue.getDayOfMonth());
                }
            }
            if (!v.isEmpty() && v.containsKey("anchor_day")) merged.put("anchor_day", v.get("anchor_day"));
        }
        if ((t.equals("expenses") || t.equals("recurring")) && v.containsKey("category_id")
            && id(v.get("category_id")) != id(old.get("category_id"))) requireActiveExpenseCategory(v.get("category_id"));
        if (t.equals("expenses")) {
            if (truth(b.get("remove_receipt"))) {
                db.update("DELETE FROM expense_receipts WHERE expense_id=?", rid);
                v.put("receipt_name", null);
                log(a, "DETACH", "expenses", rid, null, null);
            }
            if (!v.isEmpty()) v.put("updated_at", OffsetDateTime.now(ZoneOffset.UTC));
        }
        if (v.get("patient_id") != null && !Objects.equals(v.get("patient_id"), old.get("patient_id"))) {
            requireActivePatient(v.get("patient_id"));
        }
        merged.putAll(v);
        try {
            update(t, rid, v);
        } catch (DuplicateKeyException error) {
            if (t.equals("reminders") && Boolean.TRUE.equals(merged.get("appointment_specific"))) throw duplicateTargetReminder();
            throw error;
        }
        if (t.equals("patients") && !Objects.equals(old.get("name"), merged.get("name"))) {
            db.update("UPDATE users SET name=? WHERE patient_id=? AND role='PATIENT'", merged.get("name"), rid);
        }
        log(a, "UPDATE", t, rid, safe(old), safe(merged));
        return exerciseReused ? Map.of("ok", true, "exercise_reused", true) : Map.of("ok", true);
    }

    @DeleteMapping("/records/{t}/{rid}")
    @Transactional
    public Map<String, Boolean> delete(@PathVariable
    String t, @PathVariable
    long rid, HttpServletRequest r) {
        if (t.equals("users")) return deleteAccount(rid, accountAdministrator(r), r.getParameter("patientId"));
        var a = actor(r);
        if ("patients".equals(t) || "appointments".equals(t)) {
            if (patient(a)) throw denied();
            access(t, a, false);
            return "patients".equals(t) ? deletePatient(rid, a, r.getParameter("patientAction")) : deleteAppointment(rid, a);
        }
        access(t, a, true);
        if (t.equals("notes")) {
            treatmentNotes.deleteDraft(rid);
            log(a, "DELETE", t, rid, null, null);
            return Map.of("ok", true);
        }
        if (!owner(a) || Set.of("messages", "bills", "payments").contains(t)) throw denied();
        String reminderScope = "reminders".equals(t) ? " AND channel='In-App'" : "";
        var old = row("SELECT * FROM \"" + t + "\" WHERE id=?" + reminderScope + " FOR UPDATE", rid);
        if (t.equals("services")) {
            if (db.update("UPDATE services SET active=FALSE,updated_at=CURRENT_TIMESTAMP WHERE id=? AND active", rid) > 0) {
                log(a, "DEACTIVATE", t, rid, safe(old), Map.of("active", false));
            }
            return Map.of("ok", true);
        }
        if (t.equals("income") && old.get("payment_id") != null) throw bad("Payment-linked income cannot be deleted directly");
        if (t.equals("expenses") && old.get("recurring_id") != null) {
            throw new ResponseStatusException(HttpStatus.CONFLICT,
                "Recurring expense entries are part of the schedule history and cannot be deleted.");
        }
        if (t.equals("categories") && (counted("SELECT COUNT(*) FROM expenses WHERE category_id=?", rid) > 0
            || counted("SELECT COUNT(*) FROM recurring WHERE category_id=?", rid) > 0)) {
            throw new ResponseStatusException(HttpStatus.CONFLICT,
                "This expense category cannot be deleted because it is linked to existing financial records. Please deactivate the category instead.");
        }
        if (t.equals("recurring") && counted("SELECT COUNT(*) FROM expenses WHERE recurring_id=?", rid) > 0) {
            throw new ResponseStatusException(HttpStatus.CONFLICT, "This schedule has recorded expenses and must be kept for financial history.");
        }
        if (t.equals("reminders") && counted("""
            SELECT COUNT(*) FROM appointment_reminder_deliveries WHERE reminder_id=?
              AND (channel IS DISTINCT FROM 'In-App' OR status<>'Scheduled' OR attempts>0 OR available_at IS NOT NULL)
            """, rid) > 0) {
            throw new ResponseStatusException(HttpStatus.CONFLICT, "Cannot delete this reminder setting because it has delivery history.");
        }
        deleteRecord(t, rid, "record");
        log(a, "DELETE", t, rid, safe(old), null);
        return Map.of("ok", true);
    }

    @GetMapping("/records/users/{accountId}/removal-preview")
    public Map<String, Object> previewAccountRemoval(@PathVariable long accountId, HttpServletRequest request) {
        var administrator = actor(request);
        access("users", administrator, true);
        var account = row("SELECT id,username,name,role,patient_id FROM users WHERE id=?", accountId);
        checkAccountDeletion(accountId, account, administrator);
        if (account.get("patient_id") != null) {
            long patientId = id(account.get("patient_id"));
            var patient = row("SELECT * FROM patients WHERE id=?", patientId);
            account.put("patient_name", patient.get("name"));
            account.put("patient_removable", "PATIENT".equals(account.get("role")) && canRemoveAccountPatient(patientId, patient));
        }
        return account;
    }

    private void checkAccountDeletion(long accountId, Map<String, Object> account, Map<String, Object> administrator) {
        if (accountId == id(administrator.get("id"))) throw bad("You cannot delete the account you are signed in with.");
        if ("OWNER".equals(account.get("role"))) requireRemainingOwner(accountId, true, true);
    }

    private boolean canRemoveAccountPatient(long patientId, Map<String, Object> patientRecord) {
        return "delete".equals(patientRemovalAction(patientId, patientRecord, List.of()))
            && Objects.toString(patientRecord.get("condition_name"), "").isBlank()
            && counted("SELECT COUNT(*) FROM reminders WHERE target_patient_id=?", patientId) == 0
            && counted("SELECT COUNT(*) FROM appointment_reminder_deliveries WHERE patient_id=?", patientId) == 0;
    }

    private Map<String, Boolean> deleteAccount(long accountId, Map<String, Object> administrator, @Nullable String patientToDelete) {
        var linkedId = row("SELECT patient_id FROM users WHERE id=?", accountId).get("patient_id");
        Map<String, Object> linkedPatient = linkedId == null ? Map.of() : row("SELECT * FROM patients WHERE id=? FOR UPDATE", linkedId);
        var account = row("SELECT * FROM users WHERE id=? FOR UPDATE", accountId);
        checkAccountDeletion(accountId, account, administrator);
        if (patientToDelete != null && (!"PATIENT".equals(account.get("role"))
            || linkedId == null || !patientToDelete.equals(linkedId.toString())
            || !canRemoveAccountPatient(id(linkedId), linkedPatient))) {
            throw new ResponseStatusException(HttpStatus.CONFLICT,
                "The linked patient record has changed or must be kept. Review deletion again.");
        }

        try {
            checkAccountDeleteConstraints(patientToDelete != null);
            db.update("""
                UPDATE notes SET former_recorded_by=recorded_by,recorded_by=NULL,
                    recorded_by_name=COALESCE(recorded_by_name,?) WHERE recorded_by=?
                """, account.get("name"), accountId);
            db.update("UPDATE note_amendments SET former_author_id=author_id,author_id=NULL WHERE author_id=?", accountId);
            db.update("UPDATE messages SET former_sender_name=?,former_sender_role=? WHERE sender_id=?",
                account.get("name"), account.get("role"), accountId);
            db.update("DELETE FROM message_hides WHERE user_id=?", accountId);
            db.update("DELETE FROM user_profile_pictures WHERE user_id=?", accountId);
            deleteRecord("users", accountId, "user account");
            if (counted("SELECT COUNT(*) FROM users WHERE id=?", accountId) != 0) {
                throw new ResponseStatusException(HttpStatus.CONFLICT, "The database did not remove the user account.");
            }
            if (patientToDelete != null) {
                deleteRecord("patients", id(linkedId), "patient record");
                log(administrator, "DELETE", "patients", id(linkedId), Map.of("account_id", accountId), null);
            }
            var audit = new LinkedHashMap<String, Object>();
            audit.put("username", account.get("username"));
            audit.put("name", account.get("name"));
            audit.put("role", account.get("role"));
            audit.put("patient_id", linkedId);
            log(administrator, "DELETE_ACCOUNT", "users", accountId, audit, null);
            return Map.of("ok", true);
        } catch (DataIntegrityViolationException error) {
            throw new ResponseStatusException(HttpStatus.CONFLICT,
                "This user account could not be deleted because protected related records exist.", error);
        }
    }

    private void checkAccountDeleteConstraints(boolean deletingPatient) {
        // Unknown automatic delete actions must be reviewed before an account or its patient can be removed.
        if (counted("""
            SELECT COUNT(*) FROM pg_constraint
            WHERE contype='f' AND confdeltype IN ('c','n','d') AND (
                (confrelid='users'::regclass AND (conrelid,conname,confdeltype) NOT IN (
                    ('user_profile_pictures'::regclass,'user_profile_pictures_user_id_fkey','c'),
                    ('messages'::regclass,'messages_sender_id_fkey','n'),
                    ('messages'::regclass,'messages_deleted_by_fkey','n'),
                    ('message_hides'::regclass,'message_hides_user_id_fkey','n'),
                    ('message_revisions'::regclass,'message_revisions_editor_id_fkey','n'),
                    ('reminders'::regclass,'reminders_created_by_fkey','n')))
                OR (? AND confrelid='patients'::regclass AND (conrelid,conname,confdeltype) NOT IN (
                    ('reminders'::regclass,'reminders_target_patient_id_fkey','n')))
            )
            """, deletingPatient) != 0) {
            throw new ResponseStatusException(HttpStatus.CONFLICT,
                "The database has an account relationship that must be reviewed before deletion.");
        }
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
        // The appointment row is locked. An unattempted scheduled job can be
        // removed by the existing foreign key without losing delivery history.
        if (counted("""
            SELECT COUNT(*) FROM appointment_reminder_deliveries WHERE appointment_id=?
              AND (channel IS DISTINCT FROM 'In-App' OR status<>'Scheduled' OR attempts>0 OR available_at IS NOT NULL)
            """, appointmentId) > 0) {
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

    // ==================================================
    // AUDIT LOG AND GLOBAL EXCEPTION RESPONSE HANDLING
    // ==================================================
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
            var message = Objects.toString(e.getReason(), "Request failed");
            if (e instanceof FinanceValidation validation) {
                return ResponseEntity.status(e.getStatusCode()).body(Map.of("message", message, "field", validation.field));
            }
            return ResponseEntity.status(e.getStatusCode()).body(Map.of("message", message));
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
            return ResponseEntity.status(HttpStatus.CONTENT_TOO_LARGE).body(Map.of("message", "Choose a supported CSV file no larger than 2 MB."));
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
