package ph.spinemotion;

import com.fasterxml.jackson.databind.ObjectMapper;
import org.junit.jupiter.api.Test;
import org.springframework.http.HttpStatus;
import org.springframework.jdbc.core.JdbcTemplate;
import org.springframework.jdbc.core.PreparedStatementCreator;
import org.springframework.jdbc.support.KeyHolder;
import org.springframework.mock.web.MockHttpServletRequest;
import org.springframework.mock.web.MockHttpSession;
import org.springframework.security.crypto.bcrypt.BCryptPasswordEncoder;
import org.springframework.security.web.context.HttpSessionSecurityContextRepository;
import org.springframework.web.server.ResponseStatusException;

import java.lang.reflect.Proxy;
import java.sql.Connection;
import java.sql.PreparedStatement;
import java.time.LocalDate;
import java.time.LocalTime;
import java.util.ArrayList;
import java.util.Arrays;
import java.util.LinkedHashMap;
import java.util.List;
import java.util.Map;

import static org.junit.jupiter.api.Assertions.*;

class ClinicAppointmentTest {
    private static final String ACTOR_QUERY =
        "SELECT id,username,name,role,patient_id,active FROM users WHERE id=?";
    private static final String SERVICE_QUERY = "SELECT id,name FROM services WHERE id=?";

    @Test
    void authorizedStaffCreatesAppointmentWithAnExistingSupportedServiceId() throws Exception {
        var database = new AppointmentJdbcTemplate("STAFF", "edit");
        var api = api(database);

        var result = api.create("appointments", appointment("42"), request(database));

        assertEquals(101L, result.get("id"));
        assertTrue(database.preparedSql.contains("\"service_id\""));
        assertEquals(42L, database.preparedValues.get(2));
    }

    @Test
    void appointmentCreationRejectsUnsupportedAndDuplicateServiceRecords() throws Exception {
        var unsupportedDatabase = new AppointmentJdbcTemplate("STAFF", "edit");
        unsupportedDatabase.serviceName = "Massage";
        var unsupported = assertThrows(ResponseStatusException.class,
            () -> api(unsupportedDatabase).create("appointments", appointment("42"), request(unsupportedDatabase)));
        assertEquals(HttpStatus.BAD_REQUEST, unsupported.getStatusCode());
        assertEquals(0, unsupportedDatabase.preparedInsertCount);

        var duplicateDatabase = new AppointmentJdbcTemplate("STAFF", "edit");
        duplicateDatabase.duplicateAppointmentServiceCount = 2;
        var duplicate = assertThrows(ResponseStatusException.class,
            () -> api(duplicateDatabase).create("appointments", appointment("42"), request(duplicateDatabase)));
        assertEquals(HttpStatus.CONFLICT, duplicate.getStatusCode());
        assertEquals(0, duplicateDatabase.preparedInsertCount);
    }

    @Test
    void appointmentCreationRejectsPatientIdsThatDoNotExist() throws Exception {
        var database = new AppointmentJdbcTemplate("STAFF", "edit");
        database.patientExistsCount = 0;

        var rejected = assertThrows(ResponseStatusException.class,
            () -> api(database).create("appointments", appointment("42"), request(database)));

        assertEquals(HttpStatus.BAD_REQUEST, rejected.getStatusCode());
        assertEquals(0, database.preparedInsertCount);
    }

    @Test
    void appointmentCreationAllowsClinicSlotsAndRejectsClosedOrInvalidTimes() throws Exception {
        for (String[] slot : List.of(
            new String[]{"2026-11-30", "18:00"},
            new String[]{"2026-12-04", "19:30"},
            new String[]{"2026-11-28", "17:30"}
        )) {
            var database = new AppointmentJdbcTemplate("STAFF", "edit");
            api(database).create("appointments", appointment("42", slot[0], slot[1]), request(database));
            assertEquals(1, database.preparedInsertCount);
        }

        for (String[] slot : List.of(
            new String[]{"2026-11-29", "09:00"},
            new String[]{"2026-11-30", "17:30"},
            new String[]{"2026-11-30", "20:00"},
            new String[]{"2026-11-30", "18:15"},
            new String[]{"2026-11-28", "18:00"}
        )) {
            var database = new AppointmentJdbcTemplate("STAFF", "edit");
            var rejected = assertThrows(ResponseStatusException.class,
                () -> api(database).create("appointments", appointment("42", slot[0], slot[1]), request(database)));
            assertEquals(HttpStatus.BAD_REQUEST, rejected.getStatusCode());
            assertEquals(0, database.preparedInsertCount);
        }
    }

    @Test
    void patientAppointmentRequestsCannotBeMadeOnSunday() throws Exception {
        var database = new AppointmentJdbcTemplate("PATIENT", "edit");
        database.user.put("patient_id", 3L);

        var rejected = assertThrows(ResponseStatusException.class,
            () -> api(database).create("appointments", appointment("42", "2026-11-29", "09:00"), request(database)));

        assertEquals(HttpStatus.BAD_REQUEST, rejected.getStatusCode());
        assertEquals(0, database.preparedInsertCount);
    }

    @Test
    void onlineMeetingLinksRequireHttpOrHttpsAndInClinicLinksAreDiscarded() throws Exception {
        var onlineDatabase = new AppointmentJdbcTemplate("STAFF", "edit");
        var online = appointment("42", "2026-11-30", "18:00", "Online", "https://meet.google.com/abc-defg-hij");
        api(onlineDatabase).create("appointments", online, request(onlineDatabase));
        assertEquals("https://meet.google.com/abc-defg-hij", insertedValue(onlineDatabase, "meeting_link"));

        var invalidDatabase = new AppointmentJdbcTemplate("STAFF", "edit");
        var invalid = appointment("42", "2026-11-30", "18:00", "Online", "ftp://meet.example.com/room");
        var rejected = assertThrows(ResponseStatusException.class,
            () -> api(invalidDatabase).create("appointments", invalid, request(invalidDatabase)));
        assertEquals(HttpStatus.BAD_REQUEST, rejected.getStatusCode());
        assertEquals(0, invalidDatabase.preparedInsertCount);

        var clinicDatabase = new AppointmentJdbcTemplate("STAFF", "edit");
        var inClinic = appointment("42", "2026-11-30", "18:00", "In clinic", "https://meet.example.com/unused");
        api(clinicDatabase).create("appointments", inClinic, request(clinicDatabase));
        assertNull(insertedValue(clinicDatabase, "meeting_link"));
    }

    @Test
    void scheduledOnlineAppointmentStillRequiresMeetingLink() throws Exception {
        var database = new AppointmentJdbcTemplate("STAFF", "edit");
        var online = appointment("42", "2026-11-30", "18:00", "Online", null);

        var rejected = assertThrows(ResponseStatusException.class,
            () -> api(database).create("appointments", online, request(database)));

        assertEquals(HttpStatus.BAD_REQUEST, rejected.getStatusCode());
        assertTrue(rejected.getReason().contains("Add the online consultation link"));
        assertEquals(0, database.preparedInsertCount);
    }

    @Test
    void editingAnInClinicAppointmentClearsItsExistingMeetingLink() throws Exception {
        var database = new AppointmentJdbcTemplate("STAFF", "edit");
        var existing = new LinkedHashMap<String, Object>();
        existing.put("id", 100L);
        existing.put("patient_id", 3L);
        existing.put("service_id", 42L);
        existing.put("visit_date", LocalDate.of(2026, 11, 28));
        existing.put("visit_time", LocalTime.of(9, 0));
        existing.put("status", "Scheduled");
        existing.put("visit_type", "In clinic");
        existing.put("meeting_link", "https://meet.example.com/old-room");
        database.existingAppointment = existing;

        api(database).edit("appointments", 100L, Map.of("reason", "Updated note"), request(database));

        assertTrue(database.updateCalls.stream().anyMatch(call ->
            call.sql.contains("\"meeting_link\"=?") && updatedValue(call, "meeting_link") == null));
    }

    @Test
    void reschedulingMustUseClinicSlotsAndExistingConflictChecksRemainActive() throws Exception {
        var database = new AppointmentJdbcTemplate("STAFF", "edit");
        database.existingAppointment = Map.of(
            "id", 100L,
            "patient_id", 3L,
            "service_id", 42L,
            "visit_date", LocalDate.of(2026, 11, 28),
            "visit_time", LocalTime.of(9, 0),
            "status", "Scheduled",
            "visit_type", "In clinic"
        );

        var rejectedReschedule = assertThrows(ResponseStatusException.class,
            () -> api(database).edit("appointments", 100L, Map.of("visit_date", "2026-11-29"), request(database)));
        assertEquals(HttpStatus.BAD_REQUEST, rejectedReschedule.getStatusCode());
        assertTrue(database.updateCalls.stream().noneMatch(call -> call.sql.startsWith("UPDATE \"appointments\"")));

        var conflictDatabase = new AppointmentJdbcTemplate("STAFF", "edit");
        conflictDatabase.appointmentConflictCount = 1;
        var conflict = assertThrows(ResponseStatusException.class,
            () -> api(conflictDatabase).create("appointments", appointment("42"), request(conflictDatabase)));
        assertEquals(HttpStatus.BAD_REQUEST, conflict.getStatusCode());
        assertTrue(conflict.getReason().contains("time slot is already taken"));
        assertEquals(0, conflictDatabase.preparedInsertCount);
    }

    @Test
    void staffWithoutEditPermissionCannotCreateAppointments() throws Exception {
        for (String level : List.of("none", "view")) {
            var database = new AppointmentJdbcTemplate("STAFF", level);
            var denied = assertThrows(ResponseStatusException.class,
                () -> api(database).create("appointments", appointment("42"), request(database)));
            assertEquals(HttpStatus.FORBIDDEN, denied.getStatusCode());
            assertEquals(0, database.preparedInsertCount);
        }
    }

    @Test
    void viewOnlyStaffCanReadAppointmentsWithTheirServiceNames() throws Exception {
        var database = new AppointmentJdbcTemplate("STAFF", "view");
        database.appointmentRows = List.of(Map.of(
            "id", 100L,
            "service_id", 42L,
            "service_name", "Physical Therapy"
        ));

        var rows = api(database).records("appointments", request(database));

        assertEquals("Physical Therapy", rows.get(0).get("service_name"));
        assertTrue(database.lastReadQuery.contains("JOIN services s ON s.id=a.service_id"));
    }

    @Test
    void authorizedStaffCanChangeAnAppointmentService() throws Exception {
        var database = new AppointmentJdbcTemplate("STAFF", "edit");
        database.existingAppointment = Map.of(
            "id", 100L,
            "patient_id", 3L,
            "service_id", 42L,
            "visit_date", LocalDate.of(2026, 11, 28),
            "visit_time", LocalTime.of(9, 0),
            "status", "Scheduled",
            "visit_type", "In clinic"
        );

        var result = api(database).edit("appointments", 100L,
            Map.of("service_id", "43"), request(database));

        assertEquals(Boolean.TRUE, result.get("ok"));
        assertTrue(database.updateCalls.stream().anyMatch(call ->
            call.sql.startsWith("UPDATE \"appointments\" SET \"service_id\"=?")
                && Long.valueOf(43L).equals(call.arguments[0])
                && Long.valueOf(100L).equals(call.arguments[1])));
    }

    @Test
    void duplicateServiceNamesAreRejectedBeforeInsertion() throws Exception {
        var database = new AppointmentJdbcTemplate("OWNER", "edit");
        database.duplicateServiceNameCount = 1;
        var input = Map.<String, Object>of("name", "Physical Therapy", "rate", "0");

        var denied = assertThrows(ResponseStatusException.class,
            () -> api(database).create("services", input, request(database)));

        assertEquals(HttpStatus.CONFLICT, denied.getStatusCode());
        assertEquals(0, database.preparedInsertCount);
    }

    @Test
    void ownerCanDeleteAnUnreferencedPatientAndAuditOnlyIdentifiers() throws Exception {
        var database = new AppointmentJdbcTemplate("OWNER", "edit");
        database.patientAccounts = List.of(Map.of("id", 88L, "role", "PATIENT"));

        var result = api(database).delete("patients", 3L, request(database));

        assertEquals(Boolean.TRUE, result.get("ok"));
        assertTrue(database.updateCalls.stream().anyMatch(call ->
            call.sql.startsWith("DELETE FROM users") && Long.valueOf(88L).equals(call.arguments[0])));
        assertTrue(database.updateCalls.stream().anyMatch(call ->
            call.sql.equals("DELETE FROM patients WHERE id=?") && Long.valueOf(3L).equals(call.arguments[0])));
        var patientAudit = database.updateCalls.stream()
            .filter(call -> call.sql.startsWith("INSERT INTO audit_log") && "DELETE".equals(call.arguments[1]))
            .findFirst().orElseThrow();
        assertEquals("patients", patientAudit.arguments[2]);
        assertEquals(3L, patientAudit.arguments[3]);
        assertTrue(String.valueOf(patientAudit.arguments[4]).contains("\"actor_id\":7"));
        assertFalse(String.valueOf(patientAudit.arguments[4]).contains("Test Patient"));
    }

    @Test
    void staffNeedsSeparateDeletePermissionAndPatientEditAccess() throws Exception {
        var noDelete = new AppointmentJdbcTemplate("STAFF", "edit");
        noDelete.permissionRows.add(Map.of("module", "patients", "access_level", "edit"));
        var denied = assertThrows(ResponseStatusException.class,
            () -> api(noDelete).delete("patients", 3L, request(noDelete)));
        assertEquals(HttpStatus.FORBIDDEN, denied.getStatusCode());
        assertTrue(noDelete.updateCalls.isEmpty());

        var viewOnly = new AppointmentJdbcTemplate("STAFF", "edit");
        viewOnly.permissionRows.add(Map.of("module", "patients", "access_level", "view"));
        viewOnly.permissionRows.add(Map.of("module", "patient_delete", "access_level", "edit"));
        var deniedViewOnly = assertThrows(ResponseStatusException.class,
            () -> api(viewOnly).delete("patients", 3L, request(viewOnly)));
        assertEquals(HttpStatus.FORBIDDEN, deniedViewOnly.getStatusCode());
        assertTrue(viewOnly.updateCalls.isEmpty());

        var noPatientAccess = new AppointmentJdbcTemplate("STAFF", "edit");
        var deniedNoAccess = assertThrows(ResponseStatusException.class,
            () -> api(noPatientAccess).delete("patients", 3L, request(noPatientAccess)));
        assertEquals(HttpStatus.FORBIDDEN, deniedNoAccess.getStatusCode());

        var authorized = new AppointmentJdbcTemplate("STAFF", "edit");
        authorized.permissionRows.add(Map.of("module", "patients", "access_level", "edit"));
        authorized.permissionRows.add(Map.of("module", "patient_delete", "access_level", "edit"));
        assertEquals(Boolean.TRUE, api(authorized).delete("patients", 3L, request(authorized)).get("ok"));
        assertTrue(authorized.updateCalls.stream().anyMatch(call ->
            call.sql.equals("DELETE FROM patients WHERE id=?")));
    }

    @Test
    void patientAccountsCannotDeleteClinicManagedPatientRecords() throws Exception {
        var database = new AppointmentJdbcTemplate("PATIENT", "edit");
        database.user.put("patient_id", 3L);

        var denied = assertThrows(ResponseStatusException.class,
            () -> api(database).delete("patients", 3L, request(database)));

        assertEquals(HttpStatus.FORBIDDEN, denied.getStatusCode());
        assertTrue(database.updateCalls.isEmpty());
    }

    @Test
    void patientDeletionIsBlockedWhenProtectedRecordsExist() throws Exception {
        var database = new AppointmentJdbcTemplate("OWNER", "edit");
        database.patientDependencyCounts.put("appointments", 1);

        var blocked = assertThrows(ResponseStatusException.class,
            () -> api(database).delete("patients", 3L, request(database)));

        assertEquals(HttpStatus.CONFLICT, blocked.getStatusCode());
        assertTrue(blocked.getReason().contains("appointments"));
        assertTrue(database.updateCalls.isEmpty());
    }

    @Test
    void ownerCanGrantPatientDeletionSeparatelyFromPatientEditAccess() throws Exception {
        var database = new AppointmentJdbcTemplate("OWNER", "edit");
        database.permissionRows.add(Map.of("module", "patients", "access_level", "edit"));
        database.permissionRows.add(Map.of("module", "appointments", "access_level", "edit"));
        database.permissionRows.add(Map.of("module", "services", "access_level", "view"));
        var request = request(database);
        var proposed = new LinkedHashMap<>(api(database).getStaffPermissions(request));
        assertEquals("none", proposed.get("patient_delete"));
        proposed.put("patient_delete", "edit");

        api(database).saveStaffPermissions(proposed, request);

        assertTrue(database.updateCalls.stream().anyMatch(call ->
            call.sql.startsWith("INSERT INTO staff_permissions") &&
                "patient_delete".equals(call.arguments[0]) &&
                "edit".equals(call.arguments[1])));
    }

    @Test
    void patientDeletionGrantRequiresPatientsEditPermission() throws Exception {
        var database = new AppointmentJdbcTemplate("OWNER", "edit");
        database.permissionRows.add(Map.of("module", "patients", "access_level", "view"));
        database.permissionRows.add(Map.of("module", "appointments", "access_level", "edit"));
        database.permissionRows.add(Map.of("module", "services", "access_level", "view"));
        var request = request(database);
        var proposed = new LinkedHashMap<>(api(database).getStaffPermissions(request));
        proposed.put("patient_delete", "edit");

        var rejected = assertThrows(ResponseStatusException.class,
            () -> api(database).saveStaffPermissions(proposed, request));

        assertEquals(HttpStatus.BAD_REQUEST, rejected.getStatusCode());
        assertTrue(database.updateCalls.isEmpty());
    }

    private static Map<String, Object> appointment(String serviceId) {
        return appointment(serviceId, "2026-11-28", "09:00");
    }

    private static Map<String, Object> appointment(String serviceId, String visitDate, String visitTime) {
        return Map.of(
            "patient_id", "3",
            "service_id", serviceId,
            "visit_date", visitDate,
            "visit_time", visitTime,
            "status", "Scheduled",
            "visit_type", "In clinic"
        );
    }

    private static Map<String, Object> appointment(String serviceId, String visitDate, String visitTime, String type, String meetingLink) {
        var appointment = new LinkedHashMap<>(appointment(serviceId, visitDate, visitTime));
        appointment.put("visit_type", type);
        if (meetingLink != null) appointment.put("meeting_link", meetingLink);
        return appointment;
    }

    private static Object insertedValue(AppointmentJdbcTemplate database, String column) {
        String columns = database.preparedSql.substring(
            database.preparedSql.indexOf('(') + 1,
            database.preparedSql.indexOf(") VALUES"));
        int index = Arrays.asList(columns.split(",")).indexOf("\"" + column + "\"");
        assertTrue(index >= 0);
        return database.preparedValues.get(index + 1);
    }

    private static Object updatedValue(AppointmentJdbcTemplate.UpdateCall call, String column) {
        String assignments = call.sql.substring(call.sql.indexOf(" SET ") + 5, call.sql.lastIndexOf(" WHERE "));
        String[] parts = assignments.split(",");
        for (int i = 0; i < parts.length; i++) {
            if (parts[i].startsWith("\"" + column + "\"=")) return call.arguments[i];
        }
        fail("No update for column " + column);
        return null;
    }

    private static ClinicApi api(AppointmentJdbcTemplate database) throws Exception {
        return new ClinicApi(database, new BCryptPasswordEncoder(), new ObjectMapper().findAndRegisterModules(), null,
            new HttpSessionSecurityContextRepository());
    }

    private static MockHttpServletRequest request(AppointmentJdbcTemplate database) {
        var request = new MockHttpServletRequest();
        var session = new MockHttpSession();
        session.setAttribute("uid", database.user.get("id"));
        request.setSession(session);
        return request;
    }

    private static class AppointmentJdbcTemplate extends JdbcTemplate {
        private final Map<String, Object> user = user("STAFF");
        private final List<Map<String, Object>> permissionRows = new ArrayList<>();
        private List<Map<String, Object>> patientAccounts = List.of();
        private final Map<String, Integer> patientDependencyCounts = new LinkedHashMap<>();
        private List<Map<String, Object>> appointmentRows = List.of();
        private Map<String, Object> existingAppointment;
        private String serviceName = "Physical Therapy";
        private String scoliosisServiceName = "Scoliosis Therapy";
        private int duplicateAppointmentServiceCount = 1;
        private int duplicateServiceNameCount;
        private int patientExistsCount = 1;
        private int appointmentConflictCount;
        private int preparedInsertCount;
        private String preparedSql;
        private String lastReadQuery;
        private final List<UpdateCall> updateCalls = new ArrayList<>();
        private final Map<Integer, Object> preparedValues = new LinkedHashMap<>();

        private AppointmentJdbcTemplate(String role, String appointmentPermission) {
            user.put("role", role);
            if ("STAFF".equals(role)) {
                permissionRows.add(Map.of("module", "appointments", "access_level", appointmentPermission));
                permissionRows.add(Map.of("module", "services", "access_level", "view"));
            }
        }

        private static Map<String, Object> user(String role) {
            var user = new LinkedHashMap<String, Object>();
            user.put("id", 7L);
            user.put("username", "test_staff");
            user.put("name", "Test Staff");
            user.put("role", role);
            user.put("patient_id", null);
            user.put("active", true);
            return user;
        }

        @Override
        public List<Map<String, Object>> queryForList(String sql, Object... args) {
            if (ACTOR_QUERY.equals(sql)) return List.of(user);
            if ("SELECT module, access_level FROM staff_permissions".equals(sql)) return permissionRows;
            if ("SELECT * FROM \"patients\" WHERE id=? FOR UPDATE".equals(sql)) {
                return List.of(Map.of("id", 3L, "name", "Test Patient"));
            }
            if ("SELECT id,role FROM users WHERE patient_id=?".equals(sql)) return patientAccounts;
            if ("SELECT * FROM \"appointments\" WHERE id=? FOR UPDATE".equals(sql)) {
                return existingAppointment == null ? List.of() : List.of(existingAppointment);
            }
            if (sql.startsWith("SELECT a.*,s.name AS service_name FROM appointments a JOIN services s ON s.id=a.service_id")) {
                lastReadQuery = sql;
                return appointmentRows;
            }
            if (SERVICE_QUERY.equals(sql)) {
                long requestedId = Long.parseLong(String.valueOf(args[0]));
                if (requestedId == 42L) return List.of(Map.of("id", 42L, "name", serviceName));
                if (requestedId == 43L) return List.of(Map.of("id", 43L, "name", scoliosisServiceName));
                return List.of();
            }
            throw new AssertionError("Unexpected test query: " + sql);
        }

        @Override
        public List<Map<String, Object>> queryForList(String sql) {
            return queryForList(sql, new Object[0]);
        }

        @Override
        public <T> T queryForObject(String sql, Class<T> requiredType, Object... args) {
            int result;
            if ("SELECT COUNT(*) FROM patients WHERE id=?".equals(sql)) {
                result = patientExistsCount;
            } else if (sql.startsWith("SELECT COUNT(*) FROM services WHERE LOWER(BTRIM(name))=LOWER(BTRIM(?))")) {
                result = sql.contains("AND id<>?") ? duplicateServiceNameCount : duplicateAppointmentServiceCount;
            } else if (sql.startsWith("SELECT COUNT(*) FROM appointments WHERE visit_date=?")) {
                result = appointmentConflictCount;
            } else if (sql.startsWith("SELECT COUNT(*) FROM payments p JOIN bills b")) {
                result = patientDependencyCounts.getOrDefault("payments", 0);
            } else if (sql.startsWith("SELECT COUNT(*) FROM ")) {
                String table = sql.substring("SELECT COUNT(*) FROM ".length(), sql.indexOf(" WHERE"));
                result = patientDependencyCounts.getOrDefault(table, 0);
            } else {
                throw new AssertionError("Unexpected test query: " + sql);
            }
            return requiredType.cast(result);
        }

        @Override
        public <T> T queryForObject(String sql, Class<T> requiredType) {
            throw new AssertionError("Unexpected test query: " + sql);
        }

        @Override
        public int update(String sql, Object... args) {
            updateCalls.add(new UpdateCall(sql, args));
            return 1;
        }

        @Override
        public int update(PreparedStatementCreator creator, KeyHolder keyHolder) {
            preparedInsertCount++;
            try {
                PreparedStatement statement = (PreparedStatement) Proxy.newProxyInstance(
                    PreparedStatement.class.getClassLoader(), new Class<?>[]{PreparedStatement.class},
                    (proxy, method, args) -> {
                        if ("setObject".equals(method.getName())) {
                            preparedValues.put((Integer) args[0], args[1]);
                        }
                        return defaultValue(method.getReturnType());
                    });
                Connection connection = (Connection) Proxy.newProxyInstance(
                    Connection.class.getClassLoader(), new Class<?>[]{Connection.class},
                    (proxy, method, args) -> {
                        if ("prepareStatement".equals(method.getName())) {
                            preparedSql = (String) args[0];
                            return statement;
                        }
                        return defaultValue(method.getReturnType());
                    });
                creator.createPreparedStatement(connection);
                keyHolder.getKeyList().add(Map.of("id", 101L));
                return 1;
            } catch (java.sql.SQLException e) {
                throw new IllegalStateException(e);
            }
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

        private record UpdateCall(String sql, Object[] arguments) {}
    }
}
