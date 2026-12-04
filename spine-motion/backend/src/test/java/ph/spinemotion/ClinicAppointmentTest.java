package ph.spinemotion;

import tools.jackson.databind.json.JsonMapper;
import org.junit.jupiter.api.Test;
import org.springframework.http.HttpStatus;
import org.springframework.jdbc.core.JdbcTemplate;
import org.springframework.jdbc.core.PreparedStatementCreator;
import org.springframework.jdbc.support.KeyHolder;
import org.jspecify.annotations.NonNull;
import org.jspecify.annotations.Nullable;
import org.springframework.mock.web.MockHttpServletRequest;
import org.springframework.mock.web.MockHttpSession;
import org.springframework.security.crypto.bcrypt.BCryptPasswordEncoder;
import org.springframework.security.web.context.HttpSessionSecurityContextRepository;
import org.springframework.web.server.ResponseStatusException;

import java.lang.reflect.Proxy;
import java.math.BigDecimal;
import java.sql.Connection;
import java.sql.PreparedStatement;
import java.time.LocalDate;
import java.time.LocalTime;
import java.util.ArrayList;
import java.util.Arrays;
import java.util.LinkedHashMap;
import java.util.List;
import java.util.Map;
import java.util.Objects;

import static org.junit.jupiter.api.Assertions.*;

class ClinicAppointmentTest {
    private static final String ACTOR_QUERY =
        "SELECT id,username,name,role,patient_id,active,clinical_notes_access,session_version,birth_date,sex,mobile,email,address FROM users WHERE id=? AND NOT must_change_password";
    private static final String SERVICE_QUERY = "SELECT id,name,rate FROM services WHERE id=? AND active AND rate BETWEEN 0 AND 999999999999.99 FOR SHARE";

    @Test
    void authorizedStaffCreatesAppointmentWithAnExistingServiceId() throws Exception {
        var database = new AppointmentJdbcTemplate("STAFF", "edit");
        database.serviceName = "Schroth Therapy";
        var api = api(database);

        var result = api.records.create("appointments", appointment("42"), request(database));

        assertEquals(101L, result.get("id"));
        assertTrue(database.preparedSql.contains("\"service_id\""));
        assertEquals(42L, database.preparedValues.get(2));
        assertTrue(database.preparedSql.contains("\"service_rate\""));
        assertTrue(database.preparedValues.containsValue(new BigDecimal("800.00")));
    }

    @Test
    void appointmentCreationRejectsMissingAndDuplicateServiceRecords() throws Exception {
        var missingDatabase = new AppointmentJdbcTemplate("STAFF", "edit");
        var missing = assertThrows(ResponseStatusException.class,
            () -> api(missingDatabase).records.create("appointments", appointment("999"), request(missingDatabase)));
        assertEquals(HttpStatus.BAD_REQUEST, missing.getStatusCode());
        assertEquals(0, missingDatabase.preparedInsertCount);

        var duplicateDatabase = new AppointmentJdbcTemplate("STAFF", "edit");
        duplicateDatabase.duplicateAppointmentServiceCount = 2;
        var duplicate = assertThrows(ResponseStatusException.class,
            () -> api(duplicateDatabase).records.create("appointments", appointment("42"), request(duplicateDatabase)));
        assertEquals(HttpStatus.CONFLICT, duplicate.getStatusCode());
        assertEquals(0, duplicateDatabase.preparedInsertCount);
    }

    @Test
    void appointmentCreationRejectsPatientIdsThatDoNotExist() throws Exception {
        var database = new AppointmentJdbcTemplate("STAFF", "edit");
        database.patientExistsCount = 0;

        var rejected = assertThrows(ResponseStatusException.class,
            () -> api(database).records.create("appointments", appointment("42"), request(database)));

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
            api(database).records.create("appointments", appointment("42", slot[0], slot[1]), request(database));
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
                () -> api(database).records.create("appointments", appointment("42", slot[0], slot[1]), request(database)));
            assertEquals(HttpStatus.BAD_REQUEST, rejected.getStatusCode());
            assertEquals(0, database.preparedInsertCount);
        }
    }

    @Test
    void patientAppointmentRequestsCannotBeMadeOnSunday() throws Exception {
        var database = new AppointmentJdbcTemplate("PATIENT", "edit");
        database.user.put("patient_id", 3L);

        var rejected = assertThrows(ResponseStatusException.class,
            () -> api(database).records.create("appointments", appointment("42", "2026-11-29", "09:00"), request(database)));

        assertEquals(HttpStatus.BAD_REQUEST, rejected.getStatusCode());
        assertEquals(0, database.preparedInsertCount);
    }

    @Test
    void onlineMeetingLinksRequireSafeHttpsAndInClinicLinksAreDiscarded() throws Exception {
        var onlineDatabase = new AppointmentJdbcTemplate("STAFF", "edit");
        var online = appointment("42", "2026-11-30", "18:00", "Online", "https://meet.google.com/abc-defg-hij");
        api(onlineDatabase).records.create("appointments", online, request(onlineDatabase));
        assertEquals("https://meet.google.com/abc-defg-hij", insertedValue(onlineDatabase, "meeting_link"));

        for (String unsafeLink : List.of("ftp://meet.example.com/room", "http://meet.example.com/room",
                "javascript:alert(1)", "https://staff@meet.example.com/room", "https://meet.example.com:70000/room")) {
            var invalidDatabase = new AppointmentJdbcTemplate("STAFF", "edit");
            var invalid = appointment("42", "2026-11-30", "18:00", "Online", unsafeLink);
            var rejected = assertThrows(ResponseStatusException.class,
                () -> api(invalidDatabase).records.create("appointments", invalid, request(invalidDatabase)));
            assertEquals(HttpStatus.BAD_REQUEST, rejected.getStatusCode());
            assertEquals(0, invalidDatabase.preparedInsertCount);
        }

        var clinicDatabase = new AppointmentJdbcTemplate("STAFF", "edit");
        var inClinic = appointment("42", "2026-11-30", "18:00", "In clinic", "https://meet.example.com/unused");
        api(clinicDatabase).records.create("appointments", inClinic, request(clinicDatabase));
        assertNull(insertedValue(clinicDatabase, "meeting_link"));
    }

    @Test
    void scheduledOnlineAppointmentStillRequiresMeetingLink() throws Exception {
        var database = new AppointmentJdbcTemplate("STAFF", "edit");
        var online = appointment("42", "2026-11-30", "18:00", "Online", null);

        var rejected = assertThrows(ResponseStatusException.class,
            () -> api(database).records.create("appointments", online, request(database)));

        assertEquals(HttpStatus.BAD_REQUEST, rejected.getStatusCode());
        assertTrue(Objects.requireNonNull(rejected.getReason()).contains("Add the online consultation link"));
        assertEquals(0, database.preparedInsertCount);
    }

    @Test
    void staffCanReplaceAndClearAnOnlineLinkWithoutChangingALegacySchedule() throws Exception {
        var database = new AppointmentJdbcTemplate("STAFF", "edit");
        database.existingAppointment = Map.of(
            "id", 100L, "patient_id", 3L, "service_id", 42L,
            "visit_date", LocalDate.of(2026, 11, 30), "visit_time", LocalTime.of(17, 30),
            "status", "Scheduled", "visit_type", "Online", "meeting_link", "https://meet.google.com/abc-defg-hij");
        for (String link : List.of(" https://zoom.us/j/123456 ", "")) {
            database.updateCalls.clear();
            api(database).records.edit("appointments", 100L, Map.of("meeting_link", link), request(database));
            var update = database.updateCalls.stream().filter(call -> call.sql.startsWith("UPDATE \"appointments\""))
                .findFirst().orElseThrow();
            assertEquals("UPDATE \"appointments\" SET \"meeting_link\"=? WHERE id=?", update.sql);
            assertEquals(100L, update.arguments[1]);
            assertEquals(link.isBlank() ? null : link.trim(), updatedValue(update, "meeting_link"));
            assertEquals(0, database.preparedInsertCount);
        }
    }

    @Test
    void appointmentSyncUsesOnlyTheAuthenticatedPatientAndAvoidsRepeatReadAudits() throws Exception {
        var database = new AppointmentJdbcTemplate("PATIENT", "edit");
        database.user.put("patient_id", 3L);
        database.appointmentRows = List.of(Map.of("id", 100L, "patient_id", 3L,
            "visit_date", "2026-11-30", "meeting_link", "https://zoom.us/j/123456"));
        var rows = api(database).appointments.syncPatientAppointments(request(database));
        assertEquals(database.appointmentRows, rows);
        assertTrue(database.lastReadQuery.contains("WHERE a.patient_id=?"));
        assertEquals(3L, database.lastReadPatient);
        assertTrue(database.updateCalls.isEmpty());

        var staff = new AppointmentJdbcTemplate("STAFF", "edit");
        assertEquals(HttpStatus.FORBIDDEN, assertThrows(ResponseStatusException.class,
            () -> api(staff).appointments.syncPatientAppointments(request(staff))).getStatusCode());
    }

    @Test
    void editingAnInClinicAppointmentClearsItsExistingMeetingLink() throws Exception {
        var database = new AppointmentJdbcTemplate("STAFF", "edit");
        var existing = new LinkedHashMap<String, @Nullable Object>();
        existing.put("id", 100L);
        existing.put("patient_id", 3L);
        existing.put("service_id", 42L);
        existing.put("visit_date", LocalDate.of(2026, 11, 28));
        existing.put("visit_time", LocalTime.of(9, 0));
        existing.put("status", "Scheduled");
        existing.put("visit_type", "In clinic");
        existing.put("meeting_link", "https://meet.example.com/old-room");
        database.existingAppointment = existing;

        api(database).records.edit("appointments", 100L, Map.of("reason", "Updated note"), request(database));

        assertTrue(database.updateCalls.stream().anyMatch(call ->
            call.sql.contains("\"meeting_link\"=?") && updatedValue(call, "meeting_link") == null));
    }

    @Test
    void reasonIsRequiredForCancellationAndReschedulingButLegacyTimesCanBeEdited() throws Exception {
        var database = new AppointmentJdbcTemplate("OWNER", "edit");
        database.existingAppointment = Map.of(
            "id", 100L, "patient_id", 3L, "service_id", 42L,
            "visit_date", java.sql.Date.valueOf("2026-11-29"),
            "visit_time", java.sql.Time.valueOf("09:00:00"),
            "status", "Scheduled", "visit_type", "In clinic"
        );
        var api = api(database);
        var request = request(database);
        assertEquals(Boolean.TRUE, api.records.edit("appointments", 100L,
            Map.of("visit_date", "2026-11-29", "visit_time", "09:00", "reason", "Note"), request).get("ok"));

        for (var change : List.<Map<String, Object>>of(
            Map.of("status", "Cancelled", "reason", " "),
            Map.of("visit_date", "2026-11-30", "visit_time", "18:00")
        )) {
            var rejected = assertThrows(ResponseStatusException.class,
                () -> api.records.edit("appointments", 100L, change, request));
            assertTrue(Objects.requireNonNull(rejected.getReason()).contains("Enter the reason"));
        }
        assertEquals(Boolean.TRUE, api.records.edit("appointments", 100L,
            Map.of("status", "Cancelled", "reason", "Patient called"), request).get("ok"));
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
            () -> api(database).records.edit("appointments", 100L, Map.of("visit_date", "2026-11-29"), request(database)));
        assertEquals(HttpStatus.BAD_REQUEST, rejectedReschedule.getStatusCode());
        assertTrue(database.updateCalls.stream().noneMatch(call -> call.sql.startsWith("UPDATE \"appointments\"")));

        var conflictDatabase = new AppointmentJdbcTemplate("STAFF", "edit");
        conflictDatabase.appointmentConflictCount = 1;
        var conflict = assertThrows(ResponseStatusException.class,
            () -> api(conflictDatabase).records.create("appointments", appointment("42"), request(conflictDatabase)));
        assertEquals(HttpStatus.BAD_REQUEST, conflict.getStatusCode());
        assertTrue(Objects.requireNonNull(conflict.getReason()).contains("time slot is already taken"));
        assertEquals(0, conflictDatabase.preparedInsertCount);
    }

    @Test
    void staffWithoutEditPermissionCannotCreateAppointments() throws Exception {
        for (String level : List.of("none", "view")) {
            var database = new AppointmentJdbcTemplate("STAFF", level);
            var denied = assertThrows(ResponseStatusException.class,
                () -> api(database).records.create("appointments", appointment("42"), request(database)));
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

        var rows = api(database).records.records("appointments", request(database));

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

        var result = api(database).records.edit("appointments", 100L,
            Map.of("service_id", "43"), request(database));

        assertEquals(Boolean.TRUE, result.get("ok"));
        assertTrue(database.updateCalls.stream().anyMatch(call ->
            call.sql.startsWith("UPDATE \"appointments\" SET \"service_id\"=?")
                && Long.valueOf(43L).equals(call.arguments[0])
                && "Scoliosis Therapy".equals(call.arguments[1])
                && new BigDecimal("1000.00").equals(call.arguments[2])
                && Long.valueOf(100L).equals(call.arguments[3])));
    }

    @Test
    void staleAppointmentQuoteCannotCreateAnAppointment() throws Exception {
        var database = new AppointmentJdbcTemplate("STAFF", "edit");
        var input = new LinkedHashMap<>(appointment("42"));
        input.put("expected_service_rate", "700.00");
        var error = assertThrows(ResponseStatusException.class,
            () -> api(database).records.create("appointments", input, request(database)));
        assertEquals(HttpStatus.CONFLICT, error.getStatusCode());
        assertEquals(0, database.preparedInsertCount);
    }

    @Test
    void duplicateServiceNamesAreRejectedBeforeInsertion() throws Exception {
        var database = new AppointmentJdbcTemplate("OWNER", "edit");
        database.duplicateServiceNameCount = 1;
        var input = Map.<String, Object>of("name", "Physical Therapy", "rate", "0");

        var denied = assertThrows(ResponseStatusException.class,
            () -> api(database).records.create("services", input, request(database)));

        assertEquals(HttpStatus.CONFLICT, denied.getStatusCode());
        assertEquals(0, database.preparedInsertCount);
    }

    @Test
    void ownerCanDeleteAnUnreferencedPatientAndAuditOnlyIdentifiers() throws Exception {
        var database = new AppointmentJdbcTemplate("OWNER", "edit");
        database.patientAccounts = List.of(Map.of("id", 88L, "role", "PATIENT"));

        var result = api(database).records.delete("patients", 3L, request(database));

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
    void staffCanDeletePatientsWithModuleAccessAndNeedsNoSeparateGrant() throws Exception {
        var noPatientAccess = new AppointmentJdbcTemplate("STAFF", "edit");
        var deniedNoAccess = assertThrows(ResponseStatusException.class,
            () -> api(noPatientAccess).records.delete("patients", 3L, request(noPatientAccess)));
        assertEquals(HttpStatus.FORBIDDEN, deniedNoAccess.getStatusCode());
        assertTrue(noPatientAccess.updateCalls.isEmpty());

        for (String level : List.of("view", "edit")) {
            var authorized = new AppointmentJdbcTemplate("STAFF", "edit");
            authorized.permissionRows.add(Map.of("module", "patients", "access_level", level));
            assertEquals(Boolean.TRUE, api(authorized).records.delete("patients", 3L, request(authorized)).get("ok"));
            assertTrue(authorized.updateCalls.stream().anyMatch(call ->
                call.sql.equals("DELETE FROM patients WHERE id=?")));
        }
    }

    @Test
    void patientAccountsCannotDeleteClinicManagedPatientRecords() throws Exception {
        var database = new AppointmentJdbcTemplate("PATIENT", "edit");
        database.user.put("patient_id", 3L);

        var denied = assertThrows(ResponseStatusException.class,
            () -> api(database).records.delete("patients", 3L, request(database)));

        assertEquals(HttpStatus.FORBIDDEN, denied.getStatusCode());
        assertTrue(database.updateCalls.isEmpty());
    }

    @Test
    void patientDeletionArchivesProtectedRecordsWithoutDeletingAnyRows() throws Exception {
        for (String table : List.of("messages", "appointments", "notes", "programs", "bills")) {
            var database = new AppointmentJdbcTemplate("STAFF", "edit");
            database.permissionRows.add(Map.of("module", "patients", "access_level", "view"));
            database.patientDependencyCounts.put(table, 1);
            database.patientAccounts = List.of(Map.of("id", 88L, "role", "PATIENT"));

            assertEquals(Map.of("ok", true, "archived", true),
                api(database).records.delete("patients", 3L, request(database)));
            assertEquals(2, database.updateCalls.size());
            assertTrue(database.updateCalls.get(0).sql.startsWith("UPDATE patients SET archived_at="));
            assertEquals(3L, database.updateCalls.get(0).arguments[0]);
            var audit = database.updateCalls.get(1);
            assertTrue(audit.sql.startsWith("INSERT INTO audit_log"));
            assertEquals("ARCHIVE", audit.arguments[1]);
            assertEquals("patients", audit.arguments[2]);
            assertEquals(3L, audit.arguments[3]);
            assertFalse(String.valueOf(audit.arguments[5]).contains("Test Patient"));
        }
    }

    @Test
    void patientRemovalPreviewIsReadOnlyAndChangedHistoryRequiresNewConfirmation() throws Exception {
        var database = new AppointmentJdbcTemplate("OWNER", "edit");
        var clinic = api(database);
        var confirmation = request(database);
        assertEquals(Map.of("action", "delete"), clinic.patients.previewPatientRemoval(3L, confirmation));
        assertTrue(database.updateCalls.isEmpty());

        database.patientDependencyCounts.put("messages", 1);
        confirmation.setParameter("patientAction", "delete");
        var changed = assertThrows(ResponseStatusException.class, () -> clinic.records.delete("patients", 3L, confirmation));
        assertEquals(HttpStatus.CONFLICT, changed.getStatusCode());
        assertTrue(database.updateCalls.isEmpty());
        assertEquals(Map.of("action", "archive"), clinic.patients.previewPatientRemoval(3L, confirmation));

        database.patientDependencyCounts.clear();
        confirmation.setParameter("patientAction", "archive");
        assertEquals(HttpStatus.CONFLICT,
            assertThrows(ResponseStatusException.class, () -> clinic.records.delete("patients", 3L, confirmation)).getStatusCode());
        assertTrue(database.updateCalls.isEmpty());
    }

    @Test
    void repeatedPatientArchivalDoesNotWriteOrAuditAgain() throws Exception {
        var database = new AppointmentJdbcTemplate("OWNER", "edit");
        database.patientArchived = true;
        assertEquals(Map.of("ok", true, "archived", true),
            api(database).records.delete("patients", 3L, request(database)));
        assertTrue(database.updateCalls.isEmpty());
    }

    @Test
    void obsoletePatientDeletionSettingDoesNotChangeStoredPermissions() throws Exception {
        var database = new AppointmentJdbcTemplate("OWNER", "edit");
        database.permissionRows.add(Map.of("module", "patients", "access_level", "edit"));
        database.permissionRows.add(Map.of("module", "appointments", "access_level", "edit"));
        database.permissionRows.add(Map.of("module", "services", "access_level", "view"));
        database.permissionRows.add(Map.of("module", "patient_delete", "access_level", "none"));
        var request = request(database);
        var proposed = new LinkedHashMap<>(api(database).system.getStaffPermissions(request));
        assertFalse(proposed.containsKey("patient_delete"));
        proposed.put("patient_delete", "edit");

        api(database).system.saveStaffPermissions(proposed, request);

        assertTrue(database.updateCalls.stream().anyMatch(call ->
            call.sql.startsWith("UPDATE staff_permissions") && "appointments".equals(call.arguments[1])));
        assertTrue(database.updateCalls.stream().noneMatch(call ->
            call.sql.contains("staff_permissions") && Arrays.asList(call.arguments).contains("patient_delete")));
    }

    @Test
    void ownerAndStaffWithModuleAccessCanDeleteAndAuditEligibleAppointments() throws Exception {
        for (var database : List.of(new AppointmentJdbcTemplate("OWNER", "none"),
                new AppointmentJdbcTemplate("STAFF", "view"), new AppointmentJdbcTemplate("STAFF", "edit"))) {
            database.existingAppointment = Map.of("id", 12L, "patient_id", 3L);
            assertTrue(api(database).records.delete("appointments", 12L, request(database)).get("ok"));
            assertEquals(2, database.updateCalls.size());
            var deletion = database.updateCalls.get(0);
            assertEquals("DELETE FROM appointments WHERE id=?", deletion.sql);
            assertArrayEquals(new @Nullable Object @Nullable []{12L}, deletion.arguments);
            var audit = database.updateCalls.get(1);
            assertTrue(audit.sql.startsWith("INSERT INTO audit_log"));
            assertEquals("appointments", audit.arguments[2]);
            assertEquals(12L, audit.arguments[3]);
        }
    }

    @Test
    void appointmentDeletionRejectsUnauthorizedRolesAndMissingRecords() throws Exception {
        for (String level : List.of("view", "none", "edit")) {
            var database = new AppointmentJdbcTemplate("STAFF", level);
            var rejected = assertThrows(ResponseStatusException.class,
                () -> api(database).records.delete("appointments", 12L, request(database)));
            assertEquals("none".equals(level) ? HttpStatus.FORBIDDEN : HttpStatus.NOT_FOUND, rejected.getStatusCode());
            assertTrue(database.updateCalls.isEmpty());
        }
        var patient = new AppointmentJdbcTemplate("PATIENT", "edit");
        var denied = assertThrows(ResponseStatusException.class,
            () -> api(patient).records.delete("appointments", 12L, request(patient)));
        assertEquals(HttpStatus.FORBIDDEN, denied.getStatusCode());
        assertTrue(patient.updateCalls.isEmpty());
    }

    @Test
    void appointmentDeletionProtectsNotesBillsAndReminderHistory() throws Exception {
        var dependencies = Map.of("notes", "treatment notes", "bills", "bill",
            "appointment_reminder_deliveries", "reminder delivery history");
        for (var dependency : dependencies.entrySet()) {
            var database = new AppointmentJdbcTemplate("STAFF", "edit");
            database.existingAppointment = Map.of("id", 12L, "patient_id", 3L);
            database.patientDependencyCounts.put(dependency.getKey(), 1);
            var blocked = assertThrows(ResponseStatusException.class,
                () -> api(database).records.delete("appointments", 12L, request(database)));
            assertEquals(HttpStatus.CONFLICT, blocked.getStatusCode());
            assertTrue(Objects.requireNonNull(blocked.getReason()).contains(dependency.getValue()));
            assertTrue(database.updateCalls.isEmpty());
        }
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

    private static ClinicApiFixture api(AppointmentJdbcTemplate database) throws Exception {
        return new ClinicApiFixture(database, new BCryptPasswordEncoder(), JsonMapper.builder().findAndAddModules().build(),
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
        private final Map<String, @Nullable Object> user = user("STAFF");
        private final List<Map<String, @Nullable Object>> permissionRows = new ArrayList<>();
        private List<Map<String, @Nullable Object>> patientAccounts = List.of();
        private final Map<String, Integer> patientDependencyCounts = new LinkedHashMap<>();
        private List<Map<String, @Nullable Object>> appointmentRows = List.of();
        private Map<String, @Nullable Object> existingAppointment;
        private String serviceName = "Physical Therapy";
        private final String scoliosisServiceName = "Scoliosis Therapy";
        private int duplicateAppointmentServiceCount = 1;
        private int duplicateServiceNameCount;
        private int patientExistsCount = 1;
        private boolean patientArchived;
        private int appointmentConflictCount;
        private int preparedInsertCount;
        private String preparedSql;
        private String lastReadQuery;
        private Object lastReadPatient;
        private final List<UpdateCall> updateCalls = new ArrayList<>();
        private final Map<Integer, Object> preparedValues = new LinkedHashMap<>();

        private AppointmentJdbcTemplate(String role, String appointmentPermission) {
            user.put("role", role);
            if ("STAFF".equals(role)) {
                permissionRows.add(Map.of("module", "appointments", "access_level", appointmentPermission));
                permissionRows.add(Map.of("module", "services", "access_level", "view"));
            }
        }

        private static Map<String, @Nullable Object> user(String role) {
            var user = new LinkedHashMap<String, @Nullable Object>();
            user.put("id", 7L);
            user.put("username", "test_staff");
            user.put("name", "Test Staff");
            user.put("role", role);
            user.put("patient_id", null);
            user.put("active", true);
            return user;
        }

        @Override
        @NonNull
        public List<Map<String, @Nullable Object>> queryForList(@NonNull String sql, @Nullable Object @Nullable ... args) {
            return Objects.requireNonNull(rowsFor(sql, args));
        }

        private List<Map<String, @Nullable Object>> rowsFor(String sql, @Nullable Object @Nullable ... args) {
            if (ACTOR_QUERY.equals(sql)) return List.of(user);
            if ("SELECT module, access_level FROM staff_permissions".equals(sql)) return permissionRows;
            if (sql.startsWith("SELECT pg_advisory_xact_lock(")) return List.of();
            if ("SELECT * FROM \"patients\" WHERE id=? FOR UPDATE".equals(sql)
                || "SELECT * FROM \"patients\" WHERE id=?".equals(sql)) {
                return patientArchived
                    ? List.of(Map.of("id", 3L, "name", "Test Patient", "archived_at", "2026-11-28T00:00:00Z"))
                    : List.of(Map.of("id", 3L, "name", "Test Patient"));
            }
            if ("SELECT id FROM patients WHERE id=? AND archived_at IS NULL FOR KEY SHARE".equals(sql)) {
                return patientExistsCount > 0 && !patientArchived ? List.of(Map.of("id", 3L)) : List.of();
            }
            if ("SELECT id,role FROM users WHERE patient_id=? FOR UPDATE".equals(sql)
                || "SELECT id,role FROM users WHERE patient_id=?".equals(sql)) return patientAccounts;
            if ("SELECT * FROM \"appointments\" WHERE id=? FOR UPDATE".equals(sql)) {
                return existingAppointment == null ? List.of() : List.of(existingAppointment);
            }
            if (sql.startsWith("SELECT a.id,a.patient_id,a.service_id,") && sql.contains("FROM appointments a JOIN services s")) {
                lastReadQuery = sql;
                lastReadPatient = args == null || args.length == 0 ? null : args[0];
                return appointmentRows;
            }
            if (SERVICE_QUERY.equals(sql)) {
                long requestedId = Long.parseLong(String.valueOf(Objects.requireNonNull(args)[0]));
                if (requestedId == 42L) return List.of(Map.of("id", 42L, "name", serviceName, "rate", new BigDecimal("800.00")));
                if (requestedId == 43L) return List.of(Map.of("id", 43L, "name", scoliosisServiceName, "rate", new BigDecimal("1000.00")));
                return List.of();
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
            int result;
            if (sql.startsWith("SELECT COUNT(*) FROM services WHERE LOWER(BTRIM(name))=LOWER(BTRIM(?))")) {
                result = sql.contains("AND id<>?") ? duplicateServiceNameCount : duplicateAppointmentServiceCount;
            } else if (sql.startsWith("SELECT COUNT(*) FROM appointments WHERE visit_date=?")) {
                result = appointmentConflictCount;
            } else if (sql.startsWith("SELECT COUNT(*) FROM ")) {
                String table = sql.substring("SELECT COUNT(*) FROM ".length(), sql.indexOf(" WHERE"));
                result = patientDependencyCounts.getOrDefault(table, 0);
            } else {
                throw new AssertionError("Unexpected test query: " + sql);
            }
            return requiredType.cast(result);
        }

        @Override
        @Nullable
        public <T> T queryForObject(@NonNull String sql, @NonNull Class<T> requiredType) {
            throw new AssertionError("Unexpected test query: " + sql);
        }

        @Override
        public int update(@NonNull String sql, @Nullable Object @Nullable ... args) {
            updateCalls.add(new UpdateCall(sql, args == null ? new Object[0] : args));
            return 1;
        }

        @Override
        public int update(@NonNull PreparedStatementCreator creator, @NonNull KeyHolder keyHolder) {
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
                creator.createPreparedStatement(Objects.requireNonNull(connection));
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

        private record UpdateCall(String sql, @Nullable Object[] arguments) {}
    }
}
