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
        "SELECT id,username,name,role,patient_id,active,clinical_notes_access FROM users WHERE id=? AND NOT must_change_password";
    private static final String PATIENT_LOOKUP = "SELECT * FROM \"patients\" WHERE id=?";

    @Test
    void loginRestoresThePostgresUserFromTheSessionAndLogoutInvalidatesIt() throws Exception {
        var encoder = new BCryptPasswordEncoder();
        var database = new AuthJdbcTemplate();
        database.userByUsername = user("PATIENT", encoder.encode("a fictional password"), 12L);
        database.userById = publicUser("PATIENT", 12L);
        var api = api(database, encoder);
        var request = new MockHttpServletRequest();
        var response = new MockHttpServletResponse();

        var result = api.login(Map.of(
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
        assertEquals(7L, api.me(refreshedRequest).get("id"));
        assertEquals("PATIENT", api.me(refreshedRequest).get("role"));

        api.logout(refreshedRequest);
        assertThrows(IllegalStateException.class, () -> session.getAttribute("uid"));
        assertThrows(ResponseStatusException.class,
            () -> api.me(new MockHttpServletRequest()));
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
        var response = api.login(Map.of("username", "TEST_PATIENT", "password", "123456", "portal", "patient"),
            request, new MockHttpServletResponse());

        assertEquals(HttpStatus.OK, response.getStatusCode());
        assertEquals(Map.of("activationRequired", true, "name", "Fictional Patient"), response.getBody());
        var session = Objects.requireNonNull(request.getSession(false));
        assertNull(session.getAttribute("uid"));
        assertNull(session.getAttribute(HttpSessionSecurityContextRepository.SPRING_SECURITY_CONTEXT_KEY));
        assertTrue(database.updates.stream().noneMatch(sql -> sql.startsWith("UPDATE users SET failed_attempts=0")));
        var denied = assertThrows(ResponseStatusException.class, () -> api.me(request));
        assertEquals(HttpStatus.UNAUTHORIZED, denied.getStatusCode());
        api.cancelActivation(request);
        assertThrows(IllegalStateException.class, () -> session.getAttribute("uid"));
    }

    @Test
    void duplicateUsernameIsRejectedBeforeAnyWriteOrSessionCreation() throws Exception {
        var database = new AuthJdbcTemplate();
        database.usernameCount = 1;
        var api = api(database, new BCryptPasswordEncoder());
        var request = new MockHttpServletRequest();
        var result = api.register(Map.of(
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

        var rows = api.records("patients", request);

        assertEquals(12L, rows.get(0).get("id"));
        assertEquals(PATIENT_LOOKUP, database.lastQuery);
        assertEquals(12L, database.lastArguments[0]);
    }

    private static ClinicApi api(AuthJdbcTemplate database, BCryptPasswordEncoder encoder)
            throws Exception {
        return new ClinicApi(database, encoder, new JsonMapper(), null,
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
        private final List<String> queries = new ArrayList<>();
        private final List<String> updates = new ArrayList<>();
        private int usernameCount;
        private String lastQuery;
        private @Nullable Object[] lastArguments;

        @Override
        @NonNull
        public List<Map<String, @Nullable Object>> queryForList(@NonNull String sql, @Nullable Object @Nullable ... args) {
            return Objects.requireNonNull(rowsFor(sql, args));
        }

        private List<Map<String, @Nullable Object>> rowsFor(String sql, @Nullable Object @Nullable ... args) {
            queries.add(sql);
            if (USER_LOOKUP.equals(sql)) return userByUsername == null ? List.of() : List.of(userByUsername);
            if (ACTOR_LOOKUP.equals(sql)) return userById == null ? List.of() : List.of(userById);
            if (PATIENT_LOOKUP.equals(sql)) {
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
            return 1;
        }
    }
}
