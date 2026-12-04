package ph.spinemotion;

import jakarta.servlet.http.*;
import org.springframework.http.*;
import org.springframework.jdbc.core.*;
import org.jspecify.annotations.NonNull;
import org.jspecify.annotations.Nullable;
import org.springframework.security.crypto.password.PasswordEncoder;
import org.springframework.security.authentication.UsernamePasswordAuthenticationToken;
import org.springframework.security.core.GrantedAuthority;
import org.springframework.security.core.authority.SimpleGrantedAuthority;
import org.springframework.security.core.context.SecurityContextHolder;
import org.springframework.security.web.context.HttpSessionSecurityContextRepository;
import java.nio.charset.StandardCharsets;
import java.security.MessageDigest;
import org.springframework.transaction.annotation.Transactional;
import org.springframework.transaction.support.TransactionTemplate;
import org.springframework.web.bind.annotation.*;
import org.springframework.web.multipart.MultipartFile;
import org.springframework.web.server.ResponseStatusException;
import java.util.*;
import java.time.*;

@RestController
@RequestMapping("/api")
public class ClinicAuthApi {
    private final JdbcTemplate db;
    private final PasswordEncoder enc;
    private final TransactionTemplate tx;
    private final HttpSessionSecurityContextRepository sessions;
    private final ClinicSupport support;
    private final ClinicAccountsApi accounts;

    ClinicAuthApi(JdbcTemplate db, PasswordEncoder enc, TransactionTemplate tx,
            HttpSessionSecurityContextRepository sessions, ClinicSupport support, ClinicAccountsApi accounts) {
        this.db = db;
        this.enc = enc;
        this.tx = tx;
        this.sessions = sessions;
        this.support = support;
        this.accounts = accounts;
    }

    private static final String ACTIVATION_USER = "activationUser";
    private static final String ACTIVATION_DEADLINE = "activationDeadline";

    private static final long MAX_PROFILE_PICTURE_BYTES = 5L * 1024 * 1024;

    private Map<String, Object> authenticate(String username, Object rawPassword, String invalidMessage) {
        if (rawPassword == null || rawPassword.toString().getBytes(StandardCharsets.UTF_8).length > 72) {
            throw new ResponseStatusException(HttpStatus.UNAUTHORIZED, invalidMessage);
        }
        var rows = db.queryForList("SELECT * FROM users WHERE lower(username)=lower(?)", username.trim());
        if (rows.isEmpty()) throw new ResponseStatusException(HttpStatus.UNAUTHORIZED, invalidMessage);
        var u = rows.get(0);
        var lock = u.get("locked_until");
        if (lock != null && support.counted("SELECT COUNT(*) FROM users WHERE id=? AND locked_until>NOW()", u.get("id")) > 0) {
            throw new ResponseStatusException(HttpStatus.TOO_MANY_REQUESTS, "Account temporarily locked");
        }
        if (lock != null) {
            db.update("UPDATE users SET failed_attempts=0,locked_until=NULL WHERE id=? AND locked_until<=NOW()", u.get("id"));
        }
        var passwordHash = u.get("password_hash");
        if (!support.truth(u.get("active")) || passwordHash == null || !enc.matches(String.valueOf(rawPassword), passwordHash.toString())) {
            failedAuthentication(u, "LOGIN_FAILED");
            throw new ResponseStatusException(HttpStatus.UNAUTHORIZED, invalidMessage);
        }
        return u;
    }

    private void failedAuthentication(Map<String, Object> user, String action) {
        db.update("UPDATE users SET failed_attempts=failed_attempts+1, locked_until=CASE WHEN failed_attempts+1>=5 THEN CURRENT_TIMESTAMP + INTERVAL '15 minutes' ELSE locked_until END WHERE id=?", user.get("id"));
        support.log(user, action, "users", support.id(user.get("id")), null, null);
    }

    private Map<String, Object> startSession(HttpServletRequest req, @NonNull HttpServletResponse response, Object uid, long version) {
        var previous = req.getSession(false);
        if (previous != null) previous.invalidate();
        req.getSession(true).setAttribute("uid", uid);
        req.getSession().setAttribute(ClinicSupport.SESSION_VERSION, version);
        var user = support.actor(req);
        var authentication = UsernamePasswordAuthenticationToken.authenticated(
            Objects.requireNonNull(user.get("username")), null,
            Objects.requireNonNull(List.<GrantedAuthority>of(new SimpleGrantedAuthority("ROLE_" + support.role(user)))));
        var context = SecurityContextHolder.createEmptyContext();
        context.setAuthentication(authentication);
        SecurityContextHolder.setContext(context);
        sessions.saveContext(context, req, response);
        return user;
    }

    @PostMapping("/login")
    public ResponseEntity<?> login(@RequestBody
    Map<String, Object> b, HttpServletRequest req, @NonNull HttpServletResponse response) {
        var u = authenticate(String.valueOf(b.getOrDefault("username", "")), b.get("password"), "Invalid username or password");
        String portal = String.valueOf(b.getOrDefault("portal", ""));
        boolean patientAccount = "PATIENT".equals(String.valueOf(u.get("role")));
        if ((!portal.equals("patient") && !portal.equals("clinic")) || (portal.equals("patient") != patientAccount)) {
            support.log(u, "LOGIN_PORTAL_MISMATCH", "users", support.id(u.get("id")), null, null);
            return ResponseEntity.status(403).body(Map.of("message", "This account belongs to a different portal. Change account type and try again."));
        }
        long version = support.sessionVersion(u.get("session_version"));
        if (support.truth(u.get("must_change_password"))) {
            if (!pendingActivation(u)) throw support.denied();
            var previous = req.getSession(false);
            if (previous != null) previous.invalidate();
            SecurityContextHolder.clearContext();
            var activation = req.getSession(true);
            activation.setAttribute(ACTIVATION_USER, u.get("id"));
            activation.setAttribute(ClinicSupport.SESSION_VERSION, version);
            activation.setAttribute(ACTIVATION_DEADLINE, Instant.now().plus(Duration.ofMinutes(15)));
            activation.setMaxInactiveInterval(15 * 60);
            support.log(u, "START_ACTIVATION", "users", support.id(u.get("id")), null, null);
            return ResponseEntity.ok(activationPrompt(u));
        }
        db.update("UPDATE users SET failed_attempts=0,locked_until=NULL WHERE id=?", u.get("id"));
        support.log(u, "LOGIN", "users", support.id(u.get("id")), null, null);
        return ResponseEntity.ok(startSession(req, response, u.get("id"), version));
    }

    @PostMapping("/register")
    public ResponseEntity<?> register(@RequestBody
    Map<String, Object> b, HttpServletRequest req, @NonNull HttpServletResponse response) {
        String portal = String.valueOf(b.getOrDefault("portal", ""));
        if (!portal.equals("patient") && !portal.equals("clinic")) throw support.bad("Choose a valid portal");
        String username = support.requiredText(b, "username", "Username");
        if (username.length() > 255) throw support.bad("Username is too long");
        if (!(b.get("password") instanceof String password)) throw support.bad("Password is required");
        support.validatePassword(password);
        if (!password.equals(b.get("confirmPassword"))) throw support.bad("Passwords do not match");
        if (support.counted("SELECT COUNT(*) FROM users WHERE lower(username)=lower(?)", username) > 0) {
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
            patientInput.put("consent_date", LocalDate.now(ClinicSupport.CLINIC_TIME_ZONE).toString());
            patientData = support.clean("patients", patientInput, true);
            if (!support.truth(patientData.get("consent"))) throw support.bad("Privacy consent is required");
            patientData.put("name", support.requiredText(b, "name", "Full name"));
            patientData.put("condition_name", support.requiredText(b, "condition_name", "Condition / reason for visit"));
            user.put("name", patientData.get("name"));
            user.put("role", "PATIENT");
            auditActor = Map.of("username", username);
        } else {
            String ownerUsername = String.valueOf(b.getOrDefault("ownerUsername", "")).trim();
            Object ownerPassword = b.get("ownerPassword");
            if (ownerUsername.isBlank() || ownerPassword == null || ownerPassword.toString().isEmpty()) throw support.bad("Clinic owner credentials are required");
            var ownerUser = authenticate(ownerUsername, ownerPassword, "Invalid clinic owner credentials");
            if (!support.owner(ownerUser)) {
                support.log(ownerUser, "REGISTER_UNAUTHORIZED", "users", support.id(ownerUser.get("id")), null, null);
                throw new ResponseStatusException(HttpStatus.FORBIDDEN, "Only an active clinic owner can authorize new staff accounts");
            }
            db.update("UPDATE users SET failed_attempts=0,locked_until=NULL WHERE id=?", ownerUser.get("id"));
            String name = support.requiredText(b, "name", "Full name");
            user.put("name", name);
            user.put("role", "STAFF");
            auditActor = ownerUser;
        }

        final var finalPatientData = patientData;
        final var finalAuditActor = auditActor;
        Long uid = tx.execute(status -> {
            if (finalPatientData != null) {
                accounts.lockPatientRegistration(finalPatientData);
                long pid = support.insert("patients", finalPatientData);
                user.put("patient_id", pid);
                support.log(finalAuditActor, "REGISTER_PATIENT", "patients", pid, null, support.safe(finalPatientData));
            }
            long newUid = support.insert("users", user);
            support.log(finalAuditActor, "REGISTER", "users", newUid, null, support.safe(user));
            support.log(Map.of("username", username), "LOGIN", "users", newUid, null, null);
            return newUid;
        });
        return ResponseEntity.ok(startSession(req, response, uid, 0));
    }

    private boolean pendingActivation(Map<String, Object> user) {
        return accounts.pendingPatientAccount(user) || (support.truth(user.get("managed_password_reset"))
            && support.truth(user.get("active")) && support.truth(user.get("must_change_password")));
    }

    private Map<String, Object> activationPrompt(Map<String, Object> user) {
        if (!support.truth(user.get("managed_password_reset"))) {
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
                && support.sessionVersion(users.get(0).get("session_version")) == support.sessionVersion(request.getSession().getAttribute(ClinicSupport.SESSION_VERSION))) {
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
        if (!(input.get("password") instanceof String password)) throw support.bad("New password is required");
        support.validatePassword(password);
        if (!password.equals(input.get("confirmPassword"))) throw support.bad("Passwords do not match");
        long version = support.sessionVersion(request.getSession().getAttribute(ClinicSupport.SESSION_VERSION));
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
                || support.sessionVersion(users.get(0).get("session_version")) != version) {
                return activationError(HttpStatus.UNAUTHORIZED, "Activation session expired. Sign in again.");
            }
            var user = users.get(0);
            if (support.truth(user.get("locked"))) {
                return activationError(HttpStatus.TOO_MANY_REQUESTS, "Account temporarily locked. Try again later.");
            }
            if (!support.truth(user.get("managed_password_reset"))) {
                String code = support.requiredText(input, "code", "Activation code");
                if (!support.truth(user.get("code_valid")) || !(user.get("activation_code_hash") instanceof byte[] hash)) {
                    return activationError(HttpStatus.GONE, "Activation code expired. Contact the clinic for a replacement.");
                }
                if (!code.matches("[A-Za-z0-9_-]{32}") || !MessageDigest.isEqual(hash, accounts.activationHash(code))) {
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
            support.log(user, support.truth(user.get("managed_password_reset")) ? "CHANGE_TEMPORARY_PASSWORD" : "ACTIVATE_PATIENT_ACCOUNT",
                "users", support.id(uid), null, null);
            support.log(user, "LOGIN", "users", support.id(uid), null, null);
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
        var account = support.actor(r);
        var pictures = db.queryForList(
            "SELECT updated_at FROM user_profile_pictures WHERE user_id=?", account.get("id"));
        account.put("profile_picture_updated_at",
            pictures.isEmpty() ? null : pictures.get(0).get("updated_at"));
        return account;
    }

    @GetMapping("/profile-picture")
    public ResponseEntity<byte[]> profilePicture(HttpServletRequest request) {
        return readProfilePicture(support.id(support.actor(request).get("id")));
    }

    @GetMapping("/profile-pictures/{userId}")
    public ResponseEntity<byte[]> sharedProfilePicture(@PathVariable long userId, HttpServletRequest request) {
        var viewer = support.actor(request);
        if (support.id(viewer.get("id")) != userId && !support.owner(viewer) && !canSeeProfilePicture(viewer, userId)) {
            throw new ResponseStatusException(HttpStatus.NOT_FOUND, "Profile picture not found");
        }
        return readProfilePicture(userId);
    }

    private boolean canSeeProfilePicture(Map<String, Object> viewer, long userId) {
        boolean patientViewer = support.patient(viewer);
        if (!patientViewer) {
            if (!"STAFF".equals(support.role(viewer))) return false;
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
            """ + ClinicMessagesApi.MESSAGE_VISIBLE;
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
        var account = support.actor(request);
        if (picture.isEmpty() || picture.getSize() > MAX_PROFILE_PICTURE_BYTES) {
            throw support.bad("Choose a JPG, JPEG, PNG, or WebP image up to 5 MB.");
        }
        byte[] content = picture.getBytes();
        String contentType = profilePictureContentType(content);
        String suppliedType = picture.getContentType();
        if (suppliedType != null && !suppliedType.isBlank()
            && !suppliedType.equalsIgnoreCase(contentType)
            && !(contentType.equals("image/jpeg") && suppliedType.equalsIgnoreCase("image/jpg"))) {
            throw support.bad("Unsupported image format. Use JPG, JPEG, PNG, or WebP.");
        }
        long userId = support.id(account.get("id"));
        db.update("""
            INSERT INTO user_profile_pictures(user_id,content_type,content,updated_at)
            VALUES(?,?,?,CURRENT_TIMESTAMP)
            ON CONFLICT(user_id) DO UPDATE SET content_type=EXCLUDED.content_type,
                content=EXCLUDED.content,updated_at=CURRENT_TIMESTAMP
            """, userId, contentType, content);
        support.log(account, "PROFILE_PICTURE_CHANGED", "user_profile_pictures", userId, null,
            Map.of("content_type", contentType, "size_bytes", content.length));
        return Map.of("ok", true);
    }

    @DeleteMapping("/profile-picture")
    @Transactional
    public Map<String, Boolean> removeProfilePicture(HttpServletRequest request) {
        var account = support.actor(request);
        long userId = support.id(account.get("id"));
        db.update("DELETE FROM user_profile_pictures WHERE user_id=?", userId);
        support.log(account, "PROFILE_PICTURE_REMOVED", "user_profile_pictures", userId, null, null);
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
        throw support.bad("Unsupported image format. Use JPG, JPEG, PNG, or WebP.");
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
        var a = support.actor(r);
        var u = support.row("SELECT password_hash FROM users WHERE id=? FOR UPDATE", a.get("id"));
        String current = b.get("current");
        if (current == null || current.getBytes(StandardCharsets.UTF_8).length > 72
            || !enc.matches(current, String.valueOf(u.get("password_hash")))) {
            throw support.bad("Current password is incorrect.");
        }
        String p = b.get("password");
        if (p == null) throw support.bad("Password is required");
        String confirmation = b.get("confirmPassword");
        if (confirmation != null && !p.equals(confirmation)) throw support.bad("Passwords do not match.");
        support.validatePassword(p);
        if (enc.matches(p, String.valueOf(u.get("password_hash")))) {
            throw support.bad("New password must be different from your current password.");
        }
        db.update("UPDATE users SET password_hash=?,password_changed_at=CURRENT_TIMESTAMP WHERE id=?", enc.encode(p), a.get("id"));
        support.log(a, "PASSWORD_CHANGED", "users", support.id(a.get("id")), null, null);
        return Map.of("ok", true);
    }
}
