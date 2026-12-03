package ph.spinemotion;

import org.springframework.http.HttpStatus;
import org.springframework.web.server.ResponseStatusException;
import org.springframework.web.multipart.MultipartFile;

import java.io.IOException;
import java.nio.ByteBuffer;
import java.nio.charset.CharacterCodingException;
import java.nio.charset.CodingErrorAction;
import java.nio.charset.StandardCharsets;
import java.time.LocalDate;
import java.time.LocalTime;
import java.time.format.DateTimeFormatter;
import java.time.format.DateTimeFormatterBuilder;
import java.time.format.DateTimeParseException;
import java.time.format.ResolverStyle;
import java.util.*;
import java.util.regex.Matcher;
import java.util.regex.Pattern;

final class ImportCsv {
    private static final int MAX_BYTES = 2 * 1024 * 1024;
    private static final int MAX_ROWS = 1000;
    private static final DateTimeFormatter HUMAN_DATE = new DateTimeFormatterBuilder().parseCaseInsensitive()
        .appendPattern("MMMM d, uuuu").toFormatter(Locale.ENGLISH).withResolverStyle(ResolverStyle.STRICT);
    private static final Pattern TWELVE_HOUR_TIME = Pattern.compile("^(0?[1-9]|1[0-2]):([0-5][0-9])\\s*(AM|PM)$",
        Pattern.CASE_INSENSITIVE);
    private static final Pattern TWENTY_FOUR_HOUR_TIME = Pattern.compile(
        "^(?:[01]\\d|2[0-3]):[0-5]\\d(?::[0-5]\\d(?:\\.\\d{1,6})?)?$");

    record Row(int line, Map<String, Object> values, boolean wrongWidth) {}
    record File(String name, List<Row> rows) {}
    private record Line(int number, List<String> cells) {}

    static Map<String, String> headerNames(String type, List<Map<String, Object>> columns) {
        var names = new LinkedHashMap<String, String>();
        var ambiguous = new HashSet<String>();
        for (var column : columns) {
            String key = Objects.toString(column.get("key"), "");
            addHeaderName(names, ambiguous, key, key);
            addHeaderName(names, ambiguous, Objects.toString(column.get("label"), ""), key);
        }
        var keys = new HashSet<>(names.values());
        aliases(type).forEach((alias, key) -> {
            if (keys.contains(key)) addHeaderName(names, ambiguous, alias, key);
        });
        return names;
    }

    private static void addHeaderName(Map<String, String> names, Set<String> ambiguous, String name, String key) {
        String normalized = normalizeHeader(name);
        if (normalized.isEmpty() || ambiguous.contains(normalized)) return;
        String existing = names.putIfAbsent(normalized, key);
        if (existing != null && !existing.equals(key)) {
            names.remove(normalized);
            ambiguous.add(normalized);
        }
    }

    private static Map<String, String> aliases(String type) {
        var aliases = new LinkedHashMap<String, String>();
        switch (type) {
            case "patients" -> {
                aliases.put("full_name", "name");
                aliases.put("patient_name", "name");
                aliases.put("date_of_birth", "birth_date");
                aliases.put("dob", "birth_date");
                aliases.put("phone", "mobile");
                aliases.put("phone_number", "mobile");
                aliases.put("mobile_number", "mobile");
            }
            case "appointments" -> {
                aliases.put("appointment_date", "visit_date");
                aliases.put("appointment_time", "visit_time");
                aliases.put("appointment_status", "status");
                aliases.put("appointment_type", "visit_type");
            }
            case "notes" -> aliases.put("treatment_date", "session_date");
            case "bills" -> {
                aliases.put("invoice_date", "bill_date");
                aliases.put("total_amount", "amount");
            }
            case "payments" -> {
                aliases.put("payment_method", "method");
                aliases.put("transaction_reference", "reference_no");
            }
            case "expenses" -> {
                aliases.put("expense_date", "transaction_date");
                aliases.put("vendor", "payee");
                aliases.put("supplier", "payee");
            }
            case "services" -> aliases.put("price", "rate");
            case "categories" -> aliases.put("category_name", "name");
            case "income" -> {
                aliases.put("income_date", "transaction_date");
                aliases.put("income_source", "source");
            }
            default -> { }
        }
        return aliases;
    }

    static String normalizeHeader(String header) {
        return Objects.toString(header, "").replace("\uFEFF", "").strip().toLowerCase(Locale.ROOT)
            .replaceAll("[^a-z0-9]+", "_").replaceAll("^_+|_+$", "");
    }

    static LocalDate parseDate(String value, String label) {
        String input = value.strip();
        if (input.matches("[0-9]{4}-[0-9]{2}-[0-9]{2}")) {
            try {
                LocalDate date = LocalDate.parse(input, DateTimeFormatter.ISO_LOCAL_DATE);
                if (date.getYear() > 0) return date;
            } catch (DateTimeParseException ignored) { }
        }
        try {
            LocalDate date = LocalDate.parse(input, HUMAN_DATE);
            if (date.getYear() > 0) return date;
        } catch (DateTimeParseException ignored) { }
        throw invalid("Use Month Day, Year (for example December 4, 2026) or YYYY-MM-DD for " + label + ".");
    }

    static LocalTime parseTime(String value) {
        String input = value.strip();
        Matcher twelveHour = TWELVE_HOUR_TIME.matcher(input);
        if (twelveHour.matches()) {
            int hour = Integer.parseInt(twelveHour.group(1)) % 12;
            if (twelveHour.group(3).equalsIgnoreCase("PM")) hour += 12;
            return LocalTime.of(hour, Integer.parseInt(twelveHour.group(2)));
        }
        if (TWENTY_FOUR_HOUR_TIME.matcher(input).matches()) {
            try {
                return LocalTime.parse(input);
            } catch (DateTimeParseException ignored) { }
        }
        throw invalid("Use 12-hour time (for example 7:30AM) or 24-hour time (for example 07:30) for the appointment time.");
    }

    static File read(MultipartFile upload, Map<String, String> headerNames, Set<String> required, List<List<String>> alternatives) {
        String name = Objects.toString(upload.getOriginalFilename(), "");
        name = name.substring(Math.max(name.lastIndexOf('/'), name.lastIndexOf('\\')) + 1)
            .replaceAll("[\\p{Cc}\\p{Cf}]", "").strip();
        if (name.length() > 180 || !name.toLowerCase(Locale.ROOT).endsWith(".csv")) {
            throw invalid("Choose a .csv file with a filename of up to 180 characters.");
        }
        if (upload.isEmpty() || upload.getSize() > MAX_BYTES) throw invalid("Choose a nonempty CSV no larger than 2 MB.");
        String text;
        try {
            text = StandardCharsets.UTF_8.newDecoder().onMalformedInput(CodingErrorAction.REPORT)
                .decode(ByteBuffer.wrap(upload.getBytes())).toString();
        } catch (CharacterCodingException e) {
            throw invalid("Save the CSV as UTF-8 and try again.");
        } catch (IOException e) {
            throw invalid("The uploaded file could not be read.");
        }
        return new File(name, parse(text, headerNames, required, alternatives));
    }

    static List<Row> parse(String text, Map<String, String> headerNames, Set<String> required, List<List<String>> alternatives) {
        if (text.startsWith("\uFEFF")) text = text.substring(1);
        if (text.indexOf('\0') >= 0) throw invalid("The CSV contains an invalid null character.");
        text = text.replace("\r\n", "\n").replace('\r', '\n');
        var lines = new ArrayList<Line>();
        var cells = new ArrayList<String>();
        var cell = new StringBuilder();
        boolean quoted = false;
        boolean closed = false;
        int line = 1;
        int start = 1;
        for (int i = 0; i < text.length(); i++) {
            char c = text.charAt(i);
            if (quoted) {
                if (c != '"') cell.append(c);
                else if (i + 1 < text.length() && text.charAt(i + 1) == '"') {
                    cell.append('"');
                    i++;
                } else {
                    quoted = false;
                    closed = true;
                }
            } else if (c == ',' || c == '\n') {
                cells.add(cell.toString().strip());
                cell.setLength(0);
                closed = false;
                if (c == '\n') {
                    addLine(lines, start, cells);
                    cells = new ArrayList<>();
                    start = line + 1;
                }
            } else if (c == '"') {
                if (closed || !cell.toString().isBlank()) throw invalid("Row " + start + ": malformed CSV quote.");
                quoted = true;
                cell.setLength(0);
            } else if (!closed) cell.append(c);
            else if (c != ' ' && c != '\t') throw invalid("Row " + start + ": unexpected text after a closing quote.");
            if (c == '\n') line++;
        }
        if (quoted) throw invalid("Row " + start + ": unclosed CSV quote.");
        cells.add(cell.toString().strip());
        addLine(lines, start, cells);
        if (lines.isEmpty()) throw invalid("The CSV does not contain a header row.");
        var headers = new ArrayList<String>();
        var rawHeaders = new HashSet<String>();
        var canonicalHeaders = new HashSet<String>();
        for (String raw : lines.get(0).cells()) {
            String normalized = normalizeHeader(raw);
            if (normalized.isEmpty()) throw invalid("The CSV contains a blank column header.");
            if (!rawHeaders.add(normalized)) {
                throw invalid("The CSV contains more than one column named '" + normalized + "'. Please retain only one.");
            }
            String key = headerNames.get(normalized);
            if (key == null) throw invalid("The column '" + raw + "' is not supported by the selected Record Type.");
            if (!canonicalHeaders.add(key)) {
                throw invalid("The CSV contains more than one column named '" + key + "'. Please retain only one.");
            }
            headers.add(key);
        }
        var missing = required.stream().filter(key -> !headers.contains(key)).sorted().toList();
        if (missing.size() == 1) throw invalid("The required column '" + missing.get(0) + "' is missing from the CSV file.");
        if (!missing.isEmpty()) {
            throw invalid("The required columns " + String.join(", ", missing.stream().map(key -> "'" + key + "'").toList())
                + " are missing from the CSV file.");
        }
        for (var group : alternatives) {
            if (group.stream().noneMatch(headers::contains)) throw invalid("Include " + String.join(" or ", group) + ".");
        }
        if (lines.size() == 1) throw invalid("The attached CSV does not contain any data records.");
        return lines.subList(1, lines.size()).stream().map(record -> {
            var values = new LinkedHashMap<String, Object>();
            for (int i = 0; i < Math.min(headers.size(), record.cells().size()); i++) {
                if (!record.cells().get(i).isEmpty()) values.put(headers.get(i), record.cells().get(i));
            }
            return new Row(record.number(), values, record.cells().size() != headers.size());
        }).toList();
    }

    private static void addLine(List<Line> lines, int number, List<String> cells) {
        if (cells.stream().anyMatch(value -> !value.isBlank())) lines.add(new Line(number, cells));
        if (lines.size() > MAX_ROWS + 1) throw invalid("Use at most 1,000 records per CSV.");
    }

    private static ResponseStatusException invalid(String message) {
        return new ResponseStatusException(HttpStatus.BAD_REQUEST, message);
    }
}
