package ph.spinemotion;

import org.slf4j.Logger;
import org.slf4j.LoggerFactory;
import org.springframework.dao.DataAccessResourceFailureException;
import org.springframework.http.converter.HttpMessageNotReadableException;
import org.springframework.http.*;
import org.springframework.web.bind.annotation.*;
import org.springframework.web.server.ResponseStatusException;
import java.util.*;

@RestControllerAdvice
class ClinicApiErrors {

    // Spring MVC invokes the exception handlers through their annotations.
    @ExceptionHandler(ResponseStatusException.class)
    public ResponseEntity<?> status(ResponseStatusException e) {
        var message = Objects.toString(e.getReason(), "Request failed");
        if (e instanceof ClinicFinanceApi.FinanceValidation validation) {
            return ResponseEntity.status(e.getStatusCode()).body(Map.of("message", message, "field", validation.field));
        }
        return ResponseEntity.status(e.getStatusCode()).body(Map.of("message", message));
    }

    @ExceptionHandler(org.springframework.dao.DataIntegrityViolationException.class)
    public ResponseEntity<?> integrity() {
        return ResponseEntity.status(409).body(Map.of("message", "Duplicate, missing or linked record. Check the selected values."));
    }

    private static final Logger logger = LoggerFactory.getLogger(ClinicApiErrors.class);

    @ExceptionHandler(HttpMessageNotReadableException.class)
    public ResponseEntity<?> malformedRequest() {
        return ResponseEntity.badRequest().body(Map.of("message", "Invalid JSON request."));
    }

    @ExceptionHandler(org.springframework.web.multipart.MaxUploadSizeExceededException.class)
    public ResponseEntity<?> fileTooLarge() {
        return ResponseEntity.status(HttpStatus.CONTENT_TOO_LARGE).body(Map.of("message", "Choose a supported CSV file no larger than 2 MB."));
    }

    @ExceptionHandler({org.springframework.dao.DataAccessException.class, java.sql.SQLException.class})
    public ResponseEntity<?> databaseError(Exception e) {
        String sqlState = null;
        for (Throwable cause = e; cause != null; cause = cause.getCause()) {
            if (cause instanceof java.sql.SQLException sql) {
                sqlState = sql.getSQLState();
                break;
            }
        }
        boolean unavailable = e instanceof DataAccessResourceFailureException
            || (sqlState != null && sqlState.startsWith("08"));
        // Do not put SQL text, bound patient values, or credentials in HTTP responses or logs.
        logger.error("Database request failed: {}, SQLState={}", e == null ? null : e.getClass().getSimpleName(), sqlState);
        return ResponseEntity.status(unavailable ? 503 : 500).body(Map.of("message", unavailable
            ? "The database is currently unavailable. Check the backend terminal."
            : "A database query failed. Check the backend terminal for the SQLState."));
    }

    @ExceptionHandler(Exception.class)
    public ResponseEntity<?> genericError(Exception e) {
        if (e instanceof org.springframework.web.ErrorResponse requestError && requestError.getStatusCode().is4xxClientError()) {
            return ResponseEntity.status(requestError.getStatusCode())
                .headers(requestError.getHeaders()).body(Map.of("message", "Invalid request. Check the submitted information."));
        }
        logger.error("Unexpected API failure: {}", e.getClass().getSimpleName());
        return ResponseEntity.status(500).body(Map.of("message", "An application error occurred. Check the backend terminal."));
    }
}
