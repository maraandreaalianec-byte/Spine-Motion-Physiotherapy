package ph.spinemotion;

import static ph.spinemotion.AppointmentReminders.text;

import java.math.BigDecimal;
import java.net.URI;
import java.util.Map;
import java.util.Objects;
import java.util.Set;
import java.util.regex.Pattern;

import org.springframework.http.HttpStatus;
import org.springframework.web.server.ResponseStatusException;

final class ReminderTemplates {
    static final String CLINIC = "Spine & Motion Physiotherapy Clinic";
    private static final String SIGNATURE = "Thank you,\n" + CLINIC;
    private static final Pattern CLINIC_SIGNOFF = Pattern.compile(
        "(?im)^(?:[\\t ]*Thank you,[\\t ]*\\R)?[\\t ]*(?:\\*\\*)?Spine & Motion Physiotherapy"
        + "(?:\\*\\*)?(?:[\\t ]+Clinic)?[\\t ]*(?:\\R|\\z)");
    static final String CHANNEL = "In-App";
    static final String IN_APP = """
        Dear {{patient_name}},

        This is a friendly reminder of your upcoming physiotherapy appointment at {{clinic_name}}.

        Appointment Details:
        Service: {{service_name}}
        Date: {{appointment_date}}
        Time: {{appointment_time}}
        Appointment Type: {{appointment_type}}
        Status: {{appointment_status}}

        Please arrive on time. If you need to reschedule, kindly contact the clinic.

        Thank you,
        {{clinic_name}}
        """.strip();
    private static final Set<String> KEYS = Set.of("patient_name", "service_name", "appointment_date",
        "appointment_time", "appointment_type", "appointment_status", "clinic_name", "clinic_contact", "meeting_link");
    private static final Pattern TOKEN = Pattern.compile("(?<!\\{)(?:\\{\\{\\s*([a-z_]+)\\s*}}|\\{(date|time)})(?!})");
    static final Map<String, String> SAMPLE = Map.of(
        "patient_name", "Juan Dela Cruz", "service_name", "Physical Therapy", "appointment_date", "December 5, 2026",
        "appointment_time", "10:00 AM", "appointment_type", "In clinic", "appointment_status", "Scheduled", "clinic_name", CLINIC,
        "meeting_link", "", "clinic_contact", "");

    private ReminderTemplates() {}

    static String channel(Object value) {
        String channel = Objects.toString(value, "");
        if (!CHANNEL.equals(channel)) throw bad("In-App Notification is the only supported reminder channel.");
        return channel;
    }

    static int minutes(Object value) {
        try {
            int minutes = new BigDecimal(Objects.toString(value, "")).intValueExact();
            if (minutes >= 1 && minutes <= 10080) return minutes;
        } catch (NumberFormatException | ArithmeticException ignored) {
            // Return the same validation message for every invalid interval.
        }
        throw bad("Enter a whole number from 1 to 10,080 minutes.");
    }

    static String body(Object value) {
        String body = Objects.toString(value, "").strip();
        if (body.isEmpty() || body.length() > 12000) {
            throw bad("Enter a message within the selected channel’s text limit.");
        }
        return body;
    }

    static String render(String template, Map<String, String> values) {
        template = template.replaceFirst("(?i)^Dear[ \\t]*,", "Dear {{patient_name}},");
        var matcher = TOKEN.matcher(template);
        var rendered = new StringBuilder();
        int end = 0;
        while (matcher.find()) {
            literal(template.substring(end, matcher.start()));
            String key = matcher.group(1);
            if (key == null) key = matcher.group(2).equals("date") ? "appointment_date" : "appointment_time";
            if (!KEYS.contains(key)) throw bad("Remove unsupported template variables.");
            rendered.append(template, end, matcher.start()).append(values.getOrDefault(key, ""));
            end = matcher.end();
        }
        literal(template.substring(end));
        String message = rendered.append(template.substring(end)).toString().strip();
        literal(message);
        return message;
    }

    static Map<String, String> appointmentValues(Map<String, Object> row, String contact) {
        String name = text(row, "name").strip();
        String type = text(row, "visit_type");
        String status = text(row, "status");
        String appointmentStatus = "Pending".equals(status)
            ? "Pending — awaiting confirmation"
            : status;
        return Map.of(
            "patient_name", name.isEmpty() ? "Patient" : name,
            "service_name", text(row, "service_name"),
            "appointment_date", text(row, "formatted_date"), "appointment_time", text(row, "formatted_time"),
            "appointment_type", type, "appointment_status", appointmentStatus,
            "meeting_link", meetingLink(type, text(row, "meeting_link")),
            "clinic_name", CLINIC, "clinic_contact", contact);
    }

    static String renderNotification(String template, Map<String, String> values) {
        String rendered = render(template, values);
        String message = CLINIC_SIGNOFF.matcher(rendered).replaceAll("").strip();
        if (message.isBlank()) throw bad("Enter a template with message content.");
        return message + "\n\n" + SIGNATURE;
    }

    private static void literal(String text) {
        if (text.contains("{{") || text.contains("}}")) throw bad("Remove incomplete or unsupported template variables.");
    }

    static String meetingLink(String type, String value) {
        if (!"Online".equals(type)) return "";
        try {
            var url = URI.create(value);
            if ("https".equalsIgnoreCase(url.getScheme()) && url.getHost() != null
                && url.getRawUserInfo() == null && url.getPort() <= 65535) return value;
        } catch (IllegalArgumentException ignored) {
            // Treat an invalid historical link as unavailable.
        }
        return "Your meeting link will be available in your Patient Dashboard once provided by the clinic.";
    }

    static ResponseStatusException bad(String message) {
        return new ResponseStatusException(HttpStatus.BAD_REQUEST, message);
    }
}
