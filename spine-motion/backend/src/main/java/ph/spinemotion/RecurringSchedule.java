package ph.spinemotion;

import java.time.LocalDate;
import java.time.YearMonth;
import java.util.Objects;

final class RecurringSchedule {
    private RecurringSchedule() {}

    static LocalDate nextOccurrence(LocalDate due, String frequency, int anchorDay) {
        Objects.requireNonNull(due);
        if ("Weekly".equals(frequency)) return due.plusWeeks(1);
        if ("Every Two Weeks".equals(frequency)) return due.plusWeeks(2);
        int months = switch (frequency) {
            case "Monthly" -> 1;
            case "Quarterly" -> 3;
            case "Semi-annually" -> 6;
            case "Annually", "Yearly" -> 12;
            default -> throw new IllegalArgumentException("Unsupported recurring expense frequency.");
        };
        YearMonth target = YearMonth.from(due).plusMonths(months);
        return target.atDay(Math.min(Math.max(anchorDay, 1), target.lengthOfMonth()));
    }

    static boolean insidePausedPeriod(LocalDate due, LocalDate pausedOn, LocalDate resumedOn) {
        return due.isAfter(pausedOn) && (resumedOn == null || !due.isAfter(resumedOn));
    }
}
