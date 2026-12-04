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
public class ClinicPatientsApi {
    private final JdbcTemplate db;
    private final ClinicSupport support;

    ClinicPatientsApi(JdbcTemplate db, ClinicSupport support) {
        this.db = db;
        this.support = support;
    }

    @GetMapping("/records/patients/archived-references")
    public List<Map<String, Object>> archivedPatientReferences(HttpServletRequest request) {
        var a = support.actor(request);
        if (support.patient(a)) throw support.denied();
        support.access("patients", a, false);
        return db.queryForList("SELECT id,name,archived_at FROM patients WHERE archived_at IS NOT NULL ORDER BY id DESC");
    }

    @GetMapping("/records/patients/{patientId}/removal-preview")
    @Transactional(readOnly = true)
    public Map<String, String> previewPatientRemoval(@PathVariable long patientId, HttpServletRequest request) {
        var a = support.actor(request);
        if (support.patient(a)) throw support.denied();
        support.access("patients", a, false);
        var record = support.row("SELECT * FROM \"patients\" WHERE id=?", patientId);
        var accounts = db.queryForList("SELECT id,role FROM users WHERE patient_id=?", patientId);
        return Map.of("action", patientRemovalAction(patientId, record, accounts));
    }

    String patientRemovalAction(long patientId, Map<String, Object> patientRecord, List<Map<String, @Nullable Object>> accounts) {
        // Bills retain payment history and appointments retain reminder deliveries.
        if (patientRecord.get("archived_at") != null
            || support.counted("SELECT COUNT(*) FROM messages WHERE patient_id=?", patientId) > 0
            || support.counted("SELECT COUNT(*) FROM appointments WHERE patient_id=?", patientId) > 0
            || support.counted("SELECT COUNT(*) FROM notes WHERE patient_id=?", patientId) > 0
            || support.counted("SELECT COUNT(*) FROM programs WHERE patient_id=?", patientId) > 0
            || support.counted("SELECT COUNT(*) FROM bills WHERE patient_id=?", patientId) > 0
            || accounts.stream().anyMatch(account -> !"PATIENT".equals(account.get("role")))) {
            return "archive";
        }
        return "delete";
    }

    Map<String, Boolean> deletePatient(long patientId, Map<String, Object> actor, @Nullable String expectedAction) {
        var patientRecord = support.row("SELECT * FROM \"patients\" WHERE id=? FOR UPDATE", patientId);
        var accounts = db.queryForList("SELECT id,role FROM users WHERE patient_id=? FOR UPDATE", patientId);
        String action = patientRemovalAction(patientId, patientRecord, accounts);
        if (expectedAction != null && !action.equals(expectedAction)) {
            throw new ResponseStatusException(HttpStatus.CONFLICT, "Patient history changed. Open the confirmation again to review the current action.");
        }
        if ("archive".equals(action)) {
            return patientRecord.get("archived_at") != null ? Map.of("ok", true, "archived", true) : archivePatient(patientId, actor);
        }
        for (var account : accounts) {
            long accountId = support.id(account.get("id"));
            if (db.update("DELETE FROM users WHERE id=? AND patient_id=? AND role='PATIENT'", accountId, patientId) != 1) {
                throw new ResponseStatusException(HttpStatus.CONFLICT, "The linked patient account changed. Refresh and retry.");
            }
            support.log(actor, "DELETE_PATIENT_ACCOUNT", "users", accountId,
                Map.of("patient_id", patientId, "actor_id", actor.get("id")), null);
        }
        support.deleteRecord("patients", patientId, "patient");
        support.log(actor, "DELETE", "patients", patientId,
            Map.of("patient_id", patientId, "actor_id", actor.get("id")), null);
        return Map.of("ok", true);
    }

    private Map<String, Boolean> archivePatient(long patientId, Map<String, Object> actor) {
        if (db.update("UPDATE patients SET archived_at=CURRENT_TIMESTAMP WHERE id=? AND archived_at IS NULL", patientId) != 1) {
            throw new ResponseStatusException(HttpStatus.CONFLICT, "The patient record changed. Refresh and retry.");
        }
        support.log(actor, "ARCHIVE", "patients", patientId, null,
            Map.of("patient_id", patientId, "actor_id", actor.get("id")));
        return Map.of("ok", true, "archived", true);
    }
}
