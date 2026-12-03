package ph.spinemotion;

import org.springframework.http.HttpStatus;
import org.springframework.web.server.ResponseStatusException;
import org.springframework.web.multipart.MultipartFile;

import java.io.IOException;
import java.nio.ByteBuffer;
import java.nio.charset.CharacterCodingException;
import java.nio.charset.CodingErrorAction;
import java.nio.charset.StandardCharsets;
import java.util.*;

final class ImportCsv {
    private static final int MAX_BYTES = 2 * 1024 * 1024;
    private static final int MAX_ROWS = 1000;

    record Row(int line, Map<String, Object> values, boolean wrongWidth) {}
    record File(String name, List<Row> rows) {}
    private record Line(int number, List<String> cells) {}

    static File read(MultipartFile upload, Set<String> supported, Set<String> required, List<List<String>> alternatives) {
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
        return new File(name, parse(text, supported, required, alternatives));
    }

    static List<Row> parse(String text, Set<String> supported, Set<String> required, List<List<String>> alternatives) {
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
        if (lines.isEmpty()) throw invalid("The CSV has no header row.");
        var headers = lines.get(0).cells();
        if (new HashSet<>(headers).size() != headers.size()) throw invalid("Each CSV column header may appear only once.");
        if (!supported.containsAll(headers)) throw invalid("The CSV contains an unsupported column. Use the template for this record type.");
        var missing = required.stream().filter(key -> !headers.contains(key)).sorted().toList();
        if (!missing.isEmpty()) throw invalid("Missing required columns: " + String.join(", ", missing) + ".");
        for (var group : alternatives) {
            if (group.stream().noneMatch(headers::contains)) throw invalid("Include " + String.join(" or ", group) + ".");
        }
        if (lines.size() == 1) throw invalid("The CSV has no record rows.");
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
