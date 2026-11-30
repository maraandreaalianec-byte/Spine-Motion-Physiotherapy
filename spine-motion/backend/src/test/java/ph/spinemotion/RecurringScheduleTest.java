package ph.spinemotion;

import static org.junit.jupiter.api.Assertions.assertEquals;

import java.time.LocalDate;
import org.junit.jupiter.api.Test;

class RecurringScheduleTest {
    @Test
    void monthlyOccurrencesRetainTheirOriginalDayAcrossShortMonths() {
        var due = LocalDate.of(2024, 1, 31);

        var february = RecurringSchedule.nextOccurrence(due, "Monthly", 31);
        var march = RecurringSchedule.nextOccurrence(february, "Monthly", 31);

        assertEquals(LocalDate.of(2024, 2, 29), february);
        assertEquals(LocalDate.of(2024, 3, 31), march);
    }

    @Test
    void supportsWeeklyBiweeklyQuarterlySemiannualAndAnnualSchedules() {
        var due = LocalDate.of(2024, 2, 29);

        assertEquals(LocalDate.of(2024, 3, 7), RecurringSchedule.nextOccurrence(due, "Weekly", 29));
        assertEquals(LocalDate.of(2024, 3, 14), RecurringSchedule.nextOccurrence(due, "Every Two Weeks", 29));
        assertEquals(LocalDate.of(2024, 5, 29), RecurringSchedule.nextOccurrence(due, "Quarterly", 29));
        assertEquals(LocalDate.of(2024, 8, 29), RecurringSchedule.nextOccurrence(due, "Semi-annually", 29));
        assertEquals(LocalDate.of(2025, 2, 28), RecurringSchedule.nextOccurrence(due, "Annually", 29));
    }

    @Test
    void pauseRangesPreserveThePauseDateAndSkipThroughTheResumeDate() {
        var pausedOn = LocalDate.of(2025, 11, 8);
        var resumedOn = LocalDate.of(2025, 11, 22);

        assertEquals(false, RecurringSchedule.insidePausedPeriod(pausedOn, pausedOn, resumedOn));
        assertEquals(true, RecurringSchedule.insidePausedPeriod(LocalDate.of(2025, 11, 15), pausedOn, resumedOn));
        assertEquals(true, RecurringSchedule.insidePausedPeriod(resumedOn, pausedOn, resumedOn));
        assertEquals(false, RecurringSchedule.insidePausedPeriod(LocalDate.of(2025, 11, 29), pausedOn, resumedOn));
    }
}
