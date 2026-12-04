package ph.spinemotion;

import jakarta.servlet.http.*;
import org.springframework.http.*;
import org.springframework.jdbc.core.*;
import org.jspecify.annotations.Nullable;
import org.springframework.transaction.annotation.Transactional;
import org.springframework.web.bind.annotation.*;
import org.springframework.web.server.ResponseStatusException;
import java.util.*;

@RestController
@RequestMapping("/api")
public class ClinicMessagesApi {
    private final JdbcTemplate db;
    private final ClinicSupport support;

    ClinicMessagesApi(JdbcTemplate db, ClinicSupport support) {
        this.db = db;
        this.support = support;
    }

    static final String MESSAGE_VISIBLE = """
        NOT EXISTS (SELECT 1 FROM message_hides h WHERE h.user_id=? AND h.message_id=m.id)
        """;

    static final String PATIENT_PROFILE_JOINS = """
        LEFT JOIN users patient_user ON patient_user.patient_id=p.id AND patient_user.role='PATIENT'
        LEFT JOIN user_profile_pictures picture ON picture.user_id=patient_user.id
        """;

    List<Map<String, Object>> visibleMessages(Map<String, Object> actor, @Nullable Long patientId, boolean ascending) {
        String sql = """
            SELECT m.id,m.patient_id,
                   CASE WHEN m.deleted_at IS NULL THEN m.message ELSE 'This message was deleted.' END AS message,
                   m.sender,m.sender_id,COALESCE(sender_user.name,m.former_sender_name,m.sender) AS sender_name,
                   COALESCE(sender_user.role,m.former_sender_role) AS sender_role,
                   sender_picture.updated_at AS sender_profile_picture_updated_at,
                   m.created_at AT TIME ZONE 'UTC' AS created_at,
                   m.delivered_at,m.seen_at,m.sender_side,m.revision,m.edited_at,m.deleted_at,
                   COALESCE(m.sender_id=?,false) AS owned
            FROM messages m JOIN patients p ON p.id=m.patient_id
            LEFT JOIN users sender_user ON sender_user.id=m.sender_id
            LEFT JOIN user_profile_pictures sender_picture ON sender_picture.user_id=sender_user.id
            WHERE p.archived_at IS NULL AND """ + " " + MESSAGE_VISIBLE;
        var arguments = new ArrayList<Object>(List.of(actor.get("id"), actor.get("id")));
        if (patientId != null) {
            sql += " AND m.patient_id=?";
            arguments.add(patientId);
        }
        return db.queryForList(sql + (ascending ? " ORDER BY m.id" : " ORDER BY m.id DESC"), arguments.toArray());
    }

    @GetMapping("/messages/sync")
    public List<Map<String, Object>> syncMessages(@RequestParam(name = "patient_id", required = false) Long patientId,
            HttpServletRequest request) {
        var a = support.actor(request);
        support.access("messages", a, false);
        long conversationPatientId;
        if (support.patient(a)) {
            conversationPatientId = support.id(a.get("patient_id"));
        } else if (patientId == null) {
            throw support.bad("Select a patient conversation.");
        } else {
            conversationPatientId = patientId;
        }
        return visibleMessages(a, conversationPatientId, true);
    }

    @GetMapping("/messages/workspace")
    @Transactional(readOnly = true, isolation = org.springframework.transaction.annotation.Isolation.REPEATABLE_READ)
    public Map<String, Object> messageWorkspace(@RequestParam(name = "patient_id", required = false) Long patientId,
            HttpServletRequest request) {
        var a = support.actor(request);
        support.access("messages", a, false);
        boolean patientWorkspace = support.patient(a);
        if (patientWorkspace) patientId = support.id(a.get("patient_id"));
        else support.access("patients", a, false);
        String sql = """
            SELECT p.id,p.name,latest.id AS last_message_id,latest.preview,latest.sent_at,
                   unread.unread_count,patient_user.id AS profile_user_id, picture.updated_at AS profile_picture_updated_at
            FROM patients p
            """ + PATIENT_PROFILE_JOINS + """
            LEFT JOIN LATERAL (
                SELECT m.id,CASE WHEN m.deleted_at IS NULL THEN LEFT(m.message,120)
                                 ELSE 'This message was deleted.' END AS preview,
                       m.created_at AT TIME ZONE 'UTC' AS sent_at
                FROM messages m
                WHERE m.patient_id=p.id AND """ + " " + MESSAGE_VISIBLE + """
                ORDER BY m.id DESC LIMIT 1
            ) latest ON true
            CROSS JOIN LATERAL (
                SELECT COUNT(*) AS unread_count FROM messages m
                WHERE m.patient_id=p.id AND m.seen_at IS NULL AND m.deleted_at IS NULL
                  AND m.sender_side=? AND """ + " " + MESSAGE_VISIBLE + """
            ) unread
            WHERE p.archived_at IS NULL
            """;
        var args = new ArrayList<Object>(List.of(a.get("id"), patientWorkspace ? "CLINIC" : "PATIENT", a.get("id")));
        if (patientWorkspace) {
            sql += " AND p.id=?";
            args.add(patientId);
        }
        var recipients = db.queryForList(sql + " ORDER BY lower(p.name),p.id", args.toArray());
        String pending = """
            SELECT m.id FROM messages m JOIN patients p ON p.id=m.patient_id
            WHERE p.archived_at IS NULL AND m.delivered_at IS NULL AND m.deleted_at IS NULL
              AND m.sender_side=? AND """ + " " + MESSAGE_VISIBLE
            + (patientWorkspace ? " AND m.patient_id=?" : "") + " ORDER BY m.id LIMIT 100";
        var pendingArgs = new ArrayList<Object>(List.of(patientWorkspace ? "CLINIC" : "PATIENT", a.get("id")));
        if (patientWorkspace) pendingArgs.add(patientId);
        return Map.of("patients", recipients, "messages", patientId == null ? List.of() : visibleMessages(a, patientId, true),
            "pending_delivery_ids", db.queryForList(pending, Long.class, pendingArgs.toArray()));
    }

    @PutMapping("/messages/{messageId}")
    @Transactional
    public Map<String, Object> editMessage(@PathVariable long messageId, @RequestBody Map<String, Object> body,
            HttpServletRequest request) {
        var a = support.actor(request);
        support.access("messages", a, true);
        if (!(body.get("message") instanceof String supplied) || supplied.isBlank()) throw support.bad("Enter a message.");
        if (!(body.get("revision") instanceof Integer revision) || revision < 0) throw support.bad("A message revision is required.");
        String text = supplied.strip();
        var current = messageForChange(messageId, a);
        requireMessageOwner(current, a);
        if (current.get("deleted_at") != null || !revision.equals(current.get("revision"))) {
            throw new ResponseStatusException(HttpStatus.CONFLICT, "This message changed. Close the editor and try again.");
        }
        if (text.equals(current.get("message"))) return Map.of("revision", revision);
        db.update("""
            INSERT INTO message_revisions(message_id,revision,previous_message,editor_id) VALUES (?,?,?,?)
            """, messageId, revision, current.get("message"), a.get("id"));
        var updated = support.row("""
            UPDATE messages SET message=?, edited_at=clock_timestamp(), revision=revision+1 WHERE id=?
            RETURNING revision,edited_at
            """, text, messageId);
        support.log(a, "EDIT_MESSAGE", "messages", messageId, null, Map.of("revision", revision + 1));
        return updated;
    }

    @DeleteMapping("/messages/{messageId}")
    @Transactional
    public Map<String, Boolean> removeMessage(@PathVariable long messageId, @RequestParam String scope,
            HttpServletRequest request) {
        var a = support.actor(request);
        support.access("messages", a, true);
        if (!Set.of("me", "everyone").contains(scope)) throw support.bad("Select a deletion scope.");
        var message = messageForChange(messageId, a);
        if ("me".equals(scope)) {
            if (db.update("INSERT INTO message_hides(user_id,message_id) VALUES (?,?) ON CONFLICT DO NOTHING",
                    a.get("id"), messageId) > 0) {
                support.log(a, "HIDE_MESSAGE", "messages", messageId, null, null);
            }
        } else {
            requireMessageOwner(message, a);
            if (db.update("UPDATE messages SET deleted_at=clock_timestamp(),deleted_by=? WHERE id=? AND deleted_at IS NULL",
                    a.get("id"), messageId) > 0) {
                support.log(a, "DELETE_MESSAGE_FOR_EVERYONE", "messages", messageId, null, null);
            }
        }
        return Map.of("ok", true);
    }

    @DeleteMapping("/messages/conversations/{patientId}")
    @Transactional
    public Map<String, Boolean> removeConversation(@PathVariable long patientId, HttpServletRequest request) {
        var a = support.actor(request);
        support.access("messages", a, true);
        requireConversationAccess(a, patientId);
        int hidden = db.update("""
            INSERT INTO message_hides(user_id,message_id)
            SELECT ?,m.id FROM messages m
            WHERE m.patient_id=? ORDER BY m.id
            ON CONFLICT DO NOTHING
            """, a.get("id"), patientId);
        if (hidden > 0) support.log(a, "HIDE_CONVERSATION", "messages", null, null, Map.of("patient_id", patientId, "hidden", hidden));
        return Map.of("ok", true);
    }

    private Map<String, Object> messageForChange(long messageId, Map<String, Object> a) {
        return support.row("""
            SELECT m.sender_id,m.message,m.revision,m.deleted_at
            FROM messages m JOIN patients p ON p.id=m.patient_id
            WHERE m.id=? AND p.archived_at IS NULL
            """ + (support.patient(a) ? " AND m.patient_id=?" : "") + " FOR KEY SHARE OF p FOR NO KEY UPDATE OF m",
            support.patient(a) ? new Object[]{messageId, a.get("patient_id")} : new Object[]{messageId});
    }

    private void requireConversationAccess(Map<String, Object> a, long patientId) {
        if (support.patient(a) && support.id(a.get("patient_id")) != patientId) throw support.denied();
        support.requireActivePatient(patientId);
    }

    private void requireMessageOwner(Map<String, Object> message, Map<String, Object> a) {
        if (message.get("sender_id") == null || support.id(message.get("sender_id")) != support.id(a.get("id"))) throw support.denied();
    }

    @PostMapping("/messages/delivered")
    @Transactional
    public Map<String, Integer> markMessagesDelivered(@RequestBody Map<String, Object> body,
            HttpServletRequest request) {
        return acknowledgeMessages(body, request, false);
    }

    @PostMapping("/messages/seen")
    @Transactional
    public Map<String, Integer> markMessagesSeen(@RequestBody Map<String, Object> body,
            HttpServletRequest request) {
        return acknowledgeMessages(body, request, true);
    }

    private Map<String, Integer> acknowledgeMessages(Map<String, Object> body,
            HttpServletRequest request, boolean seen) {
        var a = support.actor(request);
        support.access("messages", a, false);
        Object rawIds = body.get("message_ids");
        if (!(rawIds instanceof List<?> suppliedIds) || suppliedIds.size() > 100) {
            throw support.bad("Provide up to 100 message IDs.");
        }
        var messageIds = suppliedIds.stream().map(support::id).distinct().toList();
        if (messageIds.isEmpty()) return Map.of("updated", 0);

        String placeholders = String.join(",", Collections.nCopies(messageIds.size(), "?"));
        String statusUpdate = seen
            ? "SET delivered_at=COALESCE(m.delivered_at,CURRENT_TIMESTAMP),seen_at=COALESCE(m.seen_at,CURRENT_TIMESTAMP) "
            : "SET delivered_at=COALESCE(m.delivered_at,CURRENT_TIMESTAMP) ";
        String recipientSide = support.patient(a) ? "CLINIC" : "PATIENT";
        String patientConstraint = support.patient(a) ? " AND m.patient_id=?" : "";
        String unacknowledged = seen
            ? " AND (m.delivered_at IS NULL OR m.seen_at IS NULL)"
            : " AND m.delivered_at IS NULL";
        String sql = "UPDATE messages m " + statusUpdate
            + "WHERE m.id IN (" + placeholders + ") "
            + "AND m.sender_side=? AND m.deleted_at IS NULL "
            + "AND EXISTS (SELECT 1 FROM patients p WHERE p.id=m.patient_id AND p.archived_at IS NULL) AND "
            + MESSAGE_VISIBLE + patientConstraint + unacknowledged;
        var arguments = new ArrayList<Object>(messageIds);
        arguments.add(recipientSide);
        arguments.add(a.get("id"));
        if (support.patient(a)) arguments.add(a.get("patient_id"));
        return Map.of("updated", db.update(sql, arguments.toArray()));
    }
}
