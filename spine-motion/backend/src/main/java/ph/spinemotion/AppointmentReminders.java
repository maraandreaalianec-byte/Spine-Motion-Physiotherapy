package ph.spinemotion;

import java.util.Objects;

import org.slf4j.Logger;
import org.slf4j.LoggerFactory;
import org.springframework.beans.factory.ObjectProvider;
import org.springframework.beans.factory.annotation.Value;
import org.springframework.dao.DataAccessException;
import org.springframework.jdbc.core.JdbcTemplate;
import org.springframework.mail.MailException;
import org.springframework.mail.SimpleMailMessage;
import org.springframework.mail.javamail.JavaMailSender;
import org.springframework.scheduling.annotation.Scheduled;
import org.springframework.stereotype.Component;
import org.springframework.transaction.support.TransactionTemplate;

@Component
class AppointmentReminders {
    private static final Logger logger = LoggerFactory.getLogger(AppointmentReminders.class);
    private final JdbcTemplate db;
    private final TransactionTemplate transactions;
    private final ObjectProvider<JavaMailSender> mail;
    private final String from;

    AppointmentReminders(JdbcTemplate db, TransactionTemplate transactions, ObjectProvider<JavaMailSender> mail,
                         @Value("${clinic.reminders.from}") String from) {
        this.db = db;
        this.transactions = transactions;
        this.mail = mail;
        this.from = from;
    }

    @Scheduled(fixedDelayString = "${clinic.reminders.interval:PT1M}")
    void deliverDue() {
        var sender = mail.getIfAvailable();
        if (sender == null || from.isBlank()) return;
        try {
            db.update("""
                INSERT INTO appointment_reminder_deliveries(appointment_id,reminder_id,scheduled_for,status)
                SELECT a.id, r.id, visit.start_time, 'Queued'
                FROM appointments a CROSS JOIN reminders r
                CROSS JOIN LATERAL (SELECT (a.visit_date + a.visit_time) AT TIME ZONE 'Asia/Manila' AS start_time) visit
                WHERE a.status='Scheduled' AND r.channel='Email'
                  AND CURRENT_TIMESTAMP < visit.start_time
                  AND CURRENT_TIMESTAMP >= visit.start_time - r.minutes_before * INTERVAL '1 minute'
                ON CONFLICT (appointment_id,reminder_id,scheduled_for) DO NOTHING
                """);
            for (int sent = 0; sent < 20; sent++) {
                if (!Boolean.TRUE.equals(transactions.execute(status -> deliverOne(sender)))) break;
            }
        } catch (DataAccessException error) {
            logger.warn("Appointment reminder database operation failed: {}", error.getClass().getSimpleName());
        }
    }

    private boolean deliverOne(JavaMailSender sender) {
        var rows = db.queryForList("""
            SELECT d.id, r.template, to_char(a.visit_date, 'MM/DD/YYYY') AS visit_date,
              to_char(a.visit_date + a.visit_time, 'FMHH12:MI AM') AS visit_time, p.email,
              (r.channel='Email' AND a.status='Scheduled' AND d.scheduled_for > CURRENT_TIMESTAMP
                AND d.scheduled_for=(a.visit_date + a.visit_time) AT TIME ZONE 'Asia/Manila') AS current_booking
            FROM appointment_reminder_deliveries d
            JOIN reminders r ON r.id=d.reminder_id
            JOIN appointments a ON a.id=d.appointment_id
            JOIN patients p ON p.id=a.patient_id
            WHERE d.status='Queued'
            ORDER BY d.scheduled_for, d.id LIMIT 1 FOR UPDATE OF d, a SKIP LOCKED
            """);
        if (rows.isEmpty()) return false;
        var row = rows.get(0);
        String email = Objects.toString(row.get("email"), "");
        if (!Boolean.TRUE.equals(row.get("current_booking"))) {
            record(row.get("id"), "Skipped", "Appointment changed or has passed");
        } else if (email.isBlank()) {
            record(row.get("id"), "Failed", "Patient email is missing");
        } else {
            var message = new SimpleMailMessage();
            message.setFrom(from);
            message.setTo(email);
            message.setSubject("Spine & Motion appointment reminder");
            message.setText(Objects.toString(row.get("template"), "")
                .replace("{date}", String.valueOf(row.get("visit_date")))
                .replace("{time}", String.valueOf(row.get("visit_time"))));
            try {
                sender.send(message);
                record(row.get("id"), "Sent", null);
            } catch (MailException error) {
                record(row.get("id"), "Failed", "Email delivery failed");
            }
        }
        return true;
    }

    private void record(Object id, String status, String detail) {
        db.update("UPDATE appointment_reminder_deliveries SET status=?, detail=?, attempted_at=CURRENT_TIMESTAMP WHERE id=?",
            status, detail, id);
    }
}
