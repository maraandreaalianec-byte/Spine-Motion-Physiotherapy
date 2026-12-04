package ph.spinemotion;

import jakarta.servlet.http.*;
import org.springframework.http.*;
import org.springframework.jdbc.core.*;
import org.jspecify.annotations.Nullable;
import org.springframework.web.bind.annotation.*;
import org.springframework.web.server.ResponseStatusException;
import java.util.*;
import java.math.BigDecimal;
import java.time.*;

@RestController
@RequestMapping("/api")
public class ClinicExerciseApi {
    private final JdbcTemplate db;
    private final ClinicSupport support;

    ClinicExerciseApi(JdbcTemplate db, ClinicSupport support) {
        this.db = db;
        this.support = support;
    }

    @GetMapping("/records/programs/names")
    public List<String> exerciseProgramNames(HttpServletRequest request) {
        support.access("programs", support.actor(request), true);
        return db.queryForList("SELECT name FROM exercise_program_names ORDER BY name_key", String.class);
    }

    List<Map<String, Object>> programRows(List<Map<String, Object>> rows) {
        return rows.stream().map(row -> {
            Map<String, Object> result = new LinkedHashMap<>(row);
            Object repetitions = result.remove("repetitions_text");
            if (repetitions != null) result.put("repetitions", repetitions);
            if (result.get("assigned_date") instanceof java.sql.Date assignedDate) {
                result.put("assigned_date", assignedDate.toLocalDate().toString());
            }
            return result;
        }).toList();
    }

    String optionName(Object value, String label) {
        if (!(value instanceof String text)) throw support.bad(label + " is required");
        String name = text.replaceAll("(?U)\\s+", " ").strip();
        if (name.isEmpty() || name.length() > 255 || name.matches("(?i)others([.:]+)?")) {
            throw support.bad("Enter a valid " + label.toLowerCase(Locale.ROOT));
        }
        return name;
    }

    private String exerciseOptionKey(String name) {
        return Objects.requireNonNull(db.queryForObject("SELECT spine_motion.exercise_option_key(?)", String.class, name));
    }

    void resolveProgramName(Map<String, Object> v, boolean custom) {
        String name = optionName(v.get("name"), "Program name");
        String key = exerciseOptionKey(name);
        if (custom) {
            db.update("INSERT INTO exercise_program_names (name_key,name) VALUES (?,?) ON CONFLICT (name_key) DO NOTHING", key, name);
        }
        var names = db.queryForList("SELECT name FROM exercise_program_names WHERE name_key=?", String.class, key);
        if (names.isEmpty()) throw support.bad("Select a saved program name or choose Others to add one.");
        v.put("name", names.get(0));
    }

    static void validateExerciseVideoUrl(@Nullable Object urlObj) {
        if (urlObj == null) return;
        String url = urlObj.toString().strip();
        if (url.isEmpty()) return;
        try {
            var uri = new java.net.URI(url);
            if ("https".equalsIgnoreCase(uri.getScheme()) && uri.getHost() != null && uri.getHost().contains(".")
                && uri.getRawUserInfo() == null && url.chars().noneMatch(c -> "<>\"'\\".indexOf(c) >= 0 || c == 96)
                && uri.getPort() <= 65535) return;
        } catch (java.net.URISyntaxException e) {
            // Malformed links get the same message as unsupported schemes.
        }
        throw new ResponseStatusException(HttpStatus.BAD_REQUEST, "Please enter a valid HTTPS exercise video URL.");
    }

    void storePrescribedRepetitions(Map<String, Object> v) {
        if (!v.containsKey("repetitions")) return;
        String text = Objects.toString(v.get("repetitions"), "");
        if (text.length() > 100) throw support.bad("Repetitions is too long");
        BigDecimal number;
        try {
            number = new BigDecimal(text);
        } catch (NumberFormatException e) {
            v.put("repetitions", null);
            v.put("repetitions_text", text);
            return;
        }
        if (number.signum() < 0 || number.precision() - (long) number.scale() > 12
                || (number.signum() != 0 && number.stripTrailingZeros().scale() > 2)) {
            throw support.bad("Enter a non-negative repetition count with up to two decimal places, or a description.");
        }
        v.put("repetitions", number.signum() == 0 ? BigDecimal.ZERO : number);
        v.put("repetitions_text", null);
    }

    private List<Long> exercisesWithName(String key) {
        // Include historical duplicates without name keys, using the stable lowest ID.
        return db.queryForList("""
            SELECT id FROM exercises WHERE name_key=? OR
            (name_key IS NULL AND spine_motion.exercise_option_key(name)=?) ORDER BY id
            """, Long.class, key, key);
    }

    private void lockExerciseName(String key) {
        db.queryForList("SELECT pg_advisory_xact_lock(hashtextextended(?, 0))", "exercise-library:" + key);
    }

    void validateExerciseLibraryRecord(Map<String, Object> v, @Nullable Map<String, Object> old) {
        validateExerciseVideoUrl(v.get("video_url"));
        if (Objects.toString(v.get("suggested_sets"), "").length() > 50
                || Objects.toString(v.get("suggested_repetitions"), "").length() > 100) {
            throw support.bad("Suggested sets or repetitions are too long");
        }
        if (v.containsKey("name") && (old == null || !Objects.equals(old.get("name"), v.get("name")))) {
            String name = optionName(v.get("name"), "Exercise name");
            String key = exerciseOptionKey(name);
            lockExerciseName(key);
            var matches = exercisesWithName(key);
            if (matches.stream().anyMatch(found -> old == null || support.id(old.get("id")) != found.longValue())
                && (old == null || !key.equals(exerciseOptionKey(old.get("name").toString())))) {
                throw new ResponseStatusException(HttpStatus.CONFLICT, "An exercise with this name already exists in the library.");
            }
            v.put("name", name);
            // A spelling or spacing change on an existing legacy duplicate must not claim another row's key.
            if (old == null || !key.equals(exerciseOptionKey(old.get("name").toString()))) v.put("name_key", key);
        }
    }

    boolean resolveAssignmentExercise(Map<String, Object> v, Map<String, Object> body,
            Map<String, Object> actor, @Nullable Map<String, Object> old) {
        validateExerciseVideoUrl(v.get("video_url"));
        if (old != null && !v.containsKey("exercise_id") && !v.containsKey("custom_exercise_name")) return false;
        var custom = v.get("custom_exercise_name");
        if (old != null && custom != null && Objects.equals(custom, old.get("custom_exercise_name"))
            && v.get("exercise_id") == null && old.get("exercise_id") == null
            && !body.containsKey("custom_exercise_category")) {
            v.remove("custom_exercise_name");
            v.remove("exercise_id");
            return false;
        }
        if (custom == null) {
            if (v.get("exercise_id") == null) throw support.bad("Exercise is required");
            if (support.counted("SELECT COUNT(*) FROM exercises WHERE id=?", v.get("exercise_id")) == 0) {
                throw support.bad("Selected exercise does not exist");
            }
            v.put("custom_exercise_name", null);
            return false;
        }
        if (v.get("exercise_id") != null) throw support.bad("Select an existing exercise or enter a custom exercise name.");
        support.access("exercises", actor, false);
        String name = optionName(custom, "Exercise name");
        String key = exerciseOptionKey(name);
        lockExerciseName(key);
        var existing = exercisesWithName(key);
        boolean reused = !existing.isEmpty();
        long exerciseId;
        if (reused) {
            exerciseId = existing.get(0);
        } else {
            support.access("exercises", actor, true);
            var library = new LinkedHashMap<String, Object>();
            library.put("name", name);
            library.put("name_key", key);
            if (!(body.get("custom_exercise_category") instanceof String category)
                || category.isBlank() || category.strip().length() > 255) throw support.bad("Enter a valid exercise category");
            library.put("category", category.strip());
            if (!(body.get("custom_exercise_instructions") instanceof String instructions) || instructions.isBlank()) {
                throw support.bad("Reusable exercise instructions are required");
            }
            library.put("instructions", instructions.strip());
            library.put("suggested_sets", v.get("sets") == null ? null : support.dec(v.get("sets")).stripTrailingZeros().toPlainString());
            library.put("suggested_repetitions", v.get("repetitions"));
            library.put("suggested_duration", v.get("duration"));
            library.put("suggested_frequency", v.get("frequency"));
            library.put("video_url", v.get("video_url"));
            if (Objects.toString(library.get("suggested_repetitions"), "").length() > 100) {
                throw support.bad("Repetitions is too long");
            }
            exerciseId = support.insert("exercises", library);
            support.log(actor, "CREATE", "exercises", exerciseId, null, support.safe(library));
        }
        v.put("exercise_id", exerciseId);
        v.put("custom_exercise_name", null);
        return reused;
    }
}
