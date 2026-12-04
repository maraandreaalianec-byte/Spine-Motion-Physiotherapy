package ph.spinemotion;

import jakarta.servlet.http.*;
import org.springframework.dao.DuplicateKeyException;
import org.springframework.dao.DataIntegrityViolationException;
import org.springframework.http.*;
import org.springframework.jdbc.core.*;
import org.jspecify.annotations.Nullable;
import org.springframework.security.crypto.password.PasswordEncoder;
import java.nio.charset.StandardCharsets;
import java.security.MessageDigest;
import java.security.NoSuchAlgorithmException;
import java.security.SecureRandom;
import org.springframework.transaction.annotation.Transactional;
import org.springframework.web.bind.annotation.*;
import org.springframework.web.server.ResponseStatusException;
import java.util.*;
import java.time.*;

@RestController
@RequestMapping("/api")
public class ClinicAccountsApi {
    private final JdbcTemplate db;
    private final PasswordEncoder enc;
    private final ClinicSupport support;
    private final ClinicPatientsApi patients;

    ClinicAccountsApi(JdbcTemplate db, PasswordEncoder enc, ClinicSupport support,
            ClinicPatientsApi patients) {
        this.db = db;
        this.enc = enc;
        this.support = support;
        this.patients = patients;
    }

    private static final String TEMPORARY_PATIENT_PASSWORD = "123456";

    private static final List<String> ACCOUNT_PROFILE_FIELDS =
        List.of("birth_date", "sex", "mobile", "email", "address");

    private static final SecureRandom ACTIVATION_RANDOM = new SecureRandom();

    boolean pendingPatientAccount(Map<String, Object> user) {
        return support.truth(user.get("active")) && hasLegacyPatientActivation(user);
    }

    private boolean hasLegacyPatientActivation(Map<String, Object> user) {
        return !support.truth(user.get("managed_password_reset")) && "PATIENT".equals(user.get("role"))
            && support.truth(user.get("must_change_password")) && user.get("patient_id") != null;
    }

    @GetMapping("/records/users/{accountId}")
    public Map<String, Object> accountDetails(@PathVariable long accountId, HttpServletRequest request) {
        support.access("users", support.actor(request), false);
        var account = new LinkedHashMap<>(support.row("""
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
        if ("STAFF".equals(account.get("role"))) account.put("permissions", support.staffPermissions());
        return account;
    }

    Map<String, Object> accountAdministrator(HttpServletRequest request) {
        support.access("users", support.actor(request), true);
        // Serialize account administration, then recheck the actor after waiting for the lock.
        db.queryForList("SELECT pg_advisory_xact_lock(40522, 1)");
        var administrator = support.actor(request);
        support.access("users", administrator, true);
        return administrator;
    }

    private Map<String, Object> accountValues(Map<String, Object> input, boolean create) {
        for (String key : List.of("active", "clinical_notes_access", "consent", "create_patient")) {
            if (input.containsKey(key) && !(input.get(key) instanceof Boolean)) throw support.bad("Invalid " + key.replace('_', ' '));
        }
        if (input.get("password") != null && !(input.get("password") instanceof String)) throw support.bad("Invalid temporary password");
        var values = support.clean("users", input, create);
        if (values.get("name") instanceof String name) values.put("name", normalizePatientName(name));
        if (values.get("birth_date") instanceof LocalDate birth && birth.getYear() < 1) {
            throw support.bad("Enter a valid date of birth.");
        }
        if (values.get("consent_date") instanceof LocalDate consent
            && (consent.getYear() < 1 || consent.isAfter(LocalDate.now(ClinicSupport.CLINIC_TIME_ZONE)))) {
            throw support.bad("Enter a valid consent date that is today or earlier.");
        }
        if (values.get("patient_id") instanceof Long patientId && patientId < 1) throw support.bad("Select an existing patient record.");
        return values;
    }

    Map<String, Object> createAccount(Map<String, Object> input, Map<String, Object> administrator) {
        var values = accountValues(input, true);
        String generatedPassword = null;
        if (!values.containsKey("password_hash")) {
            generatedPassword = newActivationCode();
            values.put("password_hash", enc.encode(generatedPassword));
        }
        values.put("must_change_password", true);
        values.put("managed_password_reset", true);
        values.putIfAbsent("active", true);
        prepareAccountProfile(values, Map.of(), support.truth(input.get("create_patient")), administrator);

        long accountId;
        try {
            accountId = support.insert("users", values);
        } catch (DuplicateKeyException error) {
            throw accountIdentityConflict(error);
        }
        support.log(administrator, "CREATE", "users", accountId, null, support.safe(values));
        return generatedPassword == null ? Map.of("id", accountId)
            : Map.of("id", accountId, "temporaryPassword", generatedPassword);
    }

    Map<String, Boolean> editAccount(long accountId, Map<String, Object> input, Map<String, Object> administrator) {
        var values = accountValues(input, false);
        var currentLink = support.row("SELECT patient_id FROM users WHERE id=?", accountId).get("patient_id");
        db.queryForList("SELECT id FROM patients WHERE id IN (?,?) ORDER BY id FOR UPDATE",
            currentLink, values.get("patient_id"));
        var previous = support.row("SELECT * FROM users WHERE id=? FOR UPDATE", accountId);
        Object nextRole = values.getOrDefault("role", previous.get("role"));
        boolean roleChanged = !Objects.equals(nextRole, previous.get("role"));
        boolean nextActive = support.truth(values.getOrDefault("active", previous.get("active")));
        boolean activeChanged = nextActive != support.truth(previous.get("active"));
        boolean passwordReset = values.containsKey("password_hash");
        if (support.id(administrator.get("id")) == accountId && (roleChanged || activeChanged || passwordReset)) {
            throw support.bad("Use Account Profile to change your own password. Your own role and status cannot be changed here.");
        }
        if ("OWNER".equals(previous.get("role")) && (roleChanged || activeChanged || passwordReset)) {
            requireRemainingOwner(accountId, roleChanged, !"OWNER".equals(nextRole) || !nextActive || passwordReset);
        }
        if (hasLegacyPatientActivation(previous) && (passwordReset || roleChanged || support.truth(input.get("create_patient"))
            || (values.containsKey("patient_id") && !Objects.equals(values.get("patient_id"), previous.get("patient_id"))))) {
            throw support.bad("Complete the Patient Records activation before changing this account’s credentials, role, or patient link.");
        }
        prepareAccountProfile(values, previous, support.truth(input.get("create_patient")), administrator);
        if (passwordReset) {
            if (enc.matches(input.get("password").toString(), Objects.toString(previous.get("password_hash"), ""))) {
                throw support.bad("Choose a different temporary password for this reset.");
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
            values.put("session_version", support.sessionVersion(previous.get("session_version")) + 1);
        }
        try {
            support.update("users", accountId, values);
        } catch (DuplicateKeyException error) {
            throw accountIdentityConflict(error);
        }
        var result = new LinkedHashMap<>(previous);
        result.putAll(values);
        support.log(administrator, passwordReset ? "RESET_PASSWORD" : "UPDATE", "users", accountId, support.safe(previous), support.safe(result));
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
                var patient = support.row("SELECT * FROM patients WHERE id=?", previous.get("patient_id"));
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
                throw support.bad("Choose either a new patient record or an existing patient record.");
            }
            profile.putIfAbsent("name", previous.get("name"));
            if (profile.get("birth_date") == null) throw support.bad("Date of birth is required for a new patient record.");
            if (profile.get("mobile") == null) throw support.bad("Mobile number is required for a new patient record.");
            requirePatientConsent(profile);
            lockPatientRegistration(profile);
            long newPatientId = support.insert("patients", profile);
            account.put("patient_id", newPatientId);
            support.log(administrator, "CREATE", "patients", newPatientId, null, support.safe(profile));
            return;
        }
        if (patientId == null) throw support.bad("Link an existing patient record or choose to create a new patient record.");

        var patient = support.row("SELECT * FROM patients WHERE id=? FOR UPDATE", patientId);
        boolean newLink = !Objects.equals(patientId, previous.get("patient_id"));
        if (newLink && patient.get("archived_at") != null) throw support.bad("Select an active patient record.");
        if (newLink && support.counted("SELECT COUNT(*) FROM users WHERE patient_id=?", patientId) > 0) {
            throw new ResponseStatusException(HttpStatus.CONFLICT, "That patient record already has a login account.");
        }
        profile.entrySet().removeIf(field -> Objects.equals(patient.get(field.getKey()), field.getValue())
            || (field.getValue() instanceof LocalDate date && patient.get(field.getKey()) instanceof java.sql.Date saved
                && saved.toLocalDate().equals(date)));
        if (!profile.isEmpty() && patient.get("archived_at") != null) {
            throw support.bad("An archived patient record cannot be changed here.");
        }
        var merged = new LinkedHashMap<>(patient);
        merged.putAll(profile);
        if (newLink || profile.keySet().stream().anyMatch(Set.of("consent", "consent_date", "birth_date")::contains)) {
            requirePatientConsent(merged);
        }
        if (merged.get("birth_date") == null || merged.get("mobile") == null) {
            throw support.bad("The patient record requires a date of birth and mobile number.");
        }
        if (profile.keySet().stream().anyMatch(Set.of("name", "birth_date", "mobile", "email")::contains)) {
            lockPatientRegistration(merged, support.id(patientId));
        }
        if (!profile.isEmpty()) {
            support.update("patients", support.id(patientId), profile);
            support.log(administrator, "UPDATE", "patients", support.id(patientId), support.safe(patient), support.safe(merged));
        }
        account.put("name", merged.get("name"));
        account.put("patient_id", patientId);
    }

    void requirePatientConsent(Map<String, Object> profile) {
        if (!support.truth(profile.get("consent"))) throw support.bad("Privacy consent is required for patient accounts.");
        LocalDate consentDate = support.localDate(profile.get("consent_date"));
        if (consentDate == null) throw support.bad("Enter the date privacy consent was given.");
        LocalDate birthDate = support.localDate(profile.get("birth_date"));
        if ((birthDate != null && consentDate.isBefore(birthDate)) || consentDate.isAfter(LocalDate.now(ClinicSupport.CLINIC_TIME_ZONE))) {
            throw support.bad("Consent date must be between the patient's birth date and today.");
        }
    }

    private void requireRemainingOwner(long accountId, boolean losingOwner, boolean losingAvailableOwner) {
        if (losingOwner && support.counted("SELECT COUNT(*) FROM users WHERE role='OWNER' AND id<>?", accountId) == 0) {
            throw new ResponseStatusException(HttpStatus.CONFLICT, "The last Owner account must be retained.");
        }
        if (losingAvailableOwner && support.counted("""
            SELECT COUNT(*) FROM users WHERE role='OWNER' AND active AND NOT must_change_password
                AND password_hash IS NOT NULL AND id<>?
            """, accountId) == 0) {
            throw new ResponseStatusException(HttpStatus.CONFLICT, "At least one active Owner with a completed password setup is required.");
        }
    }

    String normalizePatientName(String name) {
        String normalized = name.replaceAll("(?U)\\s+", " ").trim();
        if (normalized.isEmpty()) throw support.bad("Full name is required");
        return normalized;
    }

    void lockPatientRegistration(Map<String, Object> patient) {
        lockPatientRegistration(patient, null);
    }

    void lockPatientRegistration(Map<String, Object> patient, @Nullable Long existingId) {
        // Serialize registration for the same date of birth before checking matching identities.
        db.queryForList("SELECT pg_advisory_xact_lock(40521, CAST(? AS date) - DATE '1900-01-01')",
            patient.get("birth_date"));
        if (matchingPatient(patient, existingId).isPresent()) {
            throw new ResponseStatusException(HttpStatus.CONFLICT,
                "A matching patient record already exists. Contact the clinic if you need help accessing it.");
        }
    }

    Optional<Object> matchingPatient(Map<String, Object> patient, @Nullable Long existingId) {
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

    byte[] activationHash(String code) {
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

    Map<String, Object> provisionPatientAccount(long patientId, String name, Map<String, Object> actor) {
        return provisionPatientAccount(patientId, name, actor, false);
    }

    Map<String, Object> provisionPatientAccount(long patientId, String name, Map<String, Object> actor, boolean managed) {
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
                support.log(actor, "PROVISION_PATIENT_ACCOUNT", "users", support.id(inserted.get(0).get("id")), null,
                    Map.of("patient_id", patientId, "username", username));
                return managed ? Map.of("username", username, "temporaryPassword", temporaryPassword) : initialPatientCredentials(username, code);
            }
            if (support.counted("SELECT COUNT(*) FROM users WHERE patient_id=?", patientId) > 0) {
                throw new ResponseStatusException(HttpStatus.CONFLICT, "That patient record already has a login account.");
            }
            if (support.counted("SELECT COUNT(*) FROM users WHERE lower(username)=lower(?)", username) == 0) {
                throw new ResponseStatusException(HttpStatus.CONFLICT, "A database constraint prevented creating the patient login.");
            }
        }
    }

    private Map<String, Object> activePatientForAccount(long patientId, boolean lock) {
        if (lock) return support.row("SELECT name FROM patients WHERE id=? AND archived_at IS NULL FOR UPDATE", patientId);
        return support.row("SELECT name FROM patients WHERE id=? AND archived_at IS NULL", patientId);
    }

    @GetMapping("/records/patients/{patientId}/account")
    public Map<String, String> patientAccountStatus(@PathVariable long patientId, HttpServletRequest request) {
        support.access("patients", support.actor(request), true);
        activePatientForAccount(patientId, false);
            var accounts = db.queryForList("SELECT active,role,patient_id,must_change_password,managed_password_reset FROM users WHERE patient_id=?", patientId);
        if (accounts.isEmpty()) return Map.of("status", "unlinked");
        return Map.of("status", pendingPatientAccount(accounts.get(0)) ? "pending" : "linked");
    }

    @PostMapping("/records/patients/{patientId}/account")
    @Transactional
    public Map<String, Object> createPatientAccount(@PathVariable long patientId, HttpServletRequest request) {
        var actor = support.actor(request);
        support.access("patients", actor, true);
        var patient = activePatientForAccount(patientId, true);
        if (support.counted("SELECT COUNT(*) FROM users WHERE patient_id=?", patientId) > 0) {
            throw new ResponseStatusException(HttpStatus.CONFLICT, "This patient already has a linked account.");
        }
        return provisionPatientAccount(patientId, patient.get("name").toString(), actor);
    }

    @PostMapping("/records/patients/{patientId}/activation-code")
    @Transactional
    public Map<String, Object> replaceActivationCode(@PathVariable long patientId, HttpServletRequest request) {
        var actor = support.actor(request);
        support.access("patients", actor, true);
        activePatientForAccount(patientId, true);
        var user = support.row("""
            SELECT id,username,active,role,patient_id,must_change_password,managed_password_reset FROM users WHERE patient_id=? FOR UPDATE
            """, patientId);
        if (!pendingPatientAccount(user)) {
            throw new ResponseStatusException(HttpStatus.CONFLICT, "This account is inactive or no longer needs activation.");
        }
        String code = newActivationCode();
        db.update("""
            UPDATE users SET activation_code_hash=?,activation_expires_at=CURRENT_TIMESTAMP + INTERVAL '24 hours' WHERE id=?
            """, activationHash(code), user.get("id"));
        support.log(actor, "REISSUE_PATIENT_ACTIVATION", "users", support.id(user.get("id")), null, Map.of("patient_id", patientId));
        return initialPatientCredentials(user.get("username"), code);
    }

    @GetMapping("/records/users/{accountId}/removal-preview")
    public Map<String, Object> previewAccountRemoval(@PathVariable long accountId, HttpServletRequest request) {
        var administrator = support.actor(request);
        support.access("users", administrator, true);
        var account = support.row("SELECT id,username,name,role,patient_id FROM users WHERE id=?", accountId);
        checkAccountDeletion(accountId, account, administrator);
        if (account.get("patient_id") != null) {
            long patientId = support.id(account.get("patient_id"));
            var patient = support.row("SELECT * FROM patients WHERE id=?", patientId);
            account.put("patient_name", patient.get("name"));
            account.put("patient_removable", "PATIENT".equals(account.get("role")) && canRemoveAccountPatient(patientId, patient));
        }
        return account;
    }

    private void checkAccountDeletion(long accountId, Map<String, Object> account, Map<String, Object> administrator) {
        if (accountId == support.id(administrator.get("id"))) throw support.bad("You cannot delete the account you are signed in with.");
        if ("OWNER".equals(account.get("role"))) requireRemainingOwner(accountId, true, true);
    }

    private boolean canRemoveAccountPatient(long patientId, Map<String, Object> patientRecord) {
        return "delete".equals(patients.patientRemovalAction(patientId, patientRecord, List.of()))
            && Objects.toString(patientRecord.get("condition_name"), "").isBlank()
            && support.counted("SELECT COUNT(*) FROM reminders WHERE target_patient_id=?", patientId) == 0
            && support.counted("SELECT COUNT(*) FROM appointment_reminder_deliveries WHERE patient_id=?", patientId) == 0;
    }

    Map<String, Boolean> deleteAccount(long accountId, Map<String, Object> administrator, @Nullable String patientToDelete) {
        var linkedId = support.row("SELECT patient_id FROM users WHERE id=?", accountId).get("patient_id");
        Map<String, Object> linkedPatient = linkedId == null ? Map.of() : support.row("SELECT * FROM patients WHERE id=? FOR UPDATE", linkedId);
        var account = support.row("SELECT * FROM users WHERE id=? FOR UPDATE", accountId);
        checkAccountDeletion(accountId, account, administrator);
        if (patientToDelete != null && (!"PATIENT".equals(account.get("role"))
            || linkedId == null || !patientToDelete.equals(linkedId.toString())
            || !canRemoveAccountPatient(support.id(linkedId), linkedPatient))) {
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
            support.deleteRecord("users", accountId, "user account");
            if (support.counted("SELECT COUNT(*) FROM users WHERE id=?", accountId) != 0) {
                throw new ResponseStatusException(HttpStatus.CONFLICT, "The database did not remove the user account.");
            }
            if (patientToDelete != null) {
                support.deleteRecord("patients", support.id(linkedId), "patient record");
                support.log(administrator, "DELETE", "patients", support.id(linkedId), Map.of("account_id", accountId), null);
            }
            var audit = new LinkedHashMap<String, Object>();
            audit.put("username", account.get("username"));
            audit.put("name", account.get("name"));
            audit.put("role", account.get("role"));
            audit.put("patient_id", linkedId);
            support.log(administrator, "DELETE_ACCOUNT", "users", accountId, audit, null);
            return Map.of("ok", true);
        } catch (DataIntegrityViolationException error) {
            throw new ResponseStatusException(HttpStatus.CONFLICT,
                "This user account could not be deleted because protected related records exist.", error);
        }
    }

    private void checkAccountDeleteConstraints(boolean deletingPatient) {
        // Unknown automatic delete actions must be reviewed before an account or its patient can be removed.
        if (support.counted("""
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
}
