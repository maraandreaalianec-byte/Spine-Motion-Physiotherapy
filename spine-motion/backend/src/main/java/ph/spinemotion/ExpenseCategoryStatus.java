package ph.spinemotion;

import java.util.List;

final class ExpenseCategoryStatus {
    static final String ACTIVE = "Active";
    static final String INACTIVE = "Inactive";
    static final List<String> VALUES = List.of(
        ACTIVE, "Overdue", "Due Soon", "Upcoming", INACTIVE, "Ended", "Archived"
    );

    private ExpenseCategoryStatus() {}

    static String require(Object value) {
        if (!(value instanceof String status) || !VALUES.contains(status)) {
            throw new IllegalArgumentException("Invalid expense category status");
        }
        return status;
    }

    static String fromActive(boolean active) {
        return active ? ACTIVE : INACTIVE;
    }

    static boolean isAvailable(String status) {
        return ACTIVE.equals(require(status));
    }
}
