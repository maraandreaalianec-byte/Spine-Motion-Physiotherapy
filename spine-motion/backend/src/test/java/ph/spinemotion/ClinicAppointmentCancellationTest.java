package ph.spinemotion;

import org.junit.jupiter.api.Test;
import org.springframework.http.HttpStatus;
import org.springframework.jdbc.core.JdbcTemplate;
import org.jspecify.annotations.NonNull;
import org.jspecify.annotations.Nullable;
import org.springframework.mock.web.MockHttpServletRequest;
import org.springframework.mock.web.MockHttpSession;
import org.springframework.security.crypto.bcrypt.BCryptPasswordEncoder;
import org.springframework.security.web.context.HttpSessionSecurityContextRepository;
import org.springframework.web.server.ResponseStatusException;
import tools.jackson.databind.json.JsonMapper;

import java.util.ArrayList;
import java.util.LinkedHashMap;
import java.util.List;
import java.util.Map;

import static org.junit.jupiter.api.Assertions.*;

class ClinicAppointmentCancellationTest {
    private static final String ACTOR_QUERY =
        "SELECT id,username,name,role,patient_id,active,clinical_notes_access,session_version,birth_date,sex,mobile,email,address FROM users WHERE id=? AND NOT must_change_password";
    private static final String APPOINTMENT_QUERY =
        "SELECT * FROM \"appointments\" WHERE id=? FOR UPDATE";
    private static final String CANCELLATION_UPDATE = """
        UPDATE appointments SET status='Cancelled',reason=?
        WHERE id=? AND patient_id=? AND status='Pending'
        """;

    @Test
    void patientCanCancelTheirPendingRequestAndTheRecordIsAudited() throws Exception {
        var database = new CancellationJdbcTemplate("PATIENT", 3L);

        assertEquals(Map.of("ok", true, "status", "Cancelled"),
            api(database).appointments.cancelPatientAppointment(12L, request()));

        assertEquals(2, database.updates.size());
        var update = database.updates.get(0);
        assertEquals(CANCELLATION_UPDATE, update.sql);
        assertArrayEquals(new Object[]{"Initial visit\nCancelled by patient", 12L, 3L}, update.arguments);
        var audit = database.updates.get(1);
        assertTrue(audit.sql.startsWith("INSERT INTO audit_log"));
        assertEquals("CANCEL", audit.arguments[1]);
        assertEquals("appointments", audit.arguments[2]);
        assertEquals(12L, audit.arguments[3]);
        assertTrue(String.valueOf(audit.arguments[5]).contains("\"status\":\"Cancelled\""));
        assertFalse(database.updates.stream().anyMatch(call -> call.sql.startsWith("DELETE")));
    }

    @Test
    void cancellationRejectsOtherPatientsAndNonPatientAccounts() throws Exception {
        var otherPatient = new CancellationJdbcTemplate("PATIENT", 4L);
        var wrongOwner = assertThrows(ResponseStatusException.class,
            () -> api(otherPatient).appointments.cancelPatientAppointment(12L, request()));
        assertEquals(HttpStatus.FORBIDDEN, wrongOwner.getStatusCode());
        assertTrue(otherPatient.updates.isEmpty());

        var staff = new CancellationJdbcTemplate("STAFF", 3L);
        var wrongRole = assertThrows(ResponseStatusException.class,
            () -> api(staff).appointments.cancelPatientAppointment(12L, request()));
        assertEquals(HttpStatus.FORBIDDEN, wrongRole.getStatusCode());
        assertTrue(staff.updates.isEmpty());
    }

    @Test
    void cancellationRejectsScheduledOrAlreadyCancelledRequests() throws Exception {
        for (String status : List.of("Scheduled", "Cancelled")) {
            var database = new CancellationJdbcTemplate("PATIENT", 3L);
            database.appointment.put("status", status);
            var rejected = assertThrows(ResponseStatusException.class,
                () -> api(database).appointments.cancelPatientAppointment(12L, request()));
            assertEquals(HttpStatus.CONFLICT, rejected.getStatusCode());
            assertTrue(database.updates.isEmpty());
        }
    }

    @Test
    void failedConditionalUpdateDoesNotWriteCancellationAudit() throws Exception {
        var database = new CancellationJdbcTemplate("PATIENT", 3L);
        database.cancellationUpdateCount = 0;

        var rejected = assertThrows(ResponseStatusException.class,
            () -> api(database).appointments.cancelPatientAppointment(12L, request()));

        assertEquals(HttpStatus.CONFLICT, rejected.getStatusCode());
        assertEquals(1, database.updates.size());
        assertEquals(CANCELLATION_UPDATE, database.updates.get(0).sql);
    }

    @Test
    void clinicCannotApproveOrReopenACancelledAppointment() throws Exception {
        var database = new CancellationJdbcTemplate("OWNER", 3L);
        database.appointment.put("status", "Cancelled");

        var rejected = assertThrows(ResponseStatusException.class,
            () -> api(database).records.edit("appointments", 12L, Map.of("status", "Scheduled"), request()));

        assertEquals(HttpStatus.CONFLICT, rejected.getStatusCode());
        assertTrue(database.updates.isEmpty());
    }

    private static ClinicApiFixture api(CancellationJdbcTemplate database) throws Exception {
        return new ClinicApiFixture(database, new BCryptPasswordEncoder(),
            JsonMapper.builder().findAndAddModules().build(),
            new HttpSessionSecurityContextRepository());
    }

    private static MockHttpServletRequest request() {
        var request = new MockHttpServletRequest();
        var session = new MockHttpSession();
        session.setAttribute("uid", 7L);
        request.setSession(session);
        return request;
    }

    private static class CancellationJdbcTemplate extends JdbcTemplate {
        private final Map<String, @Nullable Object> user = new LinkedHashMap<>();
        private final Map<String, @Nullable Object> appointment = new LinkedHashMap<>();
        private final List<UpdateCall> updates = new ArrayList<>();
        private int cancellationUpdateCount = 1;

        private CancellationJdbcTemplate(String role, Long patientId) {
            user.put("id", 7L);
            user.put("username", "test_account");
            user.put("name", "Fictional Account");
            user.put("role", role);
            user.put("patient_id", patientId);
            user.put("active", true);
            appointment.put("id", 12L);
            appointment.put("patient_id", 3L);
            appointment.put("status", "Pending");
            appointment.put("reason", "Initial visit");
        }

        @Override
        @NonNull
        public List<Map<String, @Nullable Object>> queryForList(
                @NonNull String sql, @Nullable Object @Nullable ... args) {
            if (ACTOR_QUERY.equals(sql)) return List.of(user);
            if (APPOINTMENT_QUERY.equals(sql)) return List.of(appointment);
            if ("SELECT module, access_level FROM staff_permissions".equals(sql)) return List.of();
            throw new AssertionError("Unexpected test query: " + sql);
        }

        @Override
        @NonNull
        public List<Map<String, @Nullable Object>> queryForList(@NonNull String sql) {
            return queryForList(sql, new Object[0]);
        }

        @Override
        public int update(@NonNull String sql, @Nullable Object @Nullable ... args) {
            updates.add(new UpdateCall(sql, args == null ? new Object[0] : args));
            return CANCELLATION_UPDATE.equals(sql) ? cancellationUpdateCount : 1;
        }

        private record UpdateCall(String sql, @Nullable Object[] arguments) {}
    }
}
