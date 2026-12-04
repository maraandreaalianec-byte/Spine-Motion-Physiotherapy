package ph.spinemotion;

import org.springframework.http.HttpStatus;
import org.springframework.jdbc.core.JdbcTemplate;
import org.springframework.stereotype.Component;
import org.springframework.web.server.ResponseStatusException;
import org.jspecify.annotations.Nullable;

import java.time.LocalDate;
import java.time.LocalDateTime;
import java.time.LocalTime;
import java.time.ZoneId;
import java.time.format.DateTimeParseException;
import java.util.List;
import java.util.Map;
import java.util.Objects;

/** JDBC operations for treatment notes. Mutations run in the API's transaction. */
@Component
final class TreatmentNotes {
    private static final ZoneId MANILA = ZoneId.of("Asia/Manila");
    private static final String SELECT_NOTE = """
        SELECT n.id,n.patient_id,n.appointment_id,to_char(n.session_date,'YYYY-MM-DD') AS session_date,
               n.diagnosis,n.subjective,n.objective,n.assessment,n.treatment_performed,n.plan,
               to_char(n.next_session_date,'YYYY-MM-DD') AS next_session_date,n.program_id,
               n.status,COALESCE(n.recorded_by,n.former_recorded_by) AS recorded_by,
               n.recorded_by_name,n.patient_summary,n.share_with_patient,
               n.created_at AT TIME ZONE 'UTC' AS created_at,n.updated_at,n.finalized_at,p.name AS patient_name,
               COALESCE(n.appointment_time,a.visit_time)::text AS visit_time,
               COALESCE(n.appointment_type,a.visit_type) AS visit_type,
               COALESCE(n.service_name,a.service_name_snapshot,s.name) AS appointment_service,
               program.name AS program_name,
               COALESCE(program.custom_exercise_name, pe.name) AS program_exercise_name,
               program.video_url AS program_video_url
        FROM notes n JOIN patients p ON p.id=n.patient_id
        LEFT JOIN appointments a ON a.id=n.appointment_id AND a.patient_id=n.patient_id
        LEFT JOIN services s ON s.id=a.service_id
        LEFT JOIN programs program ON program.id=n.program_id AND program.patient_id=n.patient_id
        LEFT JOIN exercises pe ON pe.id=program.exercise_id
        """;
    private final JdbcTemplate db;

    TreatmentNotes(JdbcTemplate db) {
        this.db = db;
    }

    List<Map<String, Object>> list(@Nullable Long patientId) {
        String ordering = " ORDER BY n.session_date DESC,n.id DESC";
        return patientId == null
            ? db.queryForList(SELECT_NOTE + ordering)
            : db.queryForList(SELECT_NOTE + " WHERE n.patient_id=?" + ordering, patientId);
    }

    Map<String, Object> detail(long id) {
        var note = requiredRow(db.queryForList(SELECT_NOTE + " WHERE n.id=?", id), "Treatment note not found");
        note.put("amendments", db.queryForList("""
            SELECT id,author_name,reason,documentation,created_at FROM note_amendments WHERE note_id=? ORDER BY id
            """, id));
        return note;
    }

    List<Map<String, Object>> appointmentLinks() {
        return db.queryForList("""
            SELECT DISTINCT ON (n.appointment_id) n.id,n.appointment_id,n.status
            FROM notes n JOIN appointments a ON a.id=n.appointment_id AND a.patient_id=n.patient_id
            ORDER BY n.appointment_id, (COALESCE(n.recorded_by,n.former_recorded_by) IS NOT NULL) DESC, n.id
            """);
    }

    Map<String, Object> options(boolean allowPrograms, @Nullable Long patientId, boolean patientsOnly) {
        var patients = patientId == null || patientsOnly
            ? db.queryForList("SELECT id,name FROM patients WHERE archived_at IS NULL ORDER BY lower(name),name,id")
            : List.of();
        if (patientsOnly) return Map.of("patients", patients);
        return Map.of(
            "patients", patients,
            "appointments", db.queryForList("""
                SELECT a.id,a.patient_id,a.visit_date::text AS visit_date,a.visit_time::text AS visit_time,
                       a.status,a.visit_type,COALESCE(a.service_name_snapshot,s.name) AS service_name,
                       EXISTS (SELECT 1 FROM notes n WHERE n.appointment_id=a.id AND n.patient_id=a.patient_id) AS has_treatment_note
                FROM appointments a JOIN services s ON s.id=a.service_id JOIN patients p ON p.id=a.patient_id
                WHERE a.status IN ('Scheduled','Completed') AND p.archived_at IS NULL
                    AND (CAST(? AS bigint) IS NULL OR a.patient_id=?)
                ORDER BY a.visit_date DESC,a.visit_time DESC,a.id DESC
                """, patientId, patientId),
            "programs", allowPrograms
                ? db.queryForList("""
                    SELECT ep.id,ep.patient_id,ep.name,ep.status,
                           COALESCE(ep.custom_exercise_name, pe.name) AS exercise_name,
                           ep.video_url
                    FROM programs ep
                    JOIN patients p ON p.id=ep.patient_id
                    LEFT JOIN exercises pe ON pe.id=ep.exercise_id
                    WHERE p.archived_at IS NULL AND (CAST(? AS bigint) IS NULL OR ep.patient_id=?)
                    ORDER BY lower(ep.name),ep.name,ep.id
                    """, patientId, patientId) : List.of(),
            "can_select_programs", allowPrograms);
    }

    List<Map<String, Object>> shared(Object patientId) {
        return db.queryForList("""
            SELECT id,to_char(session_date,'YYYY-MM-DD') AS session_date,patient_summary FROM notes
            WHERE patient_id=? AND status='Finalized' AND share_with_patient
            ORDER BY session_date DESC,id DESC
            """, patientId);
    }

    long save(@Nullable Long noteId, Map<String, Object> input, Map<String, Object> actor, boolean historicalImport) {
        return save(noteId, input, actor, historicalImport, false);
    }

    long save(@Nullable Long noteId, Map<String, Object> input, Map<String, Object> actor, boolean historicalImport,
        boolean importDraft) {
        var previous = noteId == null ? Map.<String, Object>of() : lockNote(noteId);
        if (noteId != null) requireDraft(previous);
        long patientId = reference(input.get("patient_id"), "patient");
        Long appointmentId = input.get("appointment_id") == null
            ? null : reference(input.get("appointment_id"), "appointment");
        if (noteId != null && (!Objects.equals(patientId, previous.get("patient_id"))
            || !Objects.equals(appointmentId, previous.get("appointment_id")))) {
            throw bad("A saved draft must remain linked to its original patient and appointment.");
        }
        String status = importDraft ? "Draft" : historicalImport ? "Finalized" : text(input, "status", "Status", true, 10);
        if (!List.of("Draft", "Finalized").contains(status)) throw bad("Choose Draft or Finalized.");
        boolean finalized = status.equals("Finalized");
        boolean share = !historicalImport && Boolean.TRUE.equals(input.get("share_with_patient"));
        String summary = historicalImport ? "" : text(input, "patient_summary", "Patient-facing summary", share, 12000);
        if (appointmentId == null && (!historicalImport || importDraft)) throw bad("Select an appointment.");

        requiredRow(db.queryForList("SELECT id FROM patients WHERE id=? AND archived_at IS NULL FOR KEY SHARE", patientId),
            "Active patient record not found");
        LocalDate sessionDate;
        Map<String, Object> appointment = Map.of();
        if (appointmentId != null) {
            appointment = requiredRow(db.queryForList("""
                SELECT a.patient_id,a.status,a.visit_date,a.visit_time,a.visit_type,
                       COALESCE(a.service_name_snapshot,s.name) AS service_name
                FROM appointments a JOIN services s ON s.id=a.service_id WHERE a.id=? FOR UPDATE OF a
                """, appointmentId), "Appointment not found");
            if (!Objects.equals(patientId, appointment.get("patient_id"))) throw bad("The appointment belongs to a different patient.");
            if (!List.of("Scheduled", "Completed").contains(appointment.get("status"))) {
                throw conflict("Only Scheduled or Completed appointments can have treatment notes.");
            }
            sessionDate = LocalDate.parse(appointment.get("visit_date").toString());
            if (historicalImport && !sessionDate.equals(date(input, "session_date", "Session date"))) {
                throw bad("The imported session date must match the associated appointment.");
            }
            if (importDraft && sessionDate.isAfter(LocalDate.now(MANILA))) throw bad("Enter a session date on or before today.");
            LocalTime time = LocalTime.parse(appointment.get("visit_time").toString());
            if (finalized && (!"Completed".equals(appointment.get("status"))
                || LocalDateTime.of(sessionDate, time).isAfter(LocalDateTime.now(MANILA)))) {
                throw conflict("Finalize only after the session has taken place and the appointment is Completed.");
            }
            if (noteId == null && !db.queryForList("SELECT id FROM notes WHERE appointment_id=? AND patient_id=? LIMIT 1",
                appointmentId, patientId).isEmpty()) {
                throw conflict("A treatment note already exists for this appointment.");
            }
        } else {
            sessionDate = date(input, "session_date", "Session date");
            if (sessionDate == null || sessionDate.isAfter(LocalDate.now(MANILA))) {
                throw bad("Enter a session date on or before today.");
            }
        }
        LocalDate followUp = date(input, "next_session_date", "Next recommended session");
        if (followUp != null && followUp.isBefore(sessionDate)) throw bad("The next recommended session cannot be before the session date.");
        Long programId = null;
        if (input.get("program_id") != null) {
            programId = reference(input.get("program_id"), "exercise program");
            requiredRow(db.queryForList("SELECT id FROM programs WHERE id=? AND patient_id=? FOR SHARE", programId, patientId),
                "The exercise program is not assigned to this patient.");
        } else if (!input.containsKey("program_id") && previous.get("program_id") instanceof Long linkedId) {
            programId = linkedId;
        }
        String diagnosis = text(input, "diagnosis", "Diagnosis / clinical impression", finalized || importDraft, 255);
        String subjective = text(input, "subjective", "Subjective", finalized || importDraft, 12000);
        String objective = text(input, "objective", "Objective", finalized || importDraft, 12000);
        String assessment = text(input, "assessment", "Assessment", finalized || importDraft, 12000);
        String treatment = text(input, "treatment_performed", "Treatment performed", finalized && !historicalImport, 12000);
        String plan = text(input, "plan", "Plan and recommendations", finalized || importDraft, 12000);
        if (noteId == null) {
            return ((Number) requiredRow(db.queryForList("""
                INSERT INTO notes(patient_id,appointment_id,session_date,diagnosis,subjective,objective,assessment,
                    treatment_performed,plan,next_session_date,program_id,patient_summary,share_with_patient,
                    appointment_time,appointment_type,service_name,status,created_at,updated_at,finalized_at,
                    recorded_by,recorded_by_name)
                VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,CURRENT_TIMESTAMP AT TIME ZONE 'UTC',CURRENT_TIMESTAMP,
                    CASE WHEN ? THEN CURRENT_TIMESTAMP ELSE NULL END,?,?)
                RETURNING id
                """, patientId, appointmentId, sessionDate, diagnosis, subjective, objective, assessment, treatment,
                plan, followUp, programId, summary, share, appointment.get("visit_time"), appointment.get("visit_type"),
                appointment.get("service_name"), status, finalized, actor.get("id"), actor.get("name")),
                "Treatment note could not be saved").get("id")).longValue();
        }
        db.update("""
            UPDATE notes SET session_date=?,diagnosis=?,subjective=?,objective=?,assessment=?,treatment_performed=?,
                plan=?,next_session_date=?,program_id=?,patient_summary=?,share_with_patient=?,
                appointment_time=?,appointment_type=?,service_name=?,status=?,updated_at=CURRENT_TIMESTAMP,
                finalized_at=CASE WHEN ? THEN CURRENT_TIMESTAMP ELSE NULL END WHERE id=?
            """, sessionDate, diagnosis, subjective, objective, assessment, treatment, plan, followUp, programId,
            summary, share, appointment.get("visit_time"), appointment.get("visit_type"), appointment.get("service_name"),
            status, finalized, noteId);
        return noteId;
    }

    void deleteDraft(long id) {
        requireDraft(lockNote(id));
        db.update("DELETE FROM notes WHERE id=?", id);
    }

    long amend(long id, Map<String, Object> input, Map<String, Object> actor) {
        if (!"Finalized".equals(lockNote(id).get("status"))) throw conflict("Finalize the note before adding an amendment.");
        String reason = text(input, "reason", "Reason for amendment", true, 2000);
        String documentation = text(input, "documentation", "Amendment", true, 12000);
        long amendmentId = ((Number) requiredRow(db.queryForList("""
            INSERT INTO note_amendments(note_id,author_id,author_name,reason,documentation)
            VALUES (?,?,?,?,?) RETURNING id
            """, id, actor.get("id"), actor.get("name"), reason, documentation),
            "Amendment could not be saved").get("id")).longValue();
        db.update("UPDATE notes SET updated_at=CURRENT_TIMESTAMP WHERE id=?", id);
        return amendmentId;
    }

    private Map<String, Object> lockNote(long id) {
        return requiredRow(db.queryForList("SELECT patient_id,appointment_id,program_id,status FROM notes WHERE id=? FOR UPDATE", id),
            "Treatment note not found");
    }

    private void requireDraft(Map<String, Object> note) {
        if (!"Draft".equals(note.get("status"))) throw conflict("A finalized treatment note can only be amended.");
    }

    private Map<String, Object> requiredRow(List<Map<String, Object>> rows, String error) {
        if (rows.isEmpty()) throw new ResponseStatusException(HttpStatus.NOT_FOUND, error);
        return rows.get(0);
    }

    private long reference(Object value, String label) {
        try {
            long id = Long.parseLong(Objects.toString(value, ""));
            if (id > 0) return id;
        } catch (NumberFormatException ignored) {
            // Report invalid and missing IDs through the same field validation.
        }
        throw bad("Select a valid " + label + ".");
    }

    private @Nullable LocalDate date(Map<String, Object> input, String key, String label) {
        String value = text(input, key, label, false, 10);
        try {
            return value.isEmpty() ? null : LocalDate.parse(value);
        } catch (DateTimeParseException e) {
            throw bad("Enter a valid " + label.toLowerCase(java.util.Locale.ROOT) + ".");
        }
    }

    private String text(Map<String, Object> input, String key, String label, boolean required, int limit) {
        Object value = input.get(key);
        if (value != null && !(value instanceof String)) throw bad("Enter a valid " + label.toLowerCase(java.util.Locale.ROOT) + ".");
        String text = Objects.toString(value, "").strip();
        if (required && text.isEmpty()) throw bad(label + " is required.");
        if (text.length() > limit) throw bad(label + " must be " + limit + " characters or fewer.");
        return text;
    }

    private ResponseStatusException bad(String message) {
        return new ResponseStatusException(HttpStatus.BAD_REQUEST, message);
    }

    private ResponseStatusException conflict(String message) {
        return new ResponseStatusException(HttpStatus.CONFLICT, message);
    }
}
