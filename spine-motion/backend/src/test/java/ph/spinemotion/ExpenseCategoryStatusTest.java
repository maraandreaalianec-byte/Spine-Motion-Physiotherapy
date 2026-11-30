package ph.spinemotion;

import static org.junit.jupiter.api.Assertions.assertEquals;
import static org.junit.jupiter.api.Assertions.assertFalse;
import static org.junit.jupiter.api.Assertions.assertThrows;
import static org.junit.jupiter.api.Assertions.assertTrue;

import org.junit.jupiter.api.Test;

class ExpenseCategoryStatusTest {
    @Test
    void acceptsOnlyTheSevenExpenseCategoryStatuses() {
        assertEquals(7, ExpenseCategoryStatus.VALUES.size());
        for (String status : ExpenseCategoryStatus.VALUES) {
            assertEquals(status, ExpenseCategoryStatus.require(status));
        }
        assertThrows(IllegalArgumentException.class, () -> ExpenseCategoryStatus.require("Cancelled"));
        assertThrows(IllegalArgumentException.class, () -> ExpenseCategoryStatus.require(null));
    }

    @Test
    void onlyActiveCategoriesAreAvailableForNewTransactions() {
        assertTrue(ExpenseCategoryStatus.isAvailable("Active"));
        for (String status : ExpenseCategoryStatus.VALUES) {
            if (!"Active".equals(status)) assertFalse(ExpenseCategoryStatus.isAvailable(status));
        }
    }

    @Test
    void legacyActiveFlagMapsOnlyToActiveOrInactive() {
        assertEquals("Active", ExpenseCategoryStatus.fromActive(true));
        assertEquals("Inactive", ExpenseCategoryStatus.fromActive(false));
    }
}
