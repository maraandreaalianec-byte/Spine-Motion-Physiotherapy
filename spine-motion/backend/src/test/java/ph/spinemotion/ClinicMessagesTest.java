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
        "SELECT id,username,name,role,patient_id,active FROM users WHERE id=?";
    private static final String MESSAGE_QUERY = """
        SELECT m.id,m.patient_id,m.message,m.sender,
               m.created_at AT TIME ZONE 'UTC' AS created_at,
               m.delivered_at,m.seen_at,
               CASE WHEN (SELECT role FROM users WHERE username=m.sender)='PATIENT'
                    THEN 'PATIENT' ELSE 'CLINIC' END AS sender_side
        FROM messages m
         ORDER BY id DESC""";

    @Test
    void messagesExposeStoredUtcValuesAndSenderSide() throws Exception {
        var database = new MessagesJdbcTemplate("OWNER", null);

        assertEquals(List.of(), api(database).records("messages", request()));
        assertEquals(MESSAGE_QUERY, database.messageQuery);
    }

    @Test
    void patientSyncIsRestrictedToTheirOwnConversation() throws Exception {
        var database = new MessagesJdbcTemplate("PATIENT", 42L);

        assertEquals(List.of(), api(database).syncMessages(999L, request()));

        assertTrue(database.messageQuery.endsWith("WHERE m.patient_id=? ORDER BY m.id"));
        assertEquals(List.of(42L), database.queryArguments);
        assertTrue(database.updates.isEmpty());
    }

    @Test
    void deliveryAndSeenAcknowledgementsAreMonotonicAndScopedToTheRecipientSide() throws Exception {
        var database = new MessagesJdbcTemplate("PATIENT", 42L);
        var api = api(database);

        assertEquals(Map.of("updated", 2),
            api.markMessagesDelivered(Map.of("message_ids", List.of(10L, 11L)), request()));
        var delivered = database.updates.get(0);
        assertTrue(delivered.sql.contains("delivered_at=COALESCE(m.delivered_at,CURRENT_TIMESTAMP)"));
        assertTrue(delivered.sql.contains("END=? AND m.patient_id=?"));
        assertTrue(delivered.sql.endsWith("AND m.delivered_at IS NULL"));
        assertArrayEquals(new Object[]{10L, 11L, "CLINIC", 42L}, delivered.arguments);

        assertEquals(Map.of("updated", 2),
            api.markMessagesSeen(Map.of("message_ids", List.of(10L, 11L)), request()));
        var seen = database.updates.get(1);
        assertTrue(seen.sql.contains("seen_at=COALESCE(m.seen_at,CURRENT_TIMESTAMP)"));
        assertTrue(seen.sql.contains("END=? AND m.patient_id=?"));
        assertTrue(seen.sql.endsWith("AND (m.delivered_at IS NULL OR m.seen_at IS NULL)"));
        assertArrayEquals(new Object[]{10L, 11L, "CLINIC", 42L}, seen.arguments);
    }

    @Test
    void clinicSideAcknowledgesPatientMessagesAsDelivered() throws Exception {
        var database = new MessagesJdbcTemplate("OWNER", null);

        assertEquals(Map.of("updated", 2), api(database).markMessagesDelivered(
            Map.of("message_ids", List.of(20L)), request()));

        var update = database.updates.get(0);
        assertTrue(update.sql.contains("END=?"));
        assertTrue(update.sql.endsWith("AND m.delivered_at IS NULL"));
        assertArrayEquals(new Object[]{20L, "PATIENT"}, update.arguments);
    }

    @Test
    void statusAcknowledgementsRejectInvalidOrOversizedRequests() throws Exception {
        var database = new MessagesJdbcTemplate("OWNER", null);
        var api = api(database);

        assertEquals(400, assertThrows(ResponseStatusException.class,
            () -> api.markMessagesSeen(Map.of(), request())).getStatusCode().value());
        assertEquals(400, assertThrows(ResponseStatusException.class,
            () -> api.markMessagesDelivered(
                Map.of("message_ids", java.util.Collections.nCopies(101, 2L)), request()))
            .getStatusCode().value());
        assertTrue(database.updates.isEmpty());
    }

    private static ClinicApi api(MessagesJdbcTemplate database) throws Exception {
        return new ClinicApi(database, new BCryptPasswordEncoder(), JsonMapper.builder().build(), null,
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
            if (sql.startsWith("SELECT m.id,m.patient_id,m.message,m.sender,")) {
                messageQuery = sql;
                queryArguments = args == null ? List.of() : List.of(args);
                return List.of();
            }
            throw new AssertionError("Unexpected test query: " + sql);
        }

        @Override
        @NonNull
        public List<Map<String, @Nullable Object>> queryForList(@NonNull String sql) {
            if (sql.startsWith("SELECT m.id,m.patient_id,m.message,m.sender,")) {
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
