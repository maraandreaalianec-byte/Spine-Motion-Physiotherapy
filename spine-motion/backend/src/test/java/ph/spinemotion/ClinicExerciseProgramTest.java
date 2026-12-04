package ph.spinemotion;

import org.junit.jupiter.api.Test;
import org.springframework.http.HttpStatus;
import org.springframework.jdbc.core.JdbcTemplate;
import org.springframework.jdbc.core.PreparedStatementCreator;
import org.springframework.jdbc.support.GeneratedKeyHolder;
import org.springframework.jdbc.support.KeyHolder;
import org.springframework.mock.web.MockHttpServletRequest;
import org.springframework.mock.web.MockHttpSession;
import org.springframework.security.crypto.bcrypt.BCryptPasswordEncoder;
import org.springframework.security.web.context.HttpSessionSecurityContextRepository;
import org.springframework.web.server.ResponseStatusException;
import tools.jackson.databind.json.JsonMapper;
import org.jspecify.annotations.NonNull;
import org.jspecify.annotations.Nullable;

import java.util.*;

import static org.junit.jupiter.api.Assertions.*;

class ClinicExerciseProgramTest {

    @Test
    void authorizedStaffCreatesExerciseProgramWithPredefinedExerciseAndValidVideoUrl() throws Exception {
        var database = new ExerciseTestJdbcTemplate("STAFF", true);
        var api = api(database);

        var payload = validProgramPayload(1L, null, "https://www.youtube.com/watch?v=dQw4w9WgXcQ");
        var result = api.records.create("programs", payload, request(database));

        assertEquals(201L, result.get("id"));
        assertTrue(database.preparedSql.contains("\"exercise_id\""));
        assertTrue(database.preparedSql.contains("\"video_url\""));
        assertEquals("https://www.youtube.com/watch?v=dQw4w9WgXcQ", database.lastValues.get("video_url"));
        assertEquals(1L, database.lastValues.get("exercise_id"));
        assertNull(database.lastValues.get("custom_exercise_name"));
    }

    @Test
    void authorizedStaffCreatesLinkedLibraryEntryFromReusableValues() throws Exception {
        var database = new ExerciseTestJdbcTemplate("STAFF", true);
        var api = api(database);

        var payload = validProgramPayload(null, "  Resistance   Band Pulls ", "https://vimeo.com/123456789");
        payload.put("custom_exercise_category", "Fixture");
        payload.put("custom_exercise_instructions", "Reusable instruction");
        payload.put("repetitions", "10 per leg");
        var result = api.records.create("programs", payload, request(database));

        assertEquals(201L, result.get("id"));
        assertTrue(database.preparedSql.contains("\"custom_exercise_name\""));
        assertNull(database.lastValues.get("custom_exercise_name"));
        assertEquals(100L, database.lastValues.get("exercise_id"));
        assertEquals("10 per leg", database.lastValues.get("repetitions_text"));
        assertNull(database.lastValues.get("repetitions"));
        assertEquals("Resistance Band Pulls", database.exerciseValues.get("name"));
        assertEquals("Reusable instruction", database.exerciseValues.get("instructions"));
        assertEquals("Perform gently", database.lastValues.get("instructions"));
        assertEquals("10 per leg", database.exerciseValues.get("suggested_repetitions"));
        assertFalse(database.exerciseValues.containsKey("patient_id"));
    }

    @Test
    void rejectsEmptyOrBlankCustomExerciseNameWhenNoPredefinedExerciseSelected() throws Exception {
        var database = new ExerciseTestJdbcTemplate("STAFF", true);
        var api = api(database);

        var payload = validProgramPayload(null, "   ", null);
        var ex = assertThrows(ResponseStatusException.class, () -> api.records.create("programs", payload, request(database)));
        assertEquals(HttpStatus.BAD_REQUEST, ex.getStatusCode());
    }

    @Test
    void rejectsCustomExerciseNameThatIsLiterallyOthers() throws Exception {
        var database = new ExerciseTestJdbcTemplate("STAFF", true);
        var api = api(database);

        var payload = validProgramPayload(null, "Others:", null);
        var ex = assertThrows(ResponseStatusException.class, () -> api.records.create("programs", payload, request(database)));
        assertEquals(HttpStatus.BAD_REQUEST, ex.getStatusCode());
        assertEquals("Enter a valid exercise name", ex.getReason());
    }

    @Test
    void rejectsInvalidAndUnsafeVideoUrls() throws Exception {
        var database = new ExerciseTestJdbcTemplate("STAFF", true);
        var api = api(database);

        List<String> invalidUrls = List.of(
            "http://youtube.com/watch?v=123",
            "javascript:alert(1)",
            "<iframe src=\"https://evil.com\"></iframe>",
            "file:///etc/passwd",
            "data:text/html,test",
            "not-a-valid-url",
            "https://user:secret@youtube.com/watch?v=123",
            "https://@youtube.com/watch?v=123"
        );

        for (String url : invalidUrls) {
            var payload = validProgramPayload(1L, null, url);
            var ex = assertThrows(ResponseStatusException.class, () -> api.records.create("programs", payload, request(database)));
            assertEquals(HttpStatus.BAD_REQUEST, ex.getStatusCode());
            assertEquals("Please enter a valid HTTPS exercise video URL.", ex.getReason());
        }
    }

    @Test
    void allowsEmptyVideoUrl() throws Exception {
        var database = new ExerciseTestJdbcTemplate("STAFF", true);
        var api = api(database);

        var payload = validProgramPayload(1L, null, "");
        var result = api.records.create("programs", payload, request(database));
        assertEquals(201L, result.get("id"));
    }

    @Test
    void staffWithoutClinicalAccessCannotAssignExercisePrograms() throws Exception {
        var database = new ExerciseTestJdbcTemplate("STAFF", false);
        var api = api(database);

        var payload = validProgramPayload(1L, null, null);
        var ex = assertThrows(ResponseStatusException.class, () -> api.records.create("programs", payload, request(database)));
        assertEquals(HttpStatus.FORBIDDEN, ex.getStatusCode());
    }

    @Test
    void patientCannotAssignOrModifyExercisePrograms() throws Exception {
        var database = new ExerciseTestJdbcTemplate("PATIENT", false);
        var api = api(database);

        var payload = validProgramPayload(1L, null, null);
        var ex = assertThrows(ResponseStatusException.class, () -> api.records.create("programs", payload, request(database)));
        assertEquals(HttpStatus.FORBIDDEN, ex.getStatusCode());
    }

    @Test
    void canReuseKnownExerciseWithViewGrantButCannotCreateOne() throws Exception {
        var database = new ExerciseTestJdbcTemplate("STAFF", true);
        database.libraryAccess = "view";
        var api = api(database);
        var payload = validProgramPayload(null, "  Existing   Exercise  ", null);
        var result = api.records.create("programs", payload, request(database));

        assertTrue(Boolean.TRUE.equals(result.get("exercise_reused")));
        assertEquals(73L, database.lastValues.get("exercise_id"));
        assertTrue(database.exerciseValues.isEmpty());
        payload.put("custom_exercise_name", "Unsaved exercise");
        var error = assertThrows(ResponseStatusException.class, () -> api.records.create("programs", payload, request(database)));
        assertEquals(HttpStatus.FORBIDDEN, error.getStatusCode());
    }

    private static Map<String, Object> validProgramPayload(@Nullable Long exerciseId, @Nullable String customExercise, @Nullable String videoUrl) {
        var map = new LinkedHashMap<String, Object>();
        map.put("patient_id", 3L);
        map.put("name", "Lower Back Rehabilitation Program");
        if (exerciseId != null) map.put("exercise_id", exerciseId);
        if (customExercise != null) map.put("custom_exercise_name", customExercise);
        map.put("sets", 2);
        map.put("repetitions", 10);
        map.put("duration", "10 minutes");
        map.put("frequency", "Daily");
        map.put("instructions", "Perform gently");
        if (videoUrl != null) map.put("video_url", videoUrl);
        map.put("assigned_date", "2026-11-28");
        map.put("status", "Active");
        return map;
    }

    private static ClinicApiFixture api(ExerciseTestJdbcTemplate database) throws Exception {
        return new ClinicApiFixture(database, new BCryptPasswordEncoder(), JsonMapper.builder().findAndAddModules().build(),
            new HttpSessionSecurityContextRepository());
    }

    private static MockHttpServletRequest request(ExerciseTestJdbcTemplate database) {
        var request = new MockHttpServletRequest();
        var session = new MockHttpSession();
        session.setAttribute("uid", database.user.get("id"));
        request.setSession(session);
        return request;
    }

    private static class ExerciseTestJdbcTemplate extends JdbcTemplate {
        private final Map<String, Object> user;
        String preparedSql = "";
        Map<String, Object> lastValues = new HashMap<>();
        Map<String, Object> exerciseValues = new HashMap<>();
        String libraryAccess = "edit";

        ExerciseTestJdbcTemplate(String role, boolean clinicalAccess) {
            user = new LinkedHashMap<>();
            user.put("id", 10L);
            user.put("username", "test_" + role.toLowerCase());
            user.put("name", "Test " + role);
            user.put("role", role);
            user.put("active", true);
            user.put("clinical_notes_access", clinicalAccess);
            user.put("patient_id", "PATIENT".equals(role) ? 3L : null);
        }

        @Override
        public <T> T queryForObject(@NonNull String sql, @NonNull Class<T> requiredType, Object @Nullable ... args) {
            if (sql.contains("SELECT id,username,name,role,patient_id,active,clinical_notes_access,session_version,birth_date,sex,mobile,email,address FROM users WHERE id=?")) {
                return null;
            }
            if (sql.contains("SELECT spine_motion.exercise_option_key(?)")) {
                return requiredType.cast(Objects.requireNonNull(args)[0].toString().toLowerCase(Locale.ROOT));
            }
            if (sql.contains("SELECT COUNT(*) FROM exercises WHERE id=?")) {
                return requiredType.cast(1);
            }
            if (sql.contains("SELECT COUNT(*) FROM patients WHERE id=?")) {
                return requiredType.cast(1);
            }
            return requiredType.cast(0);
        }

        @Override
        public <T> @NonNull List<T> queryForList(@NonNull String sql, @NonNull Class<T> type, Object @Nullable ... args) {
            if (sql.contains("FROM exercise_program_names") && "lower back rehabilitation program".equals(Objects.requireNonNull(args)[0])) {
                return List.of(type.cast("Lower Back Rehabilitation Program"));
            }
            if (sql.contains("FROM exercises WHERE name_key") && "existing exercise".equals(Objects.requireNonNull(args)[0])) {
                return List.of(type.cast(73L));
            }
            return List.of();
        }

        @Override
        public @NonNull List<Map<String, Object>> queryForList(@NonNull String sql) {
            return queryForList(sql, new Object[0]);
        }

        @Override
        public @NonNull List<Map<String, Object>> queryForList(@NonNull String sql, Object @Nullable ... args) {
            if (sql.contains("FROM users WHERE id=?")) {
                return List.of(user);
            }
            if (sql.contains("SELECT module, access_level FROM staff_permissions")) {
                return List.of(
                    Map.of("module", "programs", "access_level", "edit"),
                    Map.of("module", "patients", "access_level", "edit"),
                    Map.of("module", "exercises", "access_level", libraryAccess)
                );
            }
            if (sql.contains("FROM patients WHERE id=?")) {
                return List.of(Map.of("id", 3L, "name", "Patient Three"));
            }
            if (sql.contains("SELECT * FROM \"programs\" WHERE id=?")) {
                return List.of(Map.of(
                    "id", 201L, "patient_id", 3L, "name", "Lower Back Rehabilitation Program",
                    "exercise_id", 1L, "sets", 2, "repetitions", 10, "assigned_date", "2026-11-28", "status", "Active"
                ));
            }
            return List.of();
        }

        @Override
        public int update(@NonNull PreparedStatementCreator psc, @NonNull KeyHolder generatedKeyHolder) {
            try {
                var statement = (java.sql.PreparedStatement) java.lang.reflect.Proxy.newProxyInstance(
                    java.sql.PreparedStatement.class.getClassLoader(), new Class<?>[]{java.sql.PreparedStatement.class},
                    (proxy, method, args) -> {
                        if ("setObject".equals(method.getName()) && args != null) {
                            int idx = (Integer) args[0];
                            String cols = preparedSql.substring(preparedSql.indexOf('(') + 1, preparedSql.indexOf(')'));
                            String col = cols.split(",")[idx - 1].replace("\"", "").trim();
                            (preparedSql.contains("\"programs\"") ? lastValues : exerciseValues).put(col, args[1]);
                        }
                        return defaultValue(method.getReturnType());
                    });
                var connection = (java.sql.Connection) java.lang.reflect.Proxy.newProxyInstance(
                    java.sql.Connection.class.getClassLoader(), new Class<?>[]{java.sql.Connection.class},
                    (proxy, method, args) -> {
                        if ("prepareStatement".equals(method.getName()) && args != null) {
                            preparedSql = (String) args[0];
                            return statement;
                        }
                        return defaultValue(method.getReturnType());
                    });
                psc.createPreparedStatement(connection);
            } catch (Exception e) {
                throw new IllegalStateException(e);
            }
            ((GeneratedKeyHolder) generatedKeyHolder).getKeyList().add(Map.of("id", preparedSql.contains("\"exercises\"") ? 100L : 201L));
            return 1;
        }

        private static Object defaultValue(Class<?> type) {
            if (!type.isPrimitive()) return null;
            if (type == boolean.class) return false;
            if (type == byte.class) return (byte) 0;
            if (type == short.class) return (short) 0;
            if (type == int.class) return 0;
            if (type == long.class) return 0L;
            if (type == float.class) return 0f;
            if (type == double.class) return 0d;
            if (type == char.class) return '\0';
            return null;
        }

        @Override
        public int update(@NonNull String sql, Object @Nullable ... args) {
            if (!sql.contains("audit_log")) {
                preparedSql = sql;
            }
            return 1;
        }
    }
}
