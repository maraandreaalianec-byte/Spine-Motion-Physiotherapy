package ph.spinemotion;

import static org.junit.jupiter.api.Assertions.*;

import java.util.Map;

import org.junit.jupiter.api.Test;
import org.springframework.web.server.ResponseStatusException;

class ClinicReminderTest {
    @Test
    void rendersRealValuesAndLegacyTokensWithOptionalFields() {
        var values = Map.of("patient_name", "Ana & Maria", "appointment_date", "December 5, 2026",
            "appointment_time", "10:00 AM", "clinic_name", ReminderTemplates.CLINIC);
        assertEquals("Ana & Maria, December 5, 2026 at 10:00 AM",
            ReminderTemplates.render("{{patient_name}}, {date} at {time} {{meeting_link}}", values));
        assertEquals("Dear Ana & Maria,\nSee you at the clinic.",
            ReminderTemplates.render("Dear ,\nSee you at the clinic.", values));
        assertEquals("In-App", ReminderTemplates.channel("In-App"));
        assertThrows(ResponseStatusException.class, () -> ReminderTemplates.render("{{diagnosis}}", values));
        assertThrows(ResponseStatusException.class, () -> ReminderTemplates.render("{{patient_name}", values));
        assertThrows(ResponseStatusException.class, () -> ReminderTemplates.render("{{{patient_name}}}", values));
    }

    @Test
    void validatesLeadTimeAndNotificationBody() {
        assertEquals(1440, ReminderTemplates.minutes("1440.00"));
        for (String value : new String[] { "2.4", "-1", "0", "10081", "NaN" }) {
            assertThrows(ResponseStatusException.class, () -> ReminderTemplates.minutes(value));
        }
        assertEquals("Appointment reminder", ReminderTemplates.body("  Appointment reminder  "));
        assertThrows(ResponseStatusException.class, () -> ReminderTemplates.body(" "));
        assertThrows(ResponseStatusException.class, () -> ReminderTemplates.body("a".repeat(12001)));
    }

    @Test
    void rejectsRetiredChannels() {
        for (Object channel : new Object[] { "Email", "SMS", "Both", "", null }) {
            assertThrows(ResponseStatusException.class, () -> ReminderTemplates.channel(channel));
        }
    }

    @Test
    void keepsMeetingLinksSafe() {
        assertEquals("https://meet.example.test/a", ReminderTemplates.meetingLink("Online", "https://meet.example.test/a"));
        assertTrue(ReminderTemplates.meetingLink("Online", "javascript:alert(1)").contains("Patient Dashboard"));
        assertEquals("", ReminderTemplates.meetingLink("In clinic", "https://meet.example.test/a"));
    }

    @Test
    void defaultTemplateIncludesPatientAndAppointmentDetails() {
        String rendered = ReminderTemplates.render(ReminderTemplates.IN_APP, ReminderTemplates.SAMPLE);
        assertTrue(rendered.contains("Dear Juan Dela Cruz,"));
        assertTrue(rendered.contains("Service: Physical Therapy"));
        assertTrue(rendered.contains("Date: December 5, 2026"));
        assertTrue(rendered.contains("Time: 10:00 AM"));
        assertTrue(rendered.contains("Status: Scheduled"));
    }

    @Test
    void pendingAppointmentValuesClearlyAwaitConfirmation() {
        var values = ReminderTemplates.appointmentValues(Map.of(
            "name", "Pending Patient",
            "service_name", "Scoliosis Therapy",
            "formatted_date", "December 5, 2026",
            "formatted_time", "10:00 AM",
            "visit_type", "In clinic",
            "status", "Pending",
            "meeting_link", ""), "");
        assertEquals("Pending — awaiting confirmation", values.get("appointment_status"));
        assertTrue(ReminderTemplates.render(ReminderTemplates.IN_APP, values)
            .contains("Status: Pending — awaiting confirmation"));
    }

    @Test
    void notificationUsesOneFixedClinicSignature() {
        var sample = ReminderTemplates.SAMPLE;
        String result = ReminderTemplates.renderNotification(
            "Dear {{patient_name}},\r\nPlease arrive on time.\r\nThank you,\r\n**Spine & Motion Physiotherapy** Clinic\r\n" +
                "Thank you,\n{{clinic_name}}", sample);
        assertEquals("Dear Juan Dela Cruz,\r\nPlease arrive on time.\n\nThank you,\nSpine & Motion Physiotherapy Clinic", result);
        assertTrue(ReminderTemplates.renderNotification("Remember your visit.", sample)
            .endsWith("Thank you,\nSpine & Motion Physiotherapy Clinic"));
        assertThrows(ResponseStatusException.class, () -> ReminderTemplates.renderNotification("{{clinic_name}}", sample));
    }
}
