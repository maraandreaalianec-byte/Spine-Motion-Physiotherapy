package ph.spinemotion;

import static ph.spinemotion.AppointmentReminders.text;

import java.time.LocalDate;
import java.util.LinkedHashMap;
import java.util.List;
import java.util.Map;

import jakarta.servlet.http.HttpServletRequest;

import org.springframework.http.HttpStatus;
import org.springframework.jdbc.core.JdbcTemplate;
import org.springframework.transaction.annotation.Transactional;
import org.springframework.beans.factory.annotation.Value;
import org.springframework.web.bind.annotation.*;
import org.springframework.web.server.ResponseStatusException;

@RestController
@RequestMapping("/api/reminders")
class ReminderApi {
    private static final String PATIENT_NOTIFICATIONS = """
        FROM appointment_reminder_deliveries d
        JOIN appointments a ON a.id=d.appointment_id AND a.patient_id=d.patient_id
        JOIN patients p ON p.id=d.patient_id
        JOIN services s ON s.id=a.service_id
        WHERE d.patient_id=? AND d.channel='In-App' AND d.status IN ('Available','Read')
          AND p.archived_at IS NULL AND a.status IN ('Pending','Scheduled') AND d.scheduled_for>CURRENT_TIMESTAMP
          AND d.scheduled_for=(a.visit_date+a.visit_time) AT TIME ZONE 'Asia/Manila'
        """;
    static final String ACTIVE_RECIPIENT = """
        EXISTS (SELECT 1 FROM users u WHERE u.patient_id=p.id AND u.role='PATIENT' AND u.active)
        """;
    static final String ELIGIBLE_APPOINTMENT = """
        a.status IN ('Pending','Scheduled') AND (a.visit_date+a.visit_time) AT TIME ZONE 'Asia/Manila' > CURRENT_TIMESTAMP
        """;
    private final ClinicSupport support;
    private final JdbcTemplate db;
    private final String contact;

    ReminderApi(ClinicSupport support, JdbcTemplate db, @Value("${clinic.reminders.contact:}") String contact) {
        this.support = support;
        this.db = db;
        this.contact = contact.strip();
    }

    @GetMapping("/workspace")
    Map<String, Object> workspace(HttpServletRequest request) {
        check(request, false);
        var totals = db.queryForMap("""
            SELECT (SELECT COUNT(*) FROM reminders WHERE active AND channel='In-App') AS active,
                COUNT(*) FILTER (WHERE (available_at AT TIME ZONE 'Asia/Manila')::date
                    = (CURRENT_TIMESTAMP AT TIME ZONE 'Asia/Manila')::date) AS notifications_today,
                COUNT(*) FILTER (WHERE status='Failed') AS failed
            FROM appointment_reminder_deliveries WHERE channel='In-App'
            """);
        return Map.of("rules", db.queryForList("""
            SELECT r.id,r.minutes_before,r.template,r.active,r.appointment_specific,
                r.target_patient_id,r.target_appointment_id,p.name AS patient_name
            FROM reminders r LEFT JOIN patients p ON p.id=r.target_patient_id
            WHERE r.channel='In-App' ORDER BY r.minutes_before DESC,r.id
            """), "totals", totals,
            "defaults", Map.of("in_app", ReminderTemplates.IN_APP, "clinic_contact", contact));
    }

    @GetMapping("/patients")
    List<Map<String, Object>> patientChoices(HttpServletRequest request) {
        check(request, true);
        return db.queryForList("""
            SELECT id,name FROM patients WHERE archived_at IS NULL ORDER BY name,id
            """);
    }

    @GetMapping("/patients/{id}/appointments")
    Map<String, Object> appointmentChoices(@PathVariable long id, @RequestParam(required=false) Long rule,
                                           HttpServletRequest request) {
        check(request, rule == null);
        Long appointment = null;
        if (rule != null) {
            var target = db.queryForList("""
                SELECT target_appointment_id FROM reminders
                WHERE id=? AND channel='In-App' AND appointment_specific AND target_patient_id=?
                """, rule, id);
            if (target.isEmpty()) throw new ResponseStatusException(HttpStatus.NOT_FOUND, "Reminder rule not found.");
            appointment = (Long) target.get(0).get("target_appointment_id");
        }
        var patients = db.queryForList("SELECT p.id,p.name," + ACTIVE_RECIPIENT + """
            AS has_recipient FROM patients p WHERE p.id=? AND p.archived_at IS NULL
            """, id);
        if (patients.isEmpty()) throw new ResponseStatusException(HttpStatus.NOT_FOUND, "Active patient record not found.");
        var selected = patients.get(0);
        var rows = Boolean.TRUE.equals(selected.get("has_recipient")) && (rule == null || appointment != null) ? db.queryForList("""
            SELECT a.id,a.status,a.visit_type,a.meeting_link,COALESCE(a.service_name_snapshot,s.name) AS service_name,
                to_char(a.visit_date,'FMMonth FMDD, YYYY') AS formatted_date,
                to_char(a.visit_date+a.visit_time,'FMHH12:MI AM') AS formatted_time,
                (EXTRACT(EPOCH FROM ((a.visit_date+a.visit_time) AT TIME ZONE 'Asia/Manila'))*1000)::bigint AS starts_at_ms
            FROM appointments a JOIN services s ON s.id=a.service_id
            WHERE a.patient_id=? AND (CAST(? AS bigint) IS NULL OR a.id=?) AND
            """ + ELIGIBLE_APPOINTMENT + " ORDER BY a.visit_date,a.visit_time,a.id", id, appointment, appointment)
            : List.<Map<String, Object>>of();
        var appointments = rows.stream().map(row -> Map.of("id", row.get("id"),
            "starts_at_ms", row.get("starts_at_ms"), "values", ReminderTemplates.appointmentValues(
                withPatientName(row, selected.get("name")), contact))).toList();
        return Map.of("patient", selected, "appointments", appointments);
    }

    private static Map<String, Object> withPatientName(Map<String, Object> row, Object name) {
        var values = new LinkedHashMap<>(row);
        values.put("name", name);
        return values;
    }

    @GetMapping("/deliveries")
    List<Map<String, Object>> deliveries(@RequestParam(required=false) String channel,
            @RequestParam(required=false) String status, @RequestParam(required=false) LocalDate from,
            @RequestParam(required=false) LocalDate to, HttpServletRequest request) {
        check(request, false);
        if (channel != null) ReminderTemplates.channel(channel);
        if (from != null && to != null && from.isAfter(to)) throw ReminderTemplates.bad("Choose a valid date range.");
        return db.queryForList("""
            SELECT d.id,d.appointment_id,d.reminder_id,d.due_at AS scheduled_for,
                d.scheduled_for AS visit_start,d.available_at,d.read_at,d.status,d.detail,
                p.name AS patient_name
            FROM appointment_reminder_deliveries d LEFT JOIN patients p ON p.id=d.patient_id
            WHERE d.channel='In-App'
              AND (CAST(? AS text) IS NULL OR d.status=?)
              AND (CAST(? AS date) IS NULL OR d.due_at >= (CAST(? AS date)::timestamp AT TIME ZONE 'Asia/Manila'))
              AND (CAST(? AS date) IS NULL OR d.due_at < ((CAST(? AS date)+1)::timestamp AT TIME ZONE 'Asia/Manila'))
            ORDER BY d.due_at DESC,d.id DESC LIMIT 250
            """, status, status, from, from, to, to);
    }

    @GetMapping("/notifications")
    Map<String, Object> notifications(HttpServletRequest request) {
        var actor = patient(request);
        var rows = db.queryForList("""
            SELECT d.id,d.appointment_id,d.available_at,d.read_at,d.notification_body,d.notification_template,
                p.name,a.status,a.visit_type,a.meeting_link,COALESCE(a.service_name_snapshot,s.name) AS service_name,
                to_char(a.visit_date,'FMMonth FMDD, YYYY') AS formatted_date,
                to_char(a.visit_date+a.visit_time,'FMHH12:MI AM') AS formatted_time,
                COUNT(*) FILTER (WHERE d.read_at IS NULL) OVER () AS unread_count
            """ + PATIENT_NOTIFICATIONS + " ORDER BY d.available_at DESC,d.id DESC LIMIT 100", actor.get("patient_id"));
        var notifications = rows.stream().map(row -> {
            var notification = new LinkedHashMap<String, Object>();
            for (String key : List.of("id", "appointment_id", "available_at", "read_at", "service_name",
                                      "visit_type", "formatted_date", "formatted_time")) {
                notification.put(key, row.get(key));
            }
            notification.put("message", currentMessage(row));
            return notification;
        }).toList();
        return Map.of("unread_count", rows.isEmpty() ? 0 : rows.get(0).get("unread_count"), "notifications", notifications);
    }

    @PutMapping("/notifications/{id}/read")
    @Transactional
    Map<String, Boolean> markAsRead(@PathVariable long id, HttpServletRequest request) {
        var actor = patient(request);
        var rows = db.queryForList("SELECT d.id " + PATIENT_NOTIFICATIONS + " AND d.id=? FOR SHARE OF a,p",
            actor.get("patient_id"), id);
        if (rows.isEmpty()) throw new ResponseStatusException(HttpStatus.NOT_FOUND, "Notification is no longer available.");
        int updated = db.update("""
            UPDATE appointment_reminder_deliveries
            SET status='Read',read_at=CURRENT_TIMESTAMP,updated_at=CURRENT_TIMESTAMP
            WHERE id=? AND patient_id=? AND channel='In-App' AND status='Available' AND read_at IS NULL
            """, id, actor.get("patient_id"));
        if (updated == 1) support.log(actor, "READ_APPOINTMENT_REMINDER", "appointment_reminder_deliveries", id, null, null);
        return Map.of("ok", true);
    }

    private String currentMessage(Map<String, Object> row) {
        String template = text(row, "notification_template");
        if (template.isBlank()) return text(row, "notification_body");
        try {
            return ReminderTemplates.renderNotification(template, ReminderTemplates.appointmentValues(row, contact));
        } catch (ResponseStatusException error) {
            return "You have an upcoming physiotherapy appointment.";
        }
    }

    private Map<String, Object> patient(HttpServletRequest request) {
        var actor = support.actor(request);
        if (!"PATIENT".equals(actor.get("role")) || actor.get("patient_id") == null) {
            throw new ResponseStatusException(HttpStatus.FORBIDDEN, "Access denied");
        }
        return actor;
    }

    private Map<String, Object> check(HttpServletRequest request, boolean write) {
        var actor = support.actor(request);
        support.access("reminders", actor, write);
        return actor;
    }
}
