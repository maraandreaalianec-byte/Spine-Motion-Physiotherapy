package ph.spinemotion;

import com.fasterxml.jackson.databind.ObjectMapper;
import org.junit.jupiter.api.Test;
import org.springframework.dao.DataAccessResourceFailureException;
import org.springframework.http.HttpStatus;
import org.springframework.jdbc.core.JdbcTemplate;

import static org.junit.jupiter.api.Assertions.*;

/** Readiness contract tests. No live database or patient records are touched. */
class ClinicHealthTest {
    private static final String SCHEMA_QUERY =
        "SELECT current_schema() = 'spine_motion' AND to_regnamespace('spine_motion') IS NOT NULL";
    private static final String TABLE_QUERY =
        "SELECT to_regclass(?) IS NOT NULL AND has_table_privilege(to_regclass(?), 'SELECT')";

    @Test
    void reportsUnavailableDatabase() throws Exception {
        var db = new ReadinessJdbcTemplate();
        db.databaseAvailable = false;
        var response = new ClinicApi(db, null, new ObjectMapper(), null, null).health();
        assertEquals(HttpStatus.SERVICE_UNAVAILABLE, response.getStatusCode());
        assertEquals(true, response.getBody().get("backend"));
        assertEquals(false, response.getBody().get("database"));
        assertEquals(false, response.getBody().get("ready"));
    }

    @Test
    void reportsMissingSchema() throws Exception {
        var db = new ReadinessJdbcTemplate();
        db.schemaExists = false;
        var response = new ClinicApi(db, null, new ObjectMapper(), null, null).health();
        assertEquals(HttpStatus.SERVICE_UNAVAILABLE, response.getStatusCode());
        assertEquals(true, response.getBody().get("database"));
        assertEquals(false, response.getBody().get("schema"));
    }

    @Test
    void reportsReadyOnlyWhenAllRequiredTablesAreAccessible() throws Exception {
        var db = new ReadinessJdbcTemplate();
        var api = new ClinicApi(db, null, new ObjectMapper(), null, null);
        var response = api.health();
        assertEquals(HttpStatus.OK, response.getStatusCode());
        assertEquals(true, response.getBody().get("ready"));
        db.missingTable = "spine_motion.users";
        assertEquals(HttpStatus.SERVICE_UNAVAILABLE, api.health().getStatusCode());
    }

    private static class ReadinessJdbcTemplate extends JdbcTemplate {
        private boolean databaseAvailable = true;
        private boolean schemaExists = true;
        private String missingTable;

        @Override
        public <T> T queryForObject(String sql, Class<T> requiredType) {
            return result(sql, requiredType, new Object[0]);
        }

        @Override
        public <T> T queryForObject(String sql, Class<T> requiredType, Object... args) {
            return result(sql, requiredType, args);
        }

        private <T> T result(String sql, Class<T> requiredType, Object... args) {
            if (!databaseAvailable) throw new DataAccessResourceFailureException("test only");
            Object result;
            if ("SELECT 1".equals(sql)) {
                result = 1;
            } else if (SCHEMA_QUERY.equals(sql)) {
                result = schemaExists;
            } else if (TABLE_QUERY.equals(sql)) {
                result = !args[0].equals(missingTable);
            } else {
                throw new AssertionError("Unexpected readiness query: " + sql);
            }
            return requiredType.cast(result);
        }
    }
}
