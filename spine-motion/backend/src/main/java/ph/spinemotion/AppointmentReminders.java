package ph.spinemotion;

import java.util.List;
import java.util.Map;
import java.util.Objects;

import org.slf4j.Logger;
import org.slf4j.LoggerFactory;
import org.springframework.beans.factory.annotation.Value;
import org.springframework.dao.DataAccessException;
import org.springframework.jdbc.core.JdbcTemplate;
import org.springframework.scheduling.annotation.Scheduled;
import org.springframework.stereotype.Component;
import org.springframework.transaction.support.TransactionTemplate;
import org.springframework.web.server.ResponseStatusException;

@Component
class AppointmentReminders {
    private static final Logger logger = LoggerFactory.getLogger(AppointmentReminders.class);
    private final JdbcTemplate db;
    private final TransactionTemplate transactions;
    private final String contact;

    AppointmentReminders(JdbcTemplate db, TransactionTemplate transactions,
                         @Value("${clinic.reminders.contact:}") String contact) {
        this.db = db;
        this.transactions = transactions;
        this.contact = contact.strip();
    }

    @Scheduled(fixedDelayString = "${clinic.reminders.interval:PT1M}")
    void deliverDue() {
        try {
            reconcile();
            // Claim and publish in the same transaction. A restart before commit
            // leaves the notification scheduled and safe to pick up again.
            for (int published = 0; published < 20; published++) {
                if (!Boolean.TRUE.equals(transactions.execute(status -> {
                    var jobs = claim();
                    if (jobs.isEmpty()) return false;
                    var job = jobs.get(0);
                    // Serialize publication for this appointment across workers.
                    db.queryForList("""
                        SELECT pg_advisory_xact_lock(hashtext('spine_motion.reminder_occurrence'),hashtext(CAST(? AS text)))
                        """, job.get("appointment_id"));
                    dispatch(job.get("id"));
                    return true;
                }))) break;
            }
        } catch (DataAccessException error) {
            logger.warn("Appointment reminder database operation failed: {}", error.getClass().getSimpleName());
        }
    }

    private List<Map<String, Object>> claim() {
        return db.queryForList("""
            UPDATE appointment_reminder_deliveries SET status='Processing',updated_at=CURRENT_TIMESTAMP
            WHERE id=(
                SELECT id FROM appointment_reminder_deliveries
                WHERE channel='In-App' AND status='Scheduled' AND due_at<=CURRENT_TIMESTAMP
                ORDER BY due_at,id LIMIT 1 FOR UPDATE SKIP LOCKED
            ) RETURNING id,appointment_id
            """);
    }

    private void reconcile() {
        db.update("""
            UPDATE appointment_reminder_deliveries d SET status='Cancelled',
                detail='Appointment or reminder rule changed.',updated_at=CURRENT_TIMESTAMP
            FROM appointments a,reminders r,patients p
            WHERE d.channel='In-App' AND d.status IN ('Scheduled','Available','Read')
              AND a.id=d.appointment_id AND r.id=d.reminder_id AND p.id=a.patient_id
              AND (a.status NOT IN ('Pending','Scheduled') OR p.archived_at IS NOT NULL OR d.patient_id<>a.patient_id
                OR NOT EXISTS (SELECT 1 FROM users u WHERE u.patient_id=a.patient_id AND u.role='PATIENT' AND u.active)
                OR d.scheduled_for<>((a.visit_date+a.visit_time) AT TIME ZONE 'Asia/Manila')
                OR (d.status='Scheduled' AND (NOT r.active OR d.due_at<>d.scheduled_for-r.minutes_before*INTERVAL '1 minute'
                  OR (r.appointment_specific AND
                    (r.target_appointment_id IS DISTINCT FROM a.id OR r.target_patient_id IS DISTINCT FROM a.patient_id))
                  OR (NOT r.appointment_specific AND EXISTS (SELECT 1 FROM reminders custom
                    WHERE custom.appointment_specific AND custom.active AND custom.channel='In-App'
                      AND custom.target_appointment_id=a.id AND custom.target_patient_id=a.patient_id
                      AND custom.minutes_before=r.minutes_before)))))
            """);
        db.update("""
            UPDATE appointment_reminder_deliveries SET status='Skipped',
                detail='The appointment passed or the reminder is outside the catch-up window.',updated_at=CURRENT_TIMESTAMP
            WHERE channel='In-App' AND status='Scheduled'
              AND (scheduled_for<=CURRENT_TIMESTAMP OR due_at<CURRENT_TIMESTAMP-INTERVAL '2 hours')
            """);
        db.update("""
            WITH general_rules AS (
                SELECT DISTINCT ON (minutes_before) id,minutes_before
                FROM reminders WHERE active AND channel='In-App' AND NOT appointment_specific
                ORDER BY minutes_before,id
            ), targets AS (
                SELECT a.id AS appointment_id,r.id AS reminder_id,r.minutes_before
                FROM appointments a CROSS JOIN general_rules r
                WHERE a.status IN ('Pending','Scheduled') AND a.visit_date>=(CURRENT_TIMESTAMP AT TIME ZONE 'Asia/Manila')::date
                  AND NOT EXISTS (
                    SELECT 1 FROM reminders custom WHERE custom.appointment_specific AND custom.active AND custom.channel='In-App'
                      AND custom.target_appointment_id=a.id AND custom.target_patient_id=a.patient_id
                      AND custom.minutes_before=r.minutes_before
                  )
                UNION ALL
                SELECT a.id,r.id,r.minutes_before FROM reminders r JOIN appointments a
                  ON r.target_appointment_id=a.id AND r.target_patient_id=a.patient_id
                WHERE r.appointment_specific AND r.active AND r.channel='In-App'
            )
            INSERT INTO appointment_reminder_deliveries(appointment_id,reminder_id,patient_id,channel,scheduled_for,due_at,status)
            SELECT a.id,r.reminder_id,a.patient_id,'In-App',visit.starts_at,due.at,'Scheduled'
            FROM targets r JOIN appointments a ON a.id=r.appointment_id JOIN patients p ON p.id=a.patient_id
            CROSS JOIN LATERAL (SELECT (a.visit_date+a.visit_time) AT TIME ZONE 'Asia/Manila' AS starts_at) visit
            CROSS JOIN LATERAL (SELECT visit.starts_at-r.minutes_before*INTERVAL '1 minute' AS at) due
            WHERE a.status IN ('Pending','Scheduled') AND a.visit_date>=(CURRENT_TIMESTAMP AT TIME ZONE 'Asia/Manila')::date
              AND p.archived_at IS NULL AND visit.starts_at>CURRENT_TIMESTAMP AND due.at>=CURRENT_TIMESTAMP-INTERVAL '2 hours'
              AND r.minutes_before BETWEEN 1 AND 10080 AND r.minutes_before=trunc(r.minutes_before)
              AND EXISTS (SELECT 1 FROM users u WHERE u.patient_id=a.patient_id AND u.role='PATIENT' AND u.active)
              AND NOT EXISTS (
                SELECT 1 FROM appointment_reminder_deliveries prior
                WHERE prior.appointment_id=a.id AND prior.scheduled_for=visit.starts_at AND prior.channel='In-App'
                  AND prior.patient_id=a.patient_id AND prior.due_at=due.at AND prior.available_at IS NOT NULL
              )
            ORDER BY a.id,r.reminder_id
            ON CONFLICT (appointment_id,reminder_id,scheduled_for) DO UPDATE
                SET status='Scheduled',patient_id=EXCLUDED.patient_id,due_at=EXCLUDED.due_at,detail=NULL,
                    updated_at=CURRENT_TIMESTAMP
            WHERE appointment_reminder_deliveries.status='Cancelled' AND appointment_reminder_deliveries.attempts=0
            """);
    }

    private void dispatch(Object deliveryId) {
        var rows = db.queryForList("""
            SELECT d.id,r.template,p.name,
                a.status,a.visit_type,a.meeting_link,COALESCE(a.service_name_snapshot,s.name) AS service_name,
                to_char(a.visit_date, 'FMMonth FMDD, YYYY') AS formatted_date,
                to_char(a.visit_date+a.visit_time, 'FMHH12:MI AM') AS formatted_time,
                (a.status IN ('Pending','Scheduled') AND p.archived_at IS NULL AND r.active AND r.channel='In-App'
                  AND EXISTS (SELECT 1 FROM users u
                              WHERE u.patient_id=a.patient_id AND u.role='PATIENT' AND u.active FOR SHARE)
                  AND a.patient_id=d.patient_id AND d.scheduled_for>CURRENT_TIMESTAMP
                  AND d.due_at>=CURRENT_TIMESTAMP-INTERVAL '2 hours'
                  AND d.scheduled_for=((a.visit_date+a.visit_time) AT TIME ZONE 'Asia/Manila')
                  AND (CASE WHEN r.appointment_specific THEN
                    r.target_appointment_id=a.id AND r.target_patient_id=a.patient_id
                    ELSE NOT EXISTS (SELECT 1 FROM reminders custom
                      WHERE custom.appointment_specific AND custom.active AND custom.channel='In-App'
                        AND custom.target_appointment_id=a.id AND custom.target_patient_id=a.patient_id
                        AND custom.minutes_before=r.minutes_before) END)
                  AND NOT EXISTS (SELECT 1 FROM appointment_reminder_deliveries prior
                    WHERE prior.id<>d.id AND prior.appointment_id=a.id AND prior.patient_id=a.patient_id
                      AND prior.channel='In-App' AND prior.scheduled_for=d.scheduled_for
                      AND prior.due_at=d.due_at AND prior.available_at IS NOT NULL)
                  AND d.due_at=d.scheduled_for-r.minutes_before*INTERVAL '1 minute') AS eligible
            FROM appointment_reminder_deliveries d
            JOIN reminders r ON r.id=d.reminder_id JOIN appointments a ON a.id=d.appointment_id
            JOIN patients p ON p.id=a.patient_id JOIN services s ON s.id=a.service_id
            WHERE d.id=? AND d.channel='In-App' AND d.status='Processing'
            FOR SHARE OF a,r,p
            """, deliveryId);
        if (rows.isEmpty()) {
            stop(deliveryId, "Cancelled", "The appointment or reminder rule is no longer eligible.");
            return;
        }
        var row = rows.get(0);
        if (!Boolean.TRUE.equals(row.get("eligible"))) {
            stop(deliveryId, "Cancelled", "The appointment or reminder rule is no longer eligible.");
            return;
        }
        publish(row);
    }

    private void publish(Map<String, Object> row) {
        Object id = row.get("id");
        String template = text(row, "template");
        String body;
        try {
            body = ReminderTemplates.renderNotification(template, ReminderTemplates.appointmentValues(row, contact));
            if (body.isBlank()) throw ReminderTemplates.bad("The rendered reminder is blank.");
        } catch (ResponseStatusException error) {
            stop(id, "Failed", "The notification template contains invalid or missing information.");
            return;
        }
        int published = db.update("""
            UPDATE appointment_reminder_deliveries
            SET status='Available',notification_body=?,notification_template=?,available_at=CURRENT_TIMESTAMP,
                attempted_at=CURRENT_TIMESTAMP,updated_at=CURRENT_TIMESTAMP,attempts=1
            WHERE id=? AND status='Processing'
            """, body, template, id);
        if (published == 1) {
            db.update("""
                INSERT INTO audit_log(actor,action,record_type,record_id)
                VALUES ('system','PUBLISH_APPOINTMENT_REMINDER','appointment_reminder_deliveries',?)
                """, id);
        }
    }

    private void stop(Object id, String state, String reason) {
        db.update("""
            UPDATE appointment_reminder_deliveries SET status=?,detail=?,updated_at=CURRENT_TIMESTAMP
            WHERE id=? AND status='Processing'
            """, state, reason, id);
    }

    static String text(Map<String, Object> row, String key) {
        return Objects.toString(row.get(key), "");
    }
}
