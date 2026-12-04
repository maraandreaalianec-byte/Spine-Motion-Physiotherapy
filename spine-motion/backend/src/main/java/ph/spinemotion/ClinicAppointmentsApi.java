package ph.spinemotion;

import jakarta.servlet.http.*;
import org.springframework.http.*;
import org.springframework.jdbc.core.*;
import org.springframework.transaction.annotation.Transactional;
import org.springframework.web.bind.annotation.*;
import org.springframework.web.server.ResponseStatusException;
import java.util.*;
import java.math.BigDecimal;
import java.time.*;

@RestController
@RequestMapping("/api")
public class ClinicAppointmentsApi {
    private final JdbcTemplate db;
    private final ClinicSupport support;
    private final ClinicRecordQueries queries;

    ClinicAppointmentsApi(JdbcTemplate db, ClinicSupport support, ClinicRecordQueries queries) {
        this.db = db;
        this.support = support;
        this.queries = queries;
    }

    @GetMapping("/appointments/sync")
    public List<Map<String, Object>> syncPatientAppointments(HttpServletRequest request) {
        var a = support.actor(request);
        if (!support.patient(a)) throw support.denied();
        return queries.list("appointments", a);
    }

    @GetMapping("/appointments/{appointmentId}")
    Map<String, Object> patientAppointment(@PathVariable long appointmentId, HttpServletRequest request) {
        var a = support.actor(request);
        if (!support.patient(a) || a.get("patient_id") == null) throw support.denied();
        return support.row(queries.select("appointments") + """
            WHERE a.id=? AND a.patient_id=?
              AND EXISTS (SELECT 1 FROM patients p WHERE p.id=a.patient_id AND p.archived_at IS NULL)
            """, appointmentId, a.get("patient_id"));
    }

    void validateClinicAppointmentTime(Object dateValue, Object timeValue) {
        LocalDate date = LocalDate.parse(String.valueOf(dateValue));
        LocalTime time = LocalTime.parse(String.valueOf(timeValue));
        DayOfWeek day = date.atStartOfDay(ClinicSupport.CLINIC_TIME_ZONE).getDayOfWeek();
        if (day == DayOfWeek.SUNDAY) throw support.bad("Clinic is closed on Sundays.");

        int openingMinute = day == DayOfWeek.SATURDAY ? 9 * 60 : 18 * 60;
        int closingMinute = day == DayOfWeek.SATURDAY ? 18 * 60 : 20 * 60;
        int appointmentMinute = time.getHour() * 60 + time.getMinute();
        if (appointmentMinute < openingMinute || appointmentMinute >= closingMinute
            || time.getMinute() % 30 != 0 || time.getSecond() != 0 || time.getNano() != 0) {
            throw support.bad("Choose an appointment time during clinic hours at a 30-minute interval.");
        }
    }

    void validateMeetingLink(Object value) {
        if (value == null || value.toString().isBlank()) return;
        try {
            var uri = new java.net.URI(value.toString().trim());
            if (!"https".equalsIgnoreCase(uri.getScheme()) || uri.getHost() == null
                || uri.getRawUserInfo() != null || uri.getPort() > 65535) {
                throw support.bad("Meeting link must be a valid HTTPS URL without embedded credentials.");
            }
        } catch (java.net.URISyntaxException e) {
            throw support.bad("Meeting link must be a valid HTTPS URL without embedded credentials.");
        }
    }

    void checkAppointment(Map<String, Object> b, Long ignore) {
        if (!Set.of("Pending", "Scheduled", "Completed").contains(String.valueOf(b.get("status")))) return;
        // Serialize competing writes even when the slot has no appointment row to lock.
        db.queryForList("SELECT pg_advisory_xact_lock(hashtext('spine_motion.appointments'), "
            + "hashtext(CAST(CAST(? AS date) AS text) || 'T' || CAST(CAST(? AS time) AS text)))",
            b.get("visit_date"), b.get("visit_time"));
        if (support.counted("SELECT COUNT(*) FROM appointments WHERE visit_date=? AND visit_time=? AND status IN('Scheduled','Completed') AND id<>?",
            b.get("visit_date"), b.get("visit_time"), ignore == null ? -1L : ignore) > 0) throw support.bad("The selected time slot is already taken");
    }

    void requireOnlineMeetingLink(Map<String, Object> b) {
        if ("Online".equals(b.get("visit_type")) && "Scheduled".equals(b.get("status")) && (b.get("meeting_link") == null || b.get("meeting_link").toString().isBlank())) throw support.bad("Add the online consultation link");
    }

    void snapshotAppointmentService(Map<String, Object> values, Map<String, Object> submitted) {
        var matches = db.queryForList("SELECT id,name,rate FROM services WHERE id=? AND active AND rate BETWEEN 0 AND 999999999999.99 FOR SHARE", values.get("service_id"));
        if (matches.isEmpty()) throw support.bad("Choose an active service configured in Services and rates.");
        var service = matches.get(0);
        String name = String.valueOf(service.get("name")).trim();
        int duplicateCount = support.counted("SELECT COUNT(*) FROM services WHERE LOWER(BTRIM(name))=LOWER(BTRIM(?))", name);
        if (duplicateCount > 1) {
            throw new ResponseStatusException(HttpStatus.CONFLICT,
                "Duplicate service records exist in Services and rates");
        }
        BigDecimal rate = support.dec(service.get("rate"));
        if (submitted.get("expected_service_rate") != null && rate.compareTo(support.dec(submitted.get("expected_service_rate"))) != 0) {
            throw new ResponseStatusException(HttpStatus.CONFLICT, "The service rate changed. Review the current rate before saving the appointment.");
        }
        values.put("service_name_snapshot", name);
        values.put("service_rate", rate);
    }

    void ensureUniqueServiceName(Map<String, Object> values, Long ignoreId) {
        if (!values.containsKey("name") || values.get("name") == null) return;
        String name = values.get("name").toString();
        if (name.codePoints().noneMatch(Character::isLetterOrDigit) || name.codePoints().anyMatch(Character::isISOControl)) {
            throw support.bad("Enter a valid service name.");
        }
        db.queryForList("SELECT pg_advisory_xact_lock(hashtext('spine_motion.services'), hashtext(LOWER(BTRIM(?))))",
            values.get("name"));
        int count = support.counted(
            "SELECT COUNT(*) FROM services WHERE LOWER(BTRIM(name))=LOWER(BTRIM(?)) AND id<>?",
            values.get("name"), ignoreId == null ? -1L : ignoreId);
        if (count > 0) {
            throw new ResponseStatusException(HttpStatus.CONFLICT,
                "A service with this name already exists");
        }
    }

    @PostMapping("/appointments/{appointmentId}/cancel")
    @Transactional
    public Map<String, Object> cancelPatientAppointment(@PathVariable long appointmentId, HttpServletRequest request) {
        var a = support.actor(request);
        if (!support.patient(a)) throw support.denied();

        var appointment = support.row("SELECT * FROM \"appointments\" WHERE id=? FOR UPDATE", appointmentId);
        if (!Objects.equals(String.valueOf(a.get("patient_id")), String.valueOf(appointment.get("patient_id")))) {
            throw support.denied();
        }
        if (!"Pending".equals(appointment.get("status"))) {
            throw new ResponseStatusException(HttpStatus.CONFLICT, "Only pending appointment requests can be cancelled.");
        }

        String oldReason = Objects.toString(appointment.get("reason"), "").trim();
        String cancellationReason = oldReason.isBlank()
            ? "Cancelled by patient"
            : oldReason + "\nCancelled by patient";
        int updated = db.update("""
            UPDATE appointments SET status='Cancelled',reason=?
            WHERE id=? AND patient_id=? AND status='Pending'
            """, cancellationReason, appointmentId, a.get("patient_id"));
        if (updated != 1) {
            throw new ResponseStatusException(HttpStatus.CONFLICT, "This appointment request is no longer pending.");
        }

        var cancelled = new LinkedHashMap<>(appointment);
        cancelled.put("status", "Cancelled");
        cancelled.put("reason", cancellationReason);
        support.log(a, "CANCEL", "appointments", appointmentId, support.safe(appointment), support.safe(cancelled));
        return Map.of("ok", true, "status", "Cancelled");
    }

    Map<String, Boolean> deleteAppointment(long appointmentId, Map<String, Object> actor) {
        var old = support.row("SELECT * FROM \"appointments\" WHERE id=? FOR UPDATE", appointmentId);
        if (support.counted("SELECT COUNT(*) FROM notes WHERE appointment_id=?", appointmentId) > 0) {
            throw new ResponseStatusException(HttpStatus.CONFLICT, "Cannot delete this appointment because it has treatment notes.");
        }
        if (support.counted("SELECT COUNT(*) FROM bills WHERE appointment_id=?", appointmentId) > 0) {
            throw new ResponseStatusException(HttpStatus.CONFLICT, "Cannot delete this appointment because it has a bill.");
        }
        // The appointment row is locked. An unattempted scheduled job can be
        // removed by the existing foreign key without losing delivery history.
        if (support.counted("""
            SELECT COUNT(*) FROM appointment_reminder_deliveries WHERE appointment_id=?
              AND (channel IS DISTINCT FROM 'In-App' OR status<>'Scheduled' OR attempts>0 OR available_at IS NOT NULL)
            """, appointmentId) > 0) {
            throw new ResponseStatusException(HttpStatus.CONFLICT, "Cannot delete this appointment because it has reminder delivery history.");
        }
        support.deleteRecord("appointments", appointmentId, "appointment");
        support.log(actor, "DELETE", "appointments", appointmentId, support.safe(old), null);
        return Map.of("ok", true);
    }
}
