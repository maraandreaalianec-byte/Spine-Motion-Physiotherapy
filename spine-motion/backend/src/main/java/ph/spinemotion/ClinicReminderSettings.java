package ph.spinemotion;

import org.springframework.http.*;
import org.springframework.jdbc.core.*;
import org.springframework.web.server.ResponseStatusException;
import java.util.*;
import org.springframework.stereotype.Component;

/** Validation and targeting for in-app reminder settings. */
@Component
class ClinicReminderSettings {
    private final JdbcTemplate db;
    private final ClinicSupport support;

    ClinicReminderSettings(JdbcTemplate db, ClinicSupport support) {
        this.db = db;
        this.support = support;
    }

    void validateReminder(Map<String, Object> values, Map<String, Object> candidate, Long id) {
        if (!(candidate.get("active") instanceof Boolean)) throw support.bad("Choose an active or inactive reminder status.");
        if (id != null && values.size() == 1 && Boolean.FALSE.equals(values.get("active"))) return;
        int minutes = ReminderTemplates.minutes(candidate.get("minutes_before"));
        ReminderTemplates.channel(candidate.get("channel"));
        String template = ReminderTemplates.body(candidate.get("template"));
        ReminderTemplates.renderNotification(template, ReminderTemplates.SAMPLE);
        if (Boolean.TRUE.equals(candidate.get("appointment_specific"))) {
            var target = db.queryForList("""
                SELECT ((a.visit_date+a.visit_time) AT TIME ZONE 'Asia/Manila') - (? * INTERVAL '1 minute')
                    >= CURRENT_TIMESTAMP - INTERVAL '2 hours' AS within_window
                FROM appointments a JOIN patients p ON p.id=a.patient_id
                WHERE a.id=? AND p.id=? AND p.archived_at IS NULL AND
                """ + ReminderApi.ACTIVE_RECIPIENT + " AND " + ReminderApi.ELIGIBLE_APPOINTMENT + " FOR SHARE OF a,p",
                minutes, candidate.get("target_appointment_id"), candidate.get("target_patient_id"));
            if (target.isEmpty()) throw support.bad("Select an eligible upcoming appointment for this patient with an active Patient account.");
            if (!Boolean.TRUE.equals(target.get(0).get("within_window"))) {
                throw support.bad("This reminder time is outside the two-hour catch-up window. Choose a shorter interval.");
            }
        } else if (Boolean.TRUE.equals(candidate.get("active"))) {
            db.queryForList("SELECT pg_advisory_xact_lock(hashtext('spine_motion.reminder_rules'))");
            if (support.counted("""
                SELECT COUNT(*) FROM reminders WHERE active AND channel='In-App'
                  AND NOT appointment_specific AND minutes_before=? AND id<>?
                """,
                minutes, id == null ? -1L : id) > 0) {
                throw new ResponseStatusException(HttpStatus.CONFLICT, "An active reminder already uses this timing.");
            }
        }
    }

    void reminderTarget(Map<String, Object> input, Map<String, Object> values, Map<String, Object> old) {
        if (!input.containsKey("target_patient_id") && !input.containsKey("target_appointment_id")) return;
        if (old != null && !Boolean.TRUE.equals(old.get("appointment_specific"))) {
            throw support.bad("A clinic-wide rule must remain clinic-wide.");
        }
        long patientId = support.id(input.get("target_patient_id"));
        long appointmentId = support.id(input.get("target_appointment_id"));
        if (patientId < 1 || appointmentId < 1) throw support.bad("Select a patient and an appointment.");
        values.put("appointment_specific", true);
        values.put("target_patient_id", patientId);
        values.put("target_appointment_id", appointmentId);
    }

    ResponseStatusException duplicateTargetReminder() {
        return new ResponseStatusException(HttpStatus.CONFLICT, "A reminder for this appointment already uses this timing.");
    }
}
