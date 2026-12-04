package ph.spinemotion;

import jakarta.servlet.http.*;
import org.slf4j.LoggerFactory;
import org.springframework.http.*;
import org.springframework.jdbc.core.*;
import org.springframework.security.web.csrf.CsrfToken;
import org.springframework.transaction.annotation.Transactional;
import org.springframework.web.bind.annotation.*;
import java.util.*;

@RestController
@RequestMapping("/api")
public class ClinicSystemApi {
    private final JdbcTemplate db;
    private final ClinicSupport support;

    ClinicSystemApi(JdbcTemplate db, ClinicSupport support) {
        this.db = db;
        this.support = support;
    }

    // Public readiness check: no patient information or connection details are returned.
    @GetMapping("/health")
    public ResponseEntity<Map<String, Object>> health() {
        boolean database = false;
        boolean schema = false;
        try {
            database = Integer.valueOf(1).equals(db.queryForObject("SELECT 1", Integer.class));
            if (database) {
                var tables = List.of("users", "patients", "services", "appointments", "notes",
                    "exercises", "programs", "messages", "bills", "payments", "income", "expenses",
                    "categories", "recurring", "reminders", "alerts", "audit_log", "staff_permissions",
                    "expense_receipts", "user_profile_pictures", "appointment_reminder_deliveries",
                    "note_amendments", "message_hides", "message_revisions");
                schema = Boolean.TRUE.equals(db.queryForObject(
                    "SELECT current_schema() = 'spine_motion' AND to_regnamespace('spine_motion') IS NOT NULL",
                    Boolean.class));
                for (String table : tables) {
                    if (!schema) break;
                    schema = Boolean.TRUE.equals(db.queryForObject(
                        "SELECT to_regclass(?) IS NOT NULL AND has_table_privilege(to_regclass(?), 'SELECT')",
                        Boolean.class, "spine_motion." + table, "spine_motion." + table));
                }
            }
        } catch (org.springframework.dao.DataAccessException ex) {
            schema = false;
            LoggerFactory.getLogger(ClinicSystemApi.class).warn("Readiness query failed: {}", ex.getClass().getSimpleName());
        }
        boolean ready = database && schema;
        return ResponseEntity.status(ready ? HttpStatus.OK : HttpStatus.SERVICE_UNAVAILABLE)
            .body(Map.of("backend", true, "database", database, "schema", schema, "ready", ready));
    }

    @GetMapping("/csrf")
    public Map<String, String> csrf(CsrfToken token) {
        return Map.<String, String>of("token", token.getToken());
    }

    @GetMapping("/permissions/staff")
    public Map<String, String> getStaffPermissions(HttpServletRequest request) {
        if (!support.owner(support.actor(request))) throw support.denied();
        return support.staffPermissions();
    }

    @PutMapping("/permissions/staff")
    @Transactional
    public Map<String, String> saveStaffPermissions(@RequestBody Map<String, String> proposed,
                                                    HttpServletRequest request) {
        var currentUser = support.actor(request);
        if (!support.owner(currentUser)) throw support.denied();
        // Accept the old field from a previously opened permissions form without changing its stored value.
        proposed = new TreeMap<>(proposed);
        proposed.remove(ClinicSupport.PATIENT_DELETE_PERMISSION);
        var previous = support.staffPermissions();
        if (!proposed.keySet().equals(previous.keySet())) throw support.bad("Supply all staff module permissions");
        for (var entry : proposed.entrySet()) {
            if (entry.getValue() == null || !Set.of("none", "view", "edit").contains(entry.getValue())) {
                throw support.bad("Invalid permission for " + entry.getKey());
            }
            // Require explicitly permitted reference records; never grant access silently.
            if (!"none".equals(entry.getValue())) {
                for (var field : support.fields(entry.getKey())) {
                    if ("ref".equals(field.get("type")) &&
                        "none".equals(proposed.get(field.get("ref").toString()))) {
                        throw support.bad(entry.getKey() + " requires view access to " + field.get("ref"));
                    }
                }
            }
        }
        for (var entry : proposed.entrySet()) {
            db.update("UPDATE staff_permissions SET access_level=? WHERE module=?", entry.getValue(), entry.getKey());
        }
        support.log(currentUser, "UPDATE_PERMISSIONS", "staff_permissions", null, previous, proposed);
        return support.staffPermissions();
    }

    @GetMapping("/audit")
    public List<Map<String, Object>> audit(HttpServletRequest r) {
        var a = support.actor(r);
        if (!support.owner(a)) throw support.denied();
        return db.queryForList("SELECT id,actor,action,record_type,record_id,old_value::text AS old_value,new_value::text AS new_value,created_at FROM audit_log ORDER BY id DESC LIMIT 1000");
    }
}
