package ph.spinemotion;

import tools.jackson.databind.json.JsonMapper;
import org.junit.jupiter.api.Test;
import org.springframework.http.HttpStatus;
import org.springframework.jdbc.core.JdbcTemplate;
import org.jspecify.annotations.NonNull;
import org.jspecify.annotations.Nullable;
import org.springframework.mock.web.MockHttpServletRequest;
import org.springframework.mock.web.MockHttpServletResponse;
import org.springframework.mock.web.MockHttpSession;
import org.springframework.mock.web.MockMultipartFile;
import org.springframework.security.crypto.bcrypt.BCryptPasswordEncoder;
import org.springframework.security.web.context.HttpSessionSecurityContextRepository;
import org.springframework.web.server.ResponseStatusException;

import java.util.ArrayList;
import java.util.LinkedHashMap;
import java.util.List;
import java.util.Map;
import java.util.Objects;

import static org.junit.jupiter.api.Assertions.*;

/** Authentication and patient-scope checks with a local JDBC test double only. */
class ClinicAuthTest {
    private static final String USER_LOOKUP = "SELECT * FROM users WHERE lower(username)=lower(?)";
    private static final String ACTOR_LOOKUP =
        "SELECT id,username,name,role,patient_id,active,clinical_notes_access,session_version,birth_date,sex,mobile,email,address FROM users WHERE id=? AND NOT must_change_password";
    private static final String PATIENT_LOOKUP = "SELECT p.*, patient_user.id AS profile_user_id";
    private static final String PASSWORD_LOOKUP = "SELECT password_hash FROM users WHERE id=? FOR UPDATE";
    private static final String PROFILE_PICTURE_LOOKUP =
        "SELECT content_type,content FROM user_profile_pictures WHERE user_id=?";
    private static final String PROFILE_PICTURE_UPDATED =
        "SELECT updated_at FROM user_profile_pictures WHERE user_id=?";

    @Test
    void loginRestoresThePostgresUserFromTheSessionAndLogoutInvalidatesIt() throws Exception {
        var encoder = new BCryptPasswordEncoder();
        var database = new AuthJdbcTemplate();
        database.userByUsername = user("PATIENT", encoder.encode("a fictional password"), 12L);
        database.userById = publicUser("PATIENT", 12L);
        var api = api(database, encoder);
        var request = new MockHttpServletRequest();
        var response = new MockHttpServletResponse();

        var result = api.auth.login(Map.of(
            "username", "test_patient",
            "password", "a fictional password",
            "portal", "patient"
        ), request, response);

        assertEquals(HttpStatus.OK, result.getStatusCode());
        assertTrue(database.queries.contains(USER_LOOKUP));
        assertTrue(encoder.matches("a fictional password",
            (String) database.userByUsername.get("password_hash")));
        assertFalse(((Map<?, ?>) Objects.requireNonNull(result.getBody())).containsKey("password_hash"));

        MockHttpSession session = (MockHttpSession) request.getSession(false);
        assertNotNull(session);
        var refreshedRequest = new MockHttpServletRequest();
        refreshedRequest.setSession(session);
        assertEquals(7L, api.auth.me(refreshedRequest).get("id"));
        assertEquals("PATIENT", api.auth.me(refreshedRequest).get("role"));

        api.auth.logout(refreshedRequest);
        assertThrows(IllegalStateException.class, () -> session.getAttribute("uid"));
        assertThrows(ResponseStatusException.class,
            () -> api.auth.me(new MockHttpServletRequest()));
    }

    @Test
    void temporaryPatientLoginCreatesOnlyAnActivationSession() throws Exception {
        var encoder = new BCryptPasswordEncoder();
        var database = new AuthJdbcTemplate();
        var pending = user("PATIENT", encoder.encode("123456"), 12L);
        pending.put("must_change_password", true);
        database.userByUsername = pending;
        var api = api(database, encoder);
        var request = new MockHttpServletRequest();
        var response = api.auth.login(Map.of("username", "TEST_PATIENT", "password", "123456", "portal", "patient"),
            request, new MockHttpServletResponse());

        assertEquals(HttpStatus.OK, response.getStatusCode());
        assertEquals(Map.of("activationRequired", true, "name", "Fictional Patient"), response.getBody());
        var session = Objects.requireNonNull(request.getSession(false));
        assertNull(session.getAttribute("uid"));
        assertNull(session.getAttribute(HttpSessionSecurityContextRepository.SPRING_SECURITY_CONTEXT_KEY));
        assertTrue(database.updates.stream().noneMatch(sql -> sql.startsWith("UPDATE users SET failed_attempts=0")));
        var denied = assertThrows(ResponseStatusException.class, () -> api.auth.me(request));
        assertEquals(HttpStatus.UNAUTHORIZED, denied.getStatusCode());
        api.auth.cancelActivation(request);
        assertThrows(IllegalStateException.class, () -> session.getAttribute("uid"));
    }

    @Test
    void duplicateUsernameIsRejectedBeforeAnyWriteOrSessionCreation() throws Exception {
        var database = new AuthJdbcTemplate();
        database.usernameCount = 1;
        var api = api(database, new BCryptPasswordEncoder());
        var request = new MockHttpServletRequest();
        var result = api.auth.register(Map.of(
            "portal", "patient",
            "username", "existing_user",
            "password", "a fictional password",
            "confirmPassword", "a fictional password"
        ), request, new MockHttpServletResponse());

        assertEquals(HttpStatus.CONFLICT, result.getStatusCode());
        assertTrue(database.updates.isEmpty());
        assertNull(request.getSession(false));
    }

    @Test
    void patientReadsAreScopedToTheAuthenticatedPatientId() throws Exception {
        var database = new AuthJdbcTemplate();
        database.userById = publicUser("PATIENT", 12L);
        database.patientRows = List.of(Map.of("id", 12L, "name", "Fictional test row"));
        var api = api(database, new BCryptPasswordEncoder());
        var request = new MockHttpServletRequest();
        var session = new MockHttpSession();
        session.setAttribute("uid", 7L);
        request.setSession(session);

        var rows = api.records.records("patients", request);

        assertEquals(12L, rows.get(0).get("id"));
        assertTrue(database.lastQuery.endsWith(" WHERE p.id=?"));
        assertTrue(database.lastQuery.contains("patient_user.patient_id=p.id"));
        assertEquals(12L, database.lastArguments[0]);
    }

    @Test
    void passwordChangeRequiresTheCurrentPasswordMatchingConfirmationAndANewPassword() throws Exception {
        var encoder = new BCryptPasswordEncoder();
        var database = staffDatabase(encoder, "current fictional password");
        var api = api(database, encoder);
        var request = staffRequest();

        assertEquals("Current password is incorrect.", assertThrows(ResponseStatusException.class,
            () -> api.auth.password(Map.of("current", "incorrect fictional password",
                "password", "new fictional password", "confirmPassword", "new fictional password"), request))
            .getReason());
        assertEquals("Passwords do not match.", assertThrows(ResponseStatusException.class,
            () -> api.auth.password(Map.of("current", "current fictional password",
                "password", "new fictional password", "confirmPassword", "different fictional password"), request))
            .getReason());
        assertEquals("New password must be different from your current password.", assertThrows(ResponseStatusException.class,
            () -> api.auth.password(Map.of("current", "current fictional password",
                "password", "current fictional password", "confirmPassword", "current fictional password"), request))
            .getReason());
        assertTrue(database.updates.stream().noneMatch(sql -> sql.startsWith("UPDATE users SET password_hash")));

        api.auth.password(Map.of("current", "current fictional password",
            "password", "new fictional password", "confirmPassword", "new fictional password"), request);
        assertTrue(encoder.matches("new fictional password",
            String.valueOf(database.userById.get("password_hash"))));
        var login = api.auth.login(Map.of("username", "test_staff", "password", "new fictional password",
            "portal", "clinic"), new MockHttpServletRequest(), new MockHttpServletResponse());
        assertEquals(HttpStatus.OK, login.getStatusCode());
    }

    @Test
    void profilePictureUsesOnlyTheAuthenticatedAccountAndCanBeReplacedAndRemoved() throws Exception {
        var encoder = new BCryptPasswordEncoder();
        var database = staffDatabase(encoder, "current fictional password");
        var api = api(database, encoder);
        byte[] image = {(byte) 0xff, (byte) 0xd8, (byte) 0xff, (byte) 0xd9};
        var upload = new MockMultipartFile("picture", "staff.jpg", "image/jpeg", image);

        assertEquals(Map.of("ok", true), api.auth.saveProfilePicture(upload, staffRequest()));
        assertEquals(7L, database.profilePictureUserId);
        var account = api.auth.me(staffRequest());
        assertEquals("Fictional Staff", account.get("name"));
        assertEquals("STAFF", account.get("role"));
        assertNotNull(account.get("profile_picture_updated_at"));
        assertEquals("image/jpeg", database.profilePictureRows.get(0).get("content_type"));
        var response = api.auth.profilePicture(staffRequest());
        assertArrayEquals(image, response.getBody());
        assertEquals("nosniff", response.getHeaders().getFirst("X-Content-Type-Options"));

        api.auth.removeProfilePicture(staffRequest());
        assertTrue(database.profilePictureRows.isEmpty());
        assertNull(api.auth.me(staffRequest()).get("profile_picture_updated_at"));
    }

    @Test
    void profilePictureRejectsUnsupportedAndOversizedUploads() throws Exception {
        var encoder = new BCryptPasswordEncoder();
        var database = staffDatabase(encoder, "current fictional password");
        var api = api(database, encoder);
        var unsupported = new MockMultipartFile("picture", "document.txt", "text/plain", "not an image".getBytes());
        assertEquals("Unsupported image format. Use JPG, JPEG, PNG, or WebP.",
            assertThrows(ResponseStatusException.class,
                () -> api.auth.saveProfilePicture(unsupported, staffRequest())).getReason());

        byte[] oversizedBytes = new byte[5 * 1024 * 1024 + 1];
        var oversized = new MockMultipartFile("picture", "large.jpg", "image/jpeg", oversizedBytes);
        assertEquals("Choose a JPG, JPEG, PNG, or WebP image up to 5 MB.",
            assertThrows(ResponseStatusException.class,
                () -> api.auth.saveProfilePicture(oversized, staffRequest())).getReason());
        assertTrue(database.updates.stream().noneMatch(sql -> sql.startsWith("INSERT INTO user_profile_pictures")));
    }

    private static AuthJdbcTemplate staffDatabase(BCryptPasswordEncoder encoder, String password) {
        var database = new AuthJdbcTemplate();
        database.userByUsername = user("STAFF", encoder.encode(password), null);
        database.userByUsername.put("username", "test_staff");
        database.userByUsername.put("name", "Fictional Staff");
        database.userById = publicUser("STAFF", null);
        database.userById.put("username", "test_staff");
        database.userById.put("name", "Fictional Staff");
        database.userById.put("password_hash", encoder.encode(password));
        return database;
    }

    private static MockHttpServletRequest staffRequest() {
        var request = new MockHttpServletRequest();
        var session = new MockHttpSession();
        session.setAttribute("uid", 7L);
        request.setSession(session);
        return request;
    }

    private static ClinicApiFixture api(AuthJdbcTemplate database, BCryptPasswordEncoder encoder)
            throws Exception {
        return new ClinicApiFixture(database, encoder, new JsonMapper(),
            new HttpSessionSecurityContextRepository());
    }

    private static Map<String, @Nullable Object> user(String role, String hash, Long patientId) {
        var row = publicUser(role, patientId);
        row.put("password_hash", hash);
        row.put("failed_attempts", 0);
        row.put("locked_until", null);
        return row;
    }

    private static Map<String, @Nullable Object> publicUser(String role, Long patientId) {
        var row = new LinkedHashMap<String, @Nullable Object>();
        row.put("id", 7L);
        row.put("username", "test_patient");
        row.put("name", "Fictional Patient");
        row.put("role", role);
        row.put("patient_id", patientId);
        row.put("active", true);
        return row;
    }

    private static class AuthJdbcTemplate extends JdbcTemplate {
        private Map<String, @Nullable Object> userByUsername;
        private Map<String, @Nullable Object> userById;
        private List<Map<String, @Nullable Object>> patientRows = List.of();
        private List<Map<String, @Nullable Object>> profilePictureRows = List.of();
        private final List<String> queries = new ArrayList<>();
        private final List<String> updates = new ArrayList<>();
        private int usernameCount;
        private String lastQuery;
        private @Nullable Object[] lastArguments;
        private long profilePictureUserId;

        @Override
        @NonNull
        public List<Map<String, @Nullable Object>> queryForList(@NonNull String sql, @Nullable Object @Nullable ... args) {
            return Objects.requireNonNull(rowsFor(sql, args));
        }

        private List<Map<String, @Nullable Object>> rowsFor(String sql, @Nullable Object @Nullable ... args) {
            queries.add(sql);
            if (USER_LOOKUP.equals(sql)) return userByUsername == null ? List.of() : List.of(userByUsername);
            if (ACTOR_LOOKUP.equals(sql)) return userById == null ? List.of() : List.of(userById);
            if (PASSWORD_LOOKUP.equals(sql)) {
                lastArguments = Objects.requireNonNull(args);
                return userById == null ? List.of() : List.of(Map.of("password_hash", userById.get("password_hash")));
            }
            if (PROFILE_PICTURE_LOOKUP.equals(sql)) return profilePictureRows;
            if (PROFILE_PICTURE_UPDATED.equals(sql)) {
                if (profilePictureRows.isEmpty()) return List.of();
                return List.of(Map.of("updated_at", profilePictureRows.get(0).get("updated_at")));
            }
            if ("SELECT module, access_level FROM staff_permissions".equals(sql)) return List.of();
            if (sql.startsWith(PATIENT_LOOKUP)) {
                lastQuery = sql;
                lastArguments = Objects.requireNonNull(args);
                return patientRows;
            }
            throw new AssertionError("Unexpected test query: " + sql);
        }

        @Override
        @NonNull
        public List<Map<String, @Nullable Object>> queryForList(@NonNull String sql) {
            return queryForList(sql, new Object[0]);
        }

        @Override
        @Nullable
        public <T> T queryForObject(@NonNull String sql, @NonNull Class<T> requiredType, @Nullable Object @Nullable ... args) {
            if ("SELECT COUNT(*) FROM users WHERE lower(username)=lower(?)".equals(sql)) {
                return requiredType.cast(usernameCount);
            }
            throw new AssertionError("Unexpected test query: " + sql);
        }

        @Override
        @Nullable
        public <T> T queryForObject(@NonNull String sql, @NonNull Class<T> requiredType) {
            throw new AssertionError("Unexpected test query: " + sql);
        }

        @Override
        public int update(@NonNull String sql, @Nullable Object @Nullable ... args) {
            updates.add(sql);
            if (sql.startsWith("UPDATE users SET password_hash")) {
                userById.put("password_hash", Objects.requireNonNull(args)[0]);
                if (userByUsername != null) userByUsername.put("password_hash", args[0]);
            } else if (sql.startsWith("INSERT INTO user_profile_pictures")) {
                Object[] values = Objects.requireNonNull(args);
                profilePictureUserId = ((Number) values[0]).longValue();
                var picture = new LinkedHashMap<String, @Nullable Object>();
                picture.put("user_id", values[0]);
                picture.put("content_type", values[1]);
                picture.put("content", values[2]);
                picture.put("updated_at", "test-version");
                profilePictureRows = List.of(picture);
            } else if (sql.startsWith("DELETE FROM user_profile_pictures")) {
                profilePictureRows = List.of();
            }
            return 1;
        }
    }
}
