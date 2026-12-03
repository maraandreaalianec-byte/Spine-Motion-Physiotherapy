package ph.spinemotion;

import org.junit.jupiter.api.Test;
import org.springframework.web.server.ResponseStatusException;

import java.time.LocalDate;
import java.time.LocalTime;
import java.util.List;
import java.util.Map;
import java.util.Set;

import static org.junit.jupiter.api.Assertions.assertEquals;
import static org.junit.jupiter.api.Assertions.assertThrows;

class ImportCsvTest {
    private static final List<Map<String, Object>> PATIENT_COLUMNS = List.of(
        Map.of("key", "name", "label", "Full name"),
        Map.of("key", "birth_date", "label", "Date of birth"),
        Map.of("key", "mobile", "label", "Mobile number"),
        Map.of("key", "condition_name", "label", "Condition / diagnosis"),
        Map.of("key", "consent", "label", "Privacy consent"),
        Map.of("key", "consent_date", "label", "Consent date")
    );
    private static final Set<String> PATIENT_REQUIRED =
        Set.of("name", "birth_date", "mobile", "condition_name", "consent", "consent_date");

    @Test
    void parsesNormalizedQuotedHeadersAndExcelLineEndings() {
        String csv = "\uFEFF \"Full Name\" , \"Date Of Birth\" , \"Mobile Number\" , "
            + "\"Condition / Diagnosis\" , \"Privacy Consent\" , \"Consent Date\" \r\n"
            + "\"Fictional Patient\",2000-02-29,09171234567,Back pain,TRUE,2024-10-22\r\n\r\n";

        var rows = ImportCsv.parse(csv, ImportCsv.headerNames("patients", PATIENT_COLUMNS), PATIENT_REQUIRED, List.of());

        assertEquals(1, rows.size());
        assertEquals("Fictional Patient", rows.get(0).values().get("name"));
        assertEquals("2000-02-29", rows.get(0).values().get("birth_date"));
        assertEquals(2, rows.get(0).line());
    }

    @Test
    void reportsDuplicateUnsupportedMissingAndEmptyHeadersPrecisely() {
        var names = ImportCsv.headerNames("patients", PATIENT_COLUMNS);
        assertReason("The CSV contains more than one column named 'name'. Please retain only one.",
            () -> ImportCsv.parse("name,Name\nA,B", names, PATIENT_REQUIRED, List.of()));
        assertReason("The column 'example_column' is not supported by the selected Record Type.",
            () -> ImportCsv.parse("name,birth_date,mobile,condition_name,consent,consent_date,example_column\n"
                + "A,2000-01-01,123,Pain,true,2024-10-22,x", names, PATIENT_REQUIRED, List.of()));
        assertReason("The required column 'birth_date' is missing from the CSV file.",
            () -> ImportCsv.parse("name,mobile,condition_name,consent,consent_date\nA,123,Pain,true,2024-10-22",
                names, PATIENT_REQUIRED, List.of()));
        assertReason("The attached CSV does not contain any data records.",
            () -> ImportCsv.parse("name,birth_date,mobile,condition_name,consent,consent_date\n",
                names, PATIENT_REQUIRED, List.of()));
    }

    @Test
    void parsesHumanReadableAndIsoDatesWithoutTimezoneConversion() {
        assertEquals(LocalDate.of(2026, 12, 4), ImportCsv.parseDate("December 4, 2026", "Consent date"));
        assertEquals(LocalDate.of(2026, 11, 30), ImportCsv.parseDate("November 30, 2026", "Appointment date"));
        assertEquals(LocalDate.of(2024, 2, 29), ImportCsv.parseDate("February 29, 2024", "Date of birth"));
        assertEquals(LocalDate.of(2026, 2, 8), ImportCsv.parseDate("2026-02-08", "Payment date"));
        assertReason("Use Month Day, Year (for example December 4, 2026) or YYYY-MM-DD for Date of birth.",
            () -> ImportCsv.parseDate("February 29, 2023", "Date of birth"));
        assertReason("Use Month Day, Year (for example December 4, 2026) or YYYY-MM-DD for Appointment date.",
            () -> ImportCsv.parseDate("February 30, 2024", "Appointment date"));
        assertReason("Use Month Day, Year (for example December 4, 2026) or YYYY-MM-DD for Date of birth.",
            () -> ImportCsv.parseDate("0000-01-01", "Date of birth"));
    }

    @Test
    void parsesTwelveHourAndLegacyTwentyFourHourTimes() {
        assertEquals(LocalTime.of(7, 30), ImportCsv.parseTime("7:30AM"));
        assertEquals(LocalTime.of(7, 30), ImportCsv.parseTime("7:30 AM"));
        assertEquals(LocalTime.of(18, 30), ImportCsv.parseTime("6:30PM"));
        assertEquals(LocalTime.MIDNIGHT, ImportCsv.parseTime("12:00AM"));
        assertEquals(LocalTime.NOON, ImportCsv.parseTime("12:00PM"));
        assertEquals(LocalTime.of(7, 30), ImportCsv.parseTime("07:30"));
        assertEquals(LocalTime.of(18, 30), ImportCsv.parseTime("18:30:00"));
        assertEquals(LocalTime.of(18, 30, 0, 123_456_000), ImportCsv.parseTime("18:30:00.123456"));
        assertReason("Use 12-hour time (for example 7:30AM) or 24-hour time (for example 07:30) for the appointment time.",
            () -> ImportCsv.parseTime("13:30PM"));
        assertReason("Use 12-hour time (for example 7:30AM) or 24-hour time (for example 07:30) for the appointment time.",
            () -> ImportCsv.parseTime("7:75AM"));
    }

    private static void assertReason(String expected, Runnable action) {
        var failure = assertThrows(ResponseStatusException.class, action::run);
        assertEquals(expected, failure.getReason());
    }
}
