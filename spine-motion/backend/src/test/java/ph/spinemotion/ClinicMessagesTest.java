package ph.spinemotion;

import org.junit.jupiter.api.Test;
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

class ClinicMessagesTest {
    private static final String ACTOR_QUERY =
        "SELECT id,username,name,role,patient_id,active,clinical_notes_access,session_version,birth_date,sex,mobile,email,address FROM users WHERE id=? AND NOT must_change_password";
    @Test
    void messagesExposeStoredUtcValuesAndSenderSide() throws Exception {
        var database = new MessagesJdbcTemplate("OWNER", null);

        assertEquals(List.of(), api(database).records.records("messages", request()));
        assertTrue(database.messageQuery.contains("m.created_at AT TIME ZONE 'UTC' AS created_at"));
        assertTrue(database.messageQuery.contains("m.sender_side"));
        assertTrue(database.messageQuery.contains("COALESCE(sender_user.name,m.former_sender_name,m.sender) AS sender_name"));
        assertTrue(database.messageQuery.contains("COALESCE(sender_user.role,m.former_sender_role) AS sender_role"));
        assertTrue(database.messageQuery.contains("LEFT JOIN users sender_user ON sender_user.id=m.sender_id"));
        assertTrue(database.messageQuery.contains("CASE WHEN m.deleted_at IS NULL THEN m.message"));
        assertTrue(database.messageQuery.contains("COALESCE(m.sender_id=?,false) AS owned"));
        assertTrue(database.messageQuery.contains("p.archived_at IS NULL"));
        assertTrue(database.messageQuery.contains("h.user_id=? AND h.message_id=m.id"));
        assertEquals(List.of(9L, 9L), database.queryArguments);
    }

    @Test
    void patientSyncIsRestrictedToTheirOwnConversation() throws Exception {
        var database = new MessagesJdbcTemplate("PATIENT", 42L);

        assertEquals(List.of(), api(database).messages.syncMessages(999L, request()));

        assertTrue(database.messageQuery.endsWith("AND m.patient_id=? ORDER BY m.id"));
        assertEquals(List.of(9L, 9L, 42L), database.queryArguments);
        assertTrue(database.updates.isEmpty());
    }

    @Test
    void deliveryAndSeenAcknowledgementsAreMonotonicAndScopedToTheRecipientSide() throws Exception {
        var database = new MessagesJdbcTemplate("PATIENT", 42L);
        var api = api(database);

        assertEquals(Map.of("updated", 2),
            api.messages.markMessagesDelivered(Map.of("message_ids", List.of(10L, 11L)), request()));
        var delivered = database.updates.get(0);
        assertTrue(delivered.sql.contains("delivered_at=COALESCE(m.delivered_at,CURRENT_TIMESTAMP)"));
        assertTrue(delivered.sql.contains("m.sender_side=? AND m.deleted_at IS NULL"));
        assertTrue(delivered.sql.contains("p.archived_at IS NULL"));
        assertTrue(delivered.sql.contains("h.user_id=? AND h.message_id=m.id"));
        assertTrue(delivered.sql.contains("AND m.patient_id=?"));
        assertTrue(delivered.sql.endsWith("AND m.delivered_at IS NULL"));
        assertArrayEquals(new Object[]{10L, 11L, "CLINIC", 9L, 42L}, delivered.arguments);

        assertEquals(Map.of("updated", 2),
            api.messages.markMessagesSeen(Map.of("message_ids", List.of(10L, 11L)), request()));
        var seen = database.updates.get(1);
        assertTrue(seen.sql.contains("seen_at=COALESCE(m.seen_at,CURRENT_TIMESTAMP)"));
        assertTrue(seen.sql.contains("m.sender_side=?"));
        assertTrue(seen.sql.contains("AND m.patient_id=?"));
        assertTrue(seen.sql.contains("h.user_id=? AND h.message_id=m.id"));
        assertTrue(seen.sql.endsWith("AND (m.delivered_at IS NULL OR m.seen_at IS NULL)"));
        assertArrayEquals(new Object[]{10L, 11L, "CLINIC", 9L, 42L}, seen.arguments);
    }

    @Test
    void clinicSideAcknowledgesPatientMessagesAsDelivered() throws Exception {
        var database = new MessagesJdbcTemplate("OWNER", null);

        assertEquals(Map.of("updated", 2), api(database).messages.markMessagesDelivered(
            Map.of("message_ids", List.of(20L)), request()));

        var update = database.updates.get(0);
        assertTrue(update.sql.contains("m.sender_side=?"));
        assertTrue(update.sql.endsWith("AND m.delivered_at IS NULL"));
        assertArrayEquals(new Object[]{20L, "PATIENT", 9L}, update.arguments);
    }

    @Test
    void statusAcknowledgementsRejectInvalidOrOversizedRequests() throws Exception {
        var database = new MessagesJdbcTemplate("OWNER", null);
        var api = api(database);

        assertEquals(400, assertThrows(ResponseStatusException.class,
            () -> api.messages.markMessagesSeen(Map.of(), request())).getStatusCode().value());
        assertEquals(400, assertThrows(ResponseStatusException.class,
            () -> api.messages.markMessagesDelivered(
                Map.of("message_ids", java.util.Collections.nCopies(101, 2L)), request()))
            .getStatusCode().value());
        assertTrue(database.updates.isEmpty());
    }

    private static ClinicApiFixture api(MessagesJdbcTemplate database) throws Exception {
        return new ClinicApiFixture(database, new BCryptPasswordEncoder(), JsonMapper.builder().build(),
            new HttpSessionSecurityContextRepository());
    }

    private static MockHttpServletRequest request() {
        var request = new MockHttpServletRequest();
        var session = new MockHttpSession();
        session.setAttribute("uid", 9L);
        request.setSession(session);
        return request;
    }

    private static class MessagesJdbcTemplate extends JdbcTemplate {
        private final Map<String, @Nullable Object> user;
        private String messageQuery;
        private List<Object> queryArguments = List.of();
        private final List<UpdateCall> updates = new ArrayList<>();

        private MessagesJdbcTemplate(String role, Long patientId) {
            var actor = new LinkedHashMap<String, @Nullable Object>();
            actor.put("id", 9L);
            actor.put("username", "test_account");
            actor.put("name", "Fictional Account");
            actor.put("role", role);
            actor.put("patient_id", patientId);
            actor.put("active", true);
            user = actor;
        }

        @Override
        @NonNull
        public List<Map<String, @Nullable Object>> queryForList(
                @NonNull String sql, @Nullable Object @Nullable ... args) {
            if (ACTOR_QUERY.equals(sql)) return List.of(user);
            if (sql.startsWith("SELECT m.id,m.patient_id,")) {
                messageQuery = sql;
                queryArguments = args == null ? List.of() : List.of(args);
                return List.of();
            }
            throw new AssertionError("Unexpected test query: " + sql);
        }

        @Override
        @NonNull
        public List<Map<String, @Nullable Object>> queryForList(@NonNull String sql) {
            if (sql.startsWith("SELECT m.id,m.patient_id,")) {
                messageQuery = sql;
                queryArguments = List.of();
                return List.of();
            }
            throw new AssertionError("Unexpected test query: " + sql);
        }

        @Override
        public int update(@NonNull String sql, @Nullable Object @Nullable ... args) {
            if (sql.startsWith("INSERT INTO audit_log")) return 1;
            if (sql.startsWith("UPDATE messages m SET ")) {
                updates.add(new UpdateCall(sql, args == null ? new Object[0] : args));
                return 2;
            }
            throw new AssertionError("Unexpected test update: " + sql);
        }

        private record UpdateCall(String sql, @Nullable Object[] arguments) {}
    }
}
