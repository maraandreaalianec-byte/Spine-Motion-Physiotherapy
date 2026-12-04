package ph.spinemotion;

import tools.jackson.core.JacksonException;
import tools.jackson.core.type.TypeReference;
import tools.jackson.databind.ObjectMapper;
import jakarta.servlet.http.*;
import org.slf4j.LoggerFactory;
import org.springframework.dao.DataIntegrityViolationException;
import org.springframework.http.*;
import org.springframework.jdbc.core.*;
import org.jspecify.annotations.Nullable;
import java.security.MessageDigest;
import java.security.NoSuchAlgorithmException;
import org.springframework.transaction.annotation.Transactional;
import org.springframework.transaction.support.TransactionTemplate;
import org.springframework.web.bind.annotation.*;
import org.springframework.web.multipart.MultipartFile;
import org.springframework.web.server.ResponseStatusException;
import java.util.*;
import java.math.BigDecimal;
import java.time.*;

@RestController
@RequestMapping("/api")
public class ClinicImportApi {
    private final JdbcTemplate db;
    private final ObjectMapper json;
    private final TransactionTemplate tx;
    private final TreatmentNotes treatmentNotes;
    private final ClinicSupport support;
    private final ClinicFinanceApi finance;
    private final ClinicAccountsApi accounts;
    private final ClinicAppointmentsApi appointments;
    private final ClinicRecordQueries queries;
    private final ClinicApi records;

    ClinicImportApi(JdbcTemplate db, ObjectMapper json, TransactionTemplate tx,
            TreatmentNotes treatmentNotes, ClinicSupport support, ClinicFinanceApi finance,
            ClinicAccountsApi accounts, ClinicAppointmentsApi appointments, ClinicRecordQueries queries,
            ClinicApi records) {
        this.db = db;
        this.json = json;
        this.tx = tx;
        this.treatmentNotes = treatmentNotes;
        this.support = support;
        this.finance = finance;
        this.accounts = accounts;
        this.appointments = appointments;
        this.queries = queries;
        this.records = records;
    }

    private static final Set<String> IMPORT_TYPES = Set.of(
        "patients", "services", "appointments", "expenses", "income", "categories", "notes", "bills", "payments");
    private static final List<String> IMPORT_ORDER = List.of(
        "patients", "appointments", "notes", "bills", "payments", "expenses", "services", "categories", "income");
    private static final Set<String> IMPORT_REFERENCE_TYPES = Set.of("patients", "appointments", "bills", "services", "categories", "programs");

    @GetMapping("/imports/schema")
    public Map<String, List<Map<String, Object>>> importSchema(HttpServletRequest request) {
        importOwner(request);
        var schema = new LinkedHashMap<String, List<Map<String, Object>>>();
        for (String type : IMPORT_ORDER) schema.put(type, batchImportFields(type));
        return schema;
    }

    @GetMapping("/imports/sources")
    public List<String> importSources(HttpServletRequest request) {
        importOwner(request);
        return db.queryForList("""
            SELECT source FROM (
                SELECT source FROM import_record_mappings
                UNION
                SELECT new_value->>'source' AS source FROM audit_log
                WHERE action='IMPORT_BATCH' AND new_value->>'status'='committed'
                  AND NULLIF(new_value->>'source','') IS NOT NULL
            ) sources
            ORDER BY source
            """, String.class);
    }

    private Map<String, Object> importOwner(HttpServletRequest request) {
        var user = support.actor(request);
        if (!support.owner(user)) throw support.denied();
        return user;
    }

    private List<Map<String, Object>> batchImportFields(String type) {
        if (!IMPORT_TYPES.contains(type)) throw support.bad("This record type cannot be imported.");
        var result = new ArrayList<Map<String, Object>>();
        for (var field : support.fields(type)) {
            var copy = new LinkedHashMap<>(field);
            String key = String.valueOf(copy.get("key"));
            if (("notes".equals(type) && "appointment_id".equals(key))
                || ("bills".equals(type) && Set.of("patient_id", "amount").contains(key))) copy.put("required", true);
            if ("appointments".equals(type) && Set.of("patient_id", "service_id").contains(key)) copy.put("required", false);
            result.add(copy);
        }
        if ("appointments".equals(type)) {
            result.add(Map.of("key", "patient_name", "label", "Patient name", "type", "refName", "ref", "patients"));
            result.add(Map.of("key", "service_name", "label", "Service name", "type", "refName", "ref", "services"));
        }
        if ("payments".equals(type)) result.add(Map.of("key", "patient_id", "label", "Patient", "type", "ref", "ref", "patients"));
        if ("notes".equals(type)) result.add(Map.of("key", "program_id", "label", "Exercise program", "type", "ref", "ref", "programs"));
        result.add(Map.of("key", "source_id", "label", "External record ID", "type", "text"));
        return result;
    }

    private String importSource(String source) {
        if (!source.matches("[a-z0-9][a-z0-9_-]{0,63}")) throw support.bad("Use a source name of up to 64 lowercase letters, digits, hyphens or underscores.");
        return source;
    }

    private String externalId(Object value) {
        String key = Objects.toString(value, "");
        if (key.isBlank() || key.length() > 128 || key.matches("(?s).*[\\p{Cc}\\p{Cf}].*")) throw support.bad("Enter a valid external identifier of up to 128 characters.");
        return key;
    }

    private record ImportKey(String type, String external, @Nullable String column, @Nullable Integer line) {
        ImportKey(String type, String external) { this(type, external, null, null); }
    }
    private record ImportMapping(String type, String external, String id, @Nullable String column, @Nullable Integer line) {}
    private record ImportIssue(String kind, String message) {}
    private record ImportRow(int line, String external, Map<String, Object> values, String fingerprint,
        List<Map<String, String>> references, List<ImportIssue> issues) {
        boolean ready() { return issues.stream().allMatch(issue -> "warning".equals(issue.kind())); }
    }

    private record ImportPlan(String revision, List<ImportRow> rows) {
        private static boolean rowReady(@Nullable ImportRow row) {
            return Objects.requireNonNull(row).ready();
        }

        boolean ready() { return rows.stream().allMatch(ImportPlan::rowReady); }
        long count(String kind) {
            return rows.stream().filter(row -> row.issues().stream().anyMatch(issue -> kind.equals(issue.kind()))).count();
        }
        Map<String, Object> report() {
            var reportRows = rows.stream().map(row -> Map.of("line", row.line(), "ready", row.ready(),
                "issues", row.issues(), "references", row.references())).toList();
            long valid = rows.stream().filter(ImportPlan::rowReady).count();
            return Map.of("revision", revision, "ready", ready(), "rows", reportRows, "total", rows.size(),
                "valid", valid, "invalid", rows.size() - valid, "warnings", count("warning"),
                "duplicates", count("duplicate"), "unresolved", count("reference"));
        }
    }

    private String importReferenceSql(String type) {
        return switch (type) {
            case "patients" -> """
                SELECT id,name,name AS summary,concat_ws(' · ',name,'born '||birth_date::text,'mobile ending '||right(mobile,4)) AS label
                FROM patients WHERE archived_at IS NULL
                """;
            case "services" -> "SELECT id,name,name AS summary,name||' · ₱'||rate::text||CASE WHEN active THEN '' ELSE ' · inactive' END AS label FROM services";
            case "categories" -> "SELECT id,name AS summary,name||' · '||status AS label FROM categories";
            case "appointments" -> """
                SELECT a.id,p.name||' · '||a.visit_date||' '||to_char(a.visit_time,'FMHH12:MI AM') AS summary,
                    p.name||' · '||a.visit_date||' '||to_char(a.visit_time,'FMHH12:MI AM')||' · '||
                        COALESCE(a.service_name_snapshot,s.name)||' · '||a.status AS label
                FROM appointments a JOIN patients p ON p.id=a.patient_id JOIN services s ON s.id=a.service_id
                WHERE p.archived_at IS NULL
                """;
            case "bills" -> """
                SELECT b.id,p.name||' · billed '||b.bill_date AS summary,
                    p.name||' · visit '||a.visit_date||' '||to_char(a.visit_time,'FMHH12:MI AM')||
                    ' · billed '||b.bill_date::text||' · ₱'||b.amount::text AS label
                FROM bills b JOIN patients p ON p.id=b.patient_id JOIN appointments a ON a.id=b.appointment_id
                WHERE p.archived_at IS NULL AND b.patient_id=a.patient_id AND b.amount IS NOT NULL AND b.amount>=0
                """;
            case "programs" -> """
                SELECT ep.id,p.name||' · '||ep.name AS label FROM programs ep
                JOIN patients p ON p.id=ep.patient_id WHERE p.archived_at IS NULL
                """;
            default -> throw support.bad("Unsupported import reference type.");
        };
    }

    @GetMapping("/imports/reference-options/{type}")
    public List<Map<String, Object>> importReferenceOptions(@PathVariable String type, @RequestParam(defaultValue = "") String q,
        HttpServletRequest request) {
        importOwner(request);
        if (q.length() > 255) throw support.bad("The reference search is too long.");
        return db.queryForList("SELECT id::text AS id,label FROM (" + importReferenceSql(type)
            + ") refs WHERE strpos(lower(regexp_replace(label,'[[:space:]]+',' ','g')),lower(?))>0 OR id::text=? "
            + "ORDER BY label,refs.id LIMIT 100", q.strip().replaceAll("(?U)\\s+", " "), q.strip());
    }

    @GetMapping("/imports/reference-list/{type}")
    public List<Map<String, Object>> importReferenceList(@PathVariable String type, HttpServletRequest request) {
        importOwner(request);
        if (!Set.of("patients", "services", "appointments", "bills", "categories").contains(type)) {
            throw support.bad("A reference list is unavailable for this record type.");
        }
        return db.queryForList("SELECT id::text AS id,summary AS label FROM (" + importReferenceSql(type) + ") refs ORDER BY summary,refs.id");
    }

    @GetMapping("/imports/mappings")
    public List<Map<String, Object>> importMappings(@RequestParam String source, HttpServletRequest request) {
        importOwner(request);
        return db.queryForList("""
            SELECT record_type,source_id,record_id::text AS record_id FROM import_record_mappings
            WHERE source=? ORDER BY record_type,source_id
            """, importSource(source));
    }

    private Map<ImportKey, Long> submittedImportMappings(String mappings) {
        if (mappings.length() > 600_000) throw support.bad("Too many mappings in this import.");
        List<ImportMapping> entries;
        try {
            entries = json.readValue(mappings, new TypeReference<>() {});
        } catch (JacksonException e) {
            throw support.bad("The supplied reference mappings are invalid.");
        }
        if (entries == null || entries.size() > 3000) throw support.bad("Use at most 3,000 reference mappings in a batch.");
        var result = new LinkedHashMap<ImportKey, Long>();
        for (var mapping : entries) {
            if (mapping == null || mapping.type() == null || !IMPORT_REFERENCE_TYPES.contains(mapping.type())) {
                throw support.bad("Unsupported import reference type.");
            }
            String external = Objects.toString(mapping.external(), "");
            String column = mapping.column();
            Integer line = mapping.line();
            if (column == null) {
                if (line != null) throw support.bad("A row mapping requires a reference column.");
                externalId(external);
            } else {
                String prefix = switch (mapping.type()) {
                    case "patients" -> "patient_";
                    case "services" -> "service_";
                    default -> throw support.bad("Row mapping is only supported for appointment patients and services.");
                };
                if ((!column.equals(prefix + "id") && !column.equals(prefix + "name")) || (line != null && line < 2)) {
                    throw support.bad("Invalid appointment reference mapping.");
                }
                if (!external.isEmpty() || line == null) {
                    if (column.endsWith("_name")) importReferenceName(external);
                    else externalId(external);
                }
            }
            long clinicId = support.id(mapping.id());
            if (clinicId < 1 || result.putIfAbsent(new ImportKey(mapping.type(), external, column, line), clinicId) != null) {
                throw support.bad("An external identifier has multiple mappings. Select one clinic record.");
            }
        }
        return result;
    }

    private String importDigest(Object value) {
        try {
            return HexFormat.of().formatHex(MessageDigest.getInstance("SHA-256").digest(json.writeValueAsBytes(value)));
        } catch (NoSuchAlgorithmException | JacksonException e) {
            throw new IllegalStateException(e);
        }
    }

    private String importFingerprint(Map<String, Object> normalized) {
        var byField = new TreeMap<String, String>();
        normalized.forEach((key, value) -> {
            if (value != null) byField.put(key, value instanceof BigDecimal number ? number.stripTrailingZeros().toPlainString()
                : value.toString().replace("\r\n", "\n").toLowerCase(Locale.ROOT));
        });
        return importDigest(byField);
    }

    private boolean previouslyImported(String type, String fingerprint) {
        return support.counted("""
            SELECT count(*) FROM audit_log WHERE action='IMPORT' AND record_type=? AND new_value->>'fingerprint'=?
            """, type, fingerprint) > 0;
    }

    private ImportCsv.File batchCsv(String type, MultipartFile file) {
        var columns = batchImportFields(type);
        var required = new LinkedHashSet<String>();
        for (var column : columns) {
            String key = column.get("key").toString();
            if (support.truth(column.get("required"))) required.add(key);
        }
        var alternatives = "appointments".equals(type)
            ? List.of(List.of("patient_id", "patient_name"), List.of("service_id", "service_name")) : List.<List<String>>of();
        return ImportCsv.read(file, ImportCsv.headerNames(type, columns), required, alternatives);
    }

    private ImportPlan planImport(String type, String source, ImportCsv.File file, Map<ImportKey, Long> submitted, Object actorId,
                                  boolean clinicIds) {
        var stored = new HashMap<ImportKey, Long>();
        db.queryForList("SELECT record_type,source_id,record_id FROM import_record_mappings WHERE source=?", source)
            .forEach(mapping -> stored.put(new ImportKey(mapping.get("record_type").toString(), mapping.get("source_id").toString()),
                support.id(mapping.get("record_id"))));
        var resolved = new HashMap<ImportKey, Optional<Map<String, Object>>>();
        var byName = new HashMap<ImportKey, List<Map<String, Object>>>();
        var seen = new HashMap<String, Integer>();
        var paid = new HashMap<Long, BigDecimal>();
        var rows = new ArrayList<ImportRow>();
        var columns = batchImportFields(type);
        for (var csvRow : file.rows()) {
            var values = new LinkedHashMap<>(csvRow.values());
            String external = Objects.toString(values.remove("source_id"), "");
            var issues = new ArrayList<ImportIssue>();
            var references = new ArrayList<Map<String, String>>();
            String fingerprint = "";
            if (csvRow.wrongWidth()) issues.add(new ImportIssue("error", "The number of fields differs from the header."));
            if (values.values().stream().mapToInt(value -> value.toString().length()).sum() > 250_000) {
                issues.add(new ImportIssue("error", "This CSV row is too large."));
            }
            if (!external.isEmpty()) {
                try {
                    externalId(external);
                    Long mapped = stored.get(new ImportKey(type, external));
                    if (mapped != null) issues.add(new ImportIssue("duplicate", "This external record was already mapped to clinic record #" + mapped + "."));
                } catch (ResponseStatusException e) {
                    issues.add(new ImportIssue("error", e.getReason()));
                }
            }
            if ("appointments".equals(type)) {
                for (String entity : List.of("patient", "service")) {
                    resolveAppointmentReference(entity, csvRow.line(), clinicIds, values, stored, submitted, resolved, byName, references, issues);
                }
            }
            for (var column : columns) {
                String key = column.get("key").toString();
                if ("appointments".equals(type) && Set.of("patient_id", "service_id", "patient_name", "service_name").contains(key)) continue;
                Object value = values.get(key);
                if (value == null) {
                    if (support.truth(column.get("required"))) issues.add(new ImportIssue("error", column.get("label") + " is required."));
                    continue;
                }
                try {
                    switch (column.get("type").toString()) {
                        case "ref" -> resolveImportReference(key, column.get("ref").toString(), externalId(value), values,
                            stored, submitted, resolved, references, issues);
                        case "date" -> values.put(key, ImportCsv.parseDate(value.toString(), column.get("label").toString()).toString());
                        case "time" -> values.put(key, ImportCsv.parseTime(value.toString()).toString());
                        case "checkbox" -> {
                            String consent = value.toString().toLowerCase(Locale.ROOT);
                            if (!Set.of("true","1","yes","false","0","no").contains(consent)) throw support.bad("Use TRUE or FALSE for consent.");
                            values.put(key, Set.of("true","1","yes").contains(consent));
                        }
                        case "number" -> {
                            if (!value.toString().matches("[0-9]{1,12}(\\.[0-9]{1,2})?")) {
                                throw support.bad("Enter a nonnegative " + column.get("label") + " with up to two decimal places.");
                            }
                        }
                        default -> { }
                    }
                } catch (ResponseStatusException e) {
                    issues.add(new ImportIssue("error", e.getReason()));
                }
            }
            if (issues.isEmpty()) {
                try {
                    if ("payments".equals(type) && "Bank transfer".equalsIgnoreCase(Objects.toString(values.get("method"), ""))) {
                        values.put("method", "Bank transfer");
                    }
                    if ("payments".equals(type) && "Cash".equals(values.get("method"))) values.remove("reference_no");
                    var normalized = support.clean(type, values, true);
                    fingerprint = importFingerprint(normalized);
                    var keys = new ArrayList<>(List.of("fingerprint:" + fingerprint));
                    if (!external.isEmpty()) keys.add("source:" + external);
                    if (previouslyImported(type, fingerprint)) throw support.importConflict();
                    checkImportBusinessRules(type, values, normalized, keys, paid, issues);
                    for (String key : keys) {
                        Integer previous = seen.get(key);
                        if (previous != null) throw support.duplicateImport("Conflicts with CSV row " + previous + ".");
                    }
                    for (String key : keys) seen.put(key, csvRow.line());
                    if ("payments".equals(type)) {
                        long billId = support.id(values.get("bill_id"));
                        BigDecimal amount = finance.paymentAmount(values.get("amount"));
                        BigDecimal previous = paid.get(billId);
                        paid.put(billId, previous == null ? amount : previous.add(amount));
                    }
                } catch (ResponseStatusException e) {
                    issues.add(new ImportIssue(e instanceof ClinicSupport.ImportDuplicate ? "duplicate" : "error",
                        Objects.toString(e.getReason(), "Check the values in this row.")));
                }
            }
            rows.add(new ImportRow(csvRow.line(), external, values, fingerprint, references, issues));
        }
        String revision = importDigest(List.of(actorId, type, source, clinicIds, file.name(), rows));
        return new ImportPlan(revision, rows);
    }

    private void resolveImportReference(String column, String type, String external, Map<String, Object> values,
        Map<ImportKey, Long> stored, Map<ImportKey, Long> submitted,
        Map<ImportKey, Optional<Map<String, Object>>> resolved, List<Map<String, String>> references, List<ImportIssue> issues) {
        var key = new ImportKey(type, external);
        Long saved = stored.get(key);
        Long manual = submitted.get(key);
        Long chosen = saved == null ? manual : saved;
        var reference = new TreeMap<>(Map.of("column", column, "type", type, "external", external));
        references.add(reference);
        if (manual != null && saved != null && !manual.equals(saved)) {
            issues.add(new ImportIssue("reference", "This external identifier already has a different saved mapping."));
        } else if (chosen == null) {
            issues.add(new ImportIssue("reference", "No saved mapping exists for external " + column + " ID " + external
                + ". Import the related record first under the same source, or correct the CSV to use a verified reference."));
        } else {
            var match = cachedImportReference(type, chosen, resolved);
            if (match.isEmpty()) {
                issues.add(new ImportIssue("reference", "The mapped " + column + " is missing or unavailable."));
            } else {
                reference.put("id", chosen.toString());
                reference.put("label", match.get().get("label").toString());
                values.put(column, chosen);
            }
        }
    }

    private Optional<Map<String, Object>> cachedImportReference(String type, long id,
            Map<ImportKey, Optional<Map<String, Object>>> resolved) {
        return resolved.computeIfAbsent(new ImportKey(type, Long.toString(id)), ignored -> db.queryForList(
            "SELECT * FROM (" + importReferenceSql(type) + ") refs WHERE id=?", id).stream().findFirst());
    }

    private String importReferenceName(String raw) {
        if (raw.length() > 255 || raw.matches("(?s).*[\\p{Cc}\\p{Cf}&&[^\\t]].*")) {
            throw support.bad("Enter a name of up to 255 characters without control characters.");
        }
        return accounts.normalizePatientName(raw);
    }

    private boolean useClinicIds(String type, String mode) {
        if ("external".equals(mode)) return false;
        if ("appointments".equals(type) && "clinic".equals(mode)) return true;
        throw support.bad("Choose whether the appointment IDs are external references or current clinic IDs.");
    }

    private void resolveAppointmentReference(String entity, int line, boolean clinicIds, Map<String, Object> values,
        Map<ImportKey, Long> stored, Map<ImportKey, Long> submitted, Map<ImportKey, Optional<Map<String, Object>>> resolved,
        Map<ImportKey, List<Map<String, Object>>> byName, List<Map<String, String>> references, List<ImportIssue> issues) {
        boolean patient = "patient".equals(entity);
        String type = patient ? "patients" : "services";
        String label = patient ? "Patient" : "Service";
        String idColumn = entity + "_id";
        String nameColumn = entity + "_name";
        String identifier = Objects.toString(values.remove(idColumn), "");
        String rawName = Objects.toString(values.remove(nameColumn), "");
        boolean hasId = !identifier.isEmpty();
        String column = hasId ? idColumn : nameColumn;
        String original = hasId ? identifier : rawName;
        var reference = new TreeMap<>(Map.of("column", column, "type", type, "external", original,
            "search", rawName, "persist", "false"));
        references.add(reference);

        String name;
        try {
            if (hasId) externalId(identifier);
            name = rawName.isEmpty() ? "" : importReferenceName(rawName);
        } catch (ResponseStatusException invalid) {
            reference.put("canMap", "false");
            issues.add(new ImportIssue("error", label + ": " + invalid.getReason()));
            return;
        }

        var externalKey = new ImportKey(type, identifier);
        boolean externalIdMode = hasId && !clinicIds;
        Long saved = externalIdMode ? stored.get(externalKey) : null;
        Long shared = submitted.get(new ImportKey(type, original, column, null));
        if (shared == null && externalIdMode) shared = submitted.get(externalKey);
        Long rowChoice = submitted.get(new ImportKey(type, original, column, line));
        Long manual = rowChoice == null ? shared : rowChoice;
        if (externalIdMode && shared != null && rowChoice != null && !shared.equals(rowChoice)) {
            issues.add(new ImportIssue("reference", "The row selection conflicts with the shared mapping for this external " + entity + " ID."));
            return;
        }
        if (saved != null && manual != null && !saved.equals(manual)) {
            issues.add(new ImportIssue("reference", "This " + entity + " identifier already has a different saved mapping."));
            return;
        }

        Optional<Map<String, Object>> match = Optional.empty();
        if (hasId) {
            Long direct = clinicIds ? clinicReferenceId(identifier) : saved;
            if (direct != null) match = cachedImportReference(type, direct, resolved);
            if (match.isPresent() && manual != null && support.id(match.get().get("id")) != manual) {
                issues.add(new ImportIssue("reference", "The " + entity + " ID and selected record conflict. Correct the CSV or choose the same record."));
                return;
            }
        }

        if (match.isEmpty() && manual != null) {
            match = cachedImportReference(type, manual, resolved);
            if (match.isEmpty()) {
                issues.add(new ImportIssue("reference", "The selected " + entity + " is unavailable. Select an eligible record."));
                return;
            }
        }

        if (!hasId && !name.isEmpty()) {
            var matches = byName.computeIfAbsent(new ImportKey(type, name.toLowerCase(Locale.ROOT)), ignored -> db.queryForList(
                "SELECT id,name,label FROM (" + importReferenceSql(type) + ") refs "
                + "WHERE lower(btrim(regexp_replace(name,'[[:space:]]+',' ','g')))=lower(?) ORDER BY id LIMIT 2", name));
            if (manual == null && matches.size() == 1) match = Optional.of(matches.get(0));
            if (manual == null && matches.size() > 1) {
                issues.add(new ImportIssue("reference", "Multiple " + type + " match the supplied name. Include a verified ID or correct the name to identify one record."));
                reference.put("ambiguous", "true");
                return;
            }
            if (manual != null && !matches.isEmpty() && match.isPresent()
                    && !name.equalsIgnoreCase(accounts.normalizePatientName(match.get().get("name").toString()))) {
                issues.add(new ImportIssue("reference", "Select a " + entity + " that matches the supplied name."));
                return;
            }
        }

        if (match.isEmpty()) {
            String nextStep = patient
                ? "Import or register this patient first, or include the exact unique patient name in the CSV."
                : "Add the service under Services and Rates first, or include its exact unique name in the CSV.";
            String reason;
            if (hasId) {
                reason = clinicIds ? label + " ID " + identifier + " was not found among eligible clinic records."
                    : saved != null ? "The saved " + entity + " mapping is unavailable."
                    : label + " ID " + identifier + " is not mapped for this source.";
            } else {
                reason = name.isEmpty() ? label + " ID or name is required." : label + " not found.";
            }
            issues.add(new ImportIssue("reference", reason + " " + nextStep));
            return;
        }

        var target = match.get();
        if (hasId && !name.isEmpty() && !name.equalsIgnoreCase(accounts.normalizePatientName(target.get("name").toString()))) {
            if (saved != null || clinicIds && manual == null) reference.put("canMap", "false");
            issues.add(new ImportIssue("reference", label + " ID and name identify different records. Correct the ID or name before importing."));
            return;
        }
        long chosen = support.id(target.get("id"));
        reference.put("id", Long.toString(chosen));
        reference.put("label", target.get("label").toString());
        if (externalIdMode && (saved != null || rowChoice == null && shared != null)) reference.put("persist", "true");
        values.put(idColumn, chosen);
    }

    private @Nullable Long clinicReferenceId(String identifier) {
        if (!identifier.matches("[0-9]+")) return null;
        try {
            long id = Long.parseLong(identifier);
            return id > 0 ? id : null;
        } catch (NumberFormatException error) {
            return null;
        }
    }

    private void checkImportBusinessRules(String type, Map<String, Object> values, Map<String, Object> normalized,
        List<String> keys, Map<Long, BigDecimal> paid, List<ImportIssue> issues) {
        switch (type) {
            case "patients" -> {
                accounts.requirePatientConsent(normalized);
                accounts.matchingPatient(normalized, null).ifPresent(match -> {
                    throw support.duplicateImport("Already matches patient #" + match
                        + ". The existing patient was not changed; use its verified clinic ID in dependent CSV records.");
                });
                String identity = accounts.normalizePatientName(normalized.get("name").toString()).toLowerCase(Locale.ROOT)
                    + ":" + normalized.get("birth_date") + ":";
                String digits = normalized.get("mobile").toString().replaceAll("[^0-9]", "");
                keys.add(identity + digits.substring(digits.length() - 10));
                if (normalized.get("email") instanceof String email) keys.add(identity + email.toLowerCase(Locale.ROOT));
                issues.add(new ImportIssue("warning", "A new patient login will require a password change at first sign-in."));
            }
            case "appointments" -> {
                validateImportedAppointment(normalized, false);
                keys.add("visit:" + normalized.get("patient_id") + ":" + normalized.get("service_id") + ":"
                    + normalized.get("visit_date") + ":" + normalized.get("visit_time"));
                if (openImportedAppointment(normalized)) keys.add("slot:" + normalized.get("visit_date") + ":" + normalized.get("visit_time"));
            }
            case "notes", "bills" -> {
                long appointmentId = support.id(normalized.get("appointment_id"));
                var visit = support.row("SELECT patient_id,status,visit_date FROM appointments WHERE id=?", appointmentId);
                if (!Objects.equals(visit.get("patient_id"), normalized.get("patient_id"))) throw support.bad("The appointment belongs to a different patient.");
                String status = visit.get("status").toString();
                keys.add("appointment:" + appointmentId);
                var existing = db.queryForList("SELECT id FROM " + type + " WHERE appointment_id=? ORDER BY id LIMIT 1", appointmentId);
                if (!existing.isEmpty()) throw support.duplicateImport("This appointment already has " + ("bills".equals(type) ? "bill #" : "treatment note #") + existing.get(0).get("id") + ".");
                if ("notes".equals(type)) {
                    if (!Set.of("Scheduled","Completed").contains(status)) throw support.bad("Choose a Scheduled or Completed appointment.");
                    LocalDate date = (LocalDate) normalized.get("session_date");
                    if (!date.equals(support.localDate(visit.get("visit_date"))) || date.isAfter(LocalDate.now(ClinicSupport.CLINIC_TIME_ZONE))) {
                        throw support.bad("The session date must match the appointment date and be today or earlier.");
                    }
                    if (List.of("subjective","objective","assessment","plan").stream().anyMatch(key -> values.get(key).toString().length() > 12000)) {
                        throw support.bad("Each SOAP field must be 12,000 characters or fewer.");
                    }
                    if (values.get("program_id") != null && support.counted("SELECT count(*) FROM programs WHERE id=? AND patient_id=?",
                        values.get("program_id"), normalized.get("patient_id")) == 0) throw support.bad("The exercise program belongs to a different patient.");
                    issues.add(new ImportIssue("warning", "The treatment note will be a private draft for clinical review."));
                } else {
                    if (!"Completed".equals(status)) throw support.bad("Choose a Completed appointment for this bill.");
                    if (support.localDate(normalized.get("due_date")).isBefore(support.localDate(normalized.get("bill_date")))) {
                        throw support.bad("Due date cannot be earlier than the bill date.");
                    }
                    BigDecimal discount = support.dec(normalized.getOrDefault("discount", BigDecimal.ZERO));
                    if (discount.compareTo(support.dec(normalized.get("amount"))) > 0) throw support.bad("Discount cannot exceed the original bill amount.");
                    if (discount.signum() > 0 && normalized.get("discount_type") == null) {
                        issues.add(new ImportIssue("warning", "Discount is preserved without a discount classification from the source."));
                    }
                    if (discount.signum() > 0 && "Others".equals(normalized.get("discount_type"))) {
                        String description = Objects.toString(normalized.get("discount_source"), "");
                        if (description.isBlank() || description.matches("(?s).*[\\p{Cc}\\p{Cf}].*")) throw support.bad("Enter a valid discount source for Others.");
                    }
                }
            }
            case "payments" -> validateImportedPayment(values, keys, paid);
            case "expenses", "income" -> {
                if (support.dec(normalized.get("amount")).signum() <= 0) throw support.bad("Amount must be greater than zero.");
                if ("income".equals(type) && "Patient payment".equalsIgnoreCase(normalized.get("source").toString())) {
                    throw support.bad("Import patient payments through Payment History. Their income is linked automatically.");
                }
                if ("expenses".equals(type)) {
                    if (values.get("receipt_name") != null) {
                        issues.add(new ImportIssue("warning", "The source receipt filename is kept as a reference. Receipt files are uploaded separately."));
                    }
                }
                var comparable = new LinkedHashMap<>(normalized);
                comparable.remove("receipt_name");
                if (matchingImportedRecord(type, support.fields(type).stream().map(f -> f.get("key").toString())
                    .filter(key -> !key.equals("receipt_name")).toList(), comparable)) throw support.importConflict();
            }
            case "services", "categories" -> {
                String label = normalized.get("name").toString();
                var existing = db.queryForList("SELECT id FROM " + type + " WHERE lower(btrim(name))=lower(?) ORDER BY id LIMIT 1", label);
                if (!existing.isEmpty()) throw support.duplicateImport("This name already exists as clinic record #" + existing.get(0).get("id") + ".");
                if (label.codePoints().noneMatch(Character::isLetterOrDigit) || label.codePoints().anyMatch(Character::isISOControl)) {
                    throw support.bad("Enter a valid record name.");
                }
                keys.add("name:" + label.toLowerCase(Locale.ROOT));
            }
            default -> throw support.bad("This record type cannot be imported.");
        }
    }

    private boolean openImportedAppointment(Map<String, Object> appointment) {
        return Set.of("Pending", "Scheduled").contains(appointment.get("status"));
    }

    private void validateImportedAppointment(Map<String, Object> values, boolean locking) {
        var date = (LocalDate) values.get("visit_date");
        var time = (LocalTime) values.get("visit_time");
        String status = values.get("status").toString();
        if (locking) {
            db.queryForList("SELECT pg_advisory_xact_lock(hashtext('spine_motion.appointments'), "
                + "hashtext(CAST(CAST(? AS date) AS text) || 'T' || CAST(CAST(? AS time) AS text)))", date, time);
        }
        var existing = db.queryForList("""
            SELECT id FROM appointments WHERE patient_id=? AND service_id=? AND visit_date=? AND visit_time=?
            ORDER BY id LIMIT 1
            """, values.get("patient_id"), values.get("service_id"), date, time);
        if (!existing.isEmpty()) throw support.duplicateImport("This visit matches appointment #" + existing.get(0).get("id") + ".");
        if (openImportedAppointment(values)) {
            if (support.counted("""
                SELECT COUNT(*) FROM appointments WHERE visit_date=? AND visit_time=? AND status IN ('Pending','Scheduled','Completed')
                """, date, time) > 0) throw support.duplicateImport("Another active or completed appointment occupies this time slot.");
            if (!LocalDateTime.of(date, time).isBefore(LocalDateTime.now(ClinicSupport.CLINIC_TIME_ZONE))) appointments.validateClinicAppointmentTime(date, time);
        }
        if (Set.of("Cancelled", "No-show").contains(status) && values.get("reason") == null) {
            throw support.bad("Enter the original reason for a Cancelled or No-show appointment.");
        }
        if ("Online".equals(values.get("visit_type"))) {
            appointments.validateMeetingLink(values.get("meeting_link"));
            appointments.requireOnlineMeetingLink(values);
        }
        var services = db.queryForList("SELECT id,name,rate FROM services WHERE id=? AND rate BETWEEN 0 AND 999999999999.99"
            + (locking ? " FOR SHARE" : ""), values.get("service_id"));
        if (services.isEmpty()) throw support.bad("Choose an existing service with a valid rate from Services and Rates.");
        values.put("service_name_snapshot", services.get(0).get("name"));
        values.put("service_rate", services.get(0).get("rate"));
        if ("In clinic".equals(values.get("visit_type"))) values.put("meeting_link", null);
    }

    private void validateImportedPayment(Map<String, Object> values, List<String> keys, Map<Long, BigDecimal> paid) {
        long billId = support.id(values.get("bill_id"));
        var bill = support.row(queries.select("bills") + " WHERE b.id=?", billId);
        if (values.get("patient_id") != null && !Objects.equals(values.get("patient_id"), bill.get("patient_id"))) {
            throw support.bad("The selected bill belongs to a different patient.");
        }
        var amount = finance.paymentAmount(values.get("amount"));
        var date = finance.paymentDate(values.get("payment_date"));
        String method = values.get("method").toString();
        String reference = Objects.toString(values.get("reference_no"), "");
        finance.validatePaymentReference(method, values.get("reference_no"), reference);
        var existing = db.queryForList("""
            SELECT id FROM payments WHERE bill_id=? AND amount=? AND payment_date=?
              AND lower(method)=lower(?) AND lower(COALESCE(btrim(reference_no),''))=lower(?)
            ORDER BY id LIMIT 1
            """, billId, amount, date, method, reference);
        if (!existing.isEmpty()) throw support.duplicateImport("Already recorded as payment #" + existing.get(0).get("id") + ".");
        if (support.counted("""
            SELECT count(*) FROM income WHERE payment_id IS NULL AND lower(btrim(source))='patient payment'
              AND lower(btrim(description))=lower(?) AND amount=? AND transaction_date=?
            """, "Payment for bill " + billId, amount, date) > 0) {
            throw support.duplicateImport("A historical income entry already refers to this payment. Reconcile it before importing.");
        }
        if (ClinicFinanceApi.REQUIRED_PAYMENT_REFERENCES.containsKey(method)) {
            var reused = db.queryForList("""
                SELECT id FROM payments WHERE reference_no IS NOT NULL AND lower(method)=lower(?)
                  AND lower(btrim(reference_no))=lower(?) ORDER BY id LIMIT 1
                """, method, reference);
            if (!reused.isEmpty()) throw support.duplicateImport("The transaction reference already belongs to payment #" + reused.get(0).get("id") + ".");
            keys.add("payment:" + method + ":" + reference.toLowerCase(Locale.ROOT));
        }
        BigDecimal balance = support.dec(bill.get("balance")).subtract(paid.getOrDefault(billId, BigDecimal.ZERO));
        if (amount.compareTo(balance) > 0) throw support.bad("This payment exceeds the bill's remaining balance after earlier CSV rows.");
    }

    @PostMapping(path = "/imports/{type}/validate", consumes = MediaType.MULTIPART_FORM_DATA_VALUE)
    @Transactional(readOnly = true)
    public Map<String, Object> validateImportBatch(@PathVariable String type, @RequestParam MultipartFile file,
        @RequestParam String source, @RequestParam(defaultValue = "[]") String mappings,
        @RequestParam(name = "reference_mode", defaultValue = "external") String referenceMode, HttpServletRequest request) {
        var actor = importOwner(request);
        return planImport(type, importSource(source), batchCsv(type, file), submittedImportMappings(mappings), actor.get("id"),
            useClinicIds(type, referenceMode)).report();
    }

    @PostMapping(path = "/imports/{type}/commit", consumes = MediaType.MULTIPART_FORM_DATA_VALUE)
    public ResponseEntity<Map<String, Object>> commitImportBatch(@PathVariable String type, @RequestParam MultipartFile file,
        @RequestParam String source, @RequestParam(defaultValue = "[]") String mappings, @RequestParam String revision,
        @RequestParam(name = "reference_mode", defaultValue = "external") String referenceMode, HttpServletRequest request) {
        var administrator = importOwner(request);
        String namespace = importSource(source);
        var csv = batchCsv(type, file);
        var submitted = submittedImportMappings(mappings);
        boolean clinicIds = useClinicIds(type, referenceMode);
        String batch = UUID.randomUUID().toString();
        var lastRow = new int[]{0};
        var duplicates = new long[]{0};
        try {
            return ResponseEntity.ok(Objects.requireNonNull(tx.execute(status -> {
                db.queryForList("SELECT pg_advisory_xact_lock(hashtextextended('spine_motion.import.batch',0))");
                var actor = importOwner(request);
                var plan = planImport(type, namespace, csv, submitted, actor.get("id"), clinicIds);
                duplicates[0] = plan.count("duplicate");
                if (!plan.ready() || !plan.revision().equals(revision)) {
                    throw new ResponseStatusException(HttpStatus.CONFLICT, "The import changed or contains rejected rows. Validate the CSV again.");
                }
                var results = new ArrayList<Map<String, Object>>();
                var credentials = new ArrayList<Map<String, Object>>();
                for (var row : plan.rows()) {
                    lastRow[0] = row.line();
                    db.queryForList("SELECT pg_advisory_xact_lock(hashtext(?),hashtext(?))", "spine_motion.import." + type, row.fingerprint());
                    if (previouslyImported(type, row.fingerprint())) throw support.importConflict();
                    checkImportBusinessRules(type, row.values(), support.clean(type, row.values(), true),
                        new ArrayList<>(), Map.of(), new ArrayList<>());
                    var saved = saveImportedRow(type, row.values(), actor);
                    long recordId = support.id(saved.get("id"));
                    for (var ref : row.references()) {
                        if (!"false".equals(ref.get("persist"))) {
                            persistImportMapping(namespace, ref.get("type"), ref.get("external"), support.id(ref.get("id")));
                        }
                    }
                    if (!row.external().isEmpty()) persistImportMapping(namespace, type, row.external(), recordId);
                    support.log(actor, "IMPORT", type, recordId, null,
                        Map.of("fingerprint", row.fingerprint(), "actor_id", actor.get("id"), "batch_id", batch, "row", row.line()));
                    results.add(Map.of("line", row.line(), "source_id", row.external(), "id", Long.toString(recordId)));
                    if (saved.get("credentials") instanceof Map<?, ?> record) {
                        credentials.add(Map.of("line", row.line(), "username", record.get("username"),
                            "temporaryPassword", record.get("temporaryPassword")));
                    }
                }
                support.log(actor, "IMPORT_BATCH", type, null, null, importAudit(batch, namespace, csv, results.size(), 0, "committed", "passed"));
                return Map.of("batch_id", batch, "status", "committed", "saved", results.size(),
                    "total", plan.rows().size(), "duplicates", duplicates[0], "invalid", 0,
                    "rows", results, "credentials", credentials);
            })));
        } catch (ResponseStatusException | DataIntegrityViolationException failure) {
            recordFailedImport(administrator, type, batch, namespace, csv, duplicates[0], "rolled_back",
                lastRow[0] == 0 ? "rejected" : "failed at row " + lastRow[0]);
            String message = failure instanceof ResponseStatusException status
                ? Objects.toString(status.getReason(), "Import failed.") : "A conflicting database record prevented the import.";
            HttpStatusCode code = failure instanceof ResponseStatusException status ? status.getStatusCode() : HttpStatus.CONFLICT;
            return ResponseEntity.status(code).body(Map.of("batch_id", batch, "status", "rolled_back", "saved", 0,
                "line", lastRow[0], "message", (lastRow[0] == 0 ? "" : "Row " + lastRow[0] + ": ") + message));
        } catch (org.springframework.dao.DataAccessException | org.springframework.transaction.TransactionException failure) {
            recordFailedImport(administrator, type, batch, namespace, csv, duplicates[0], "unconfirmed", "database error");
            return ResponseEntity.status(HttpStatus.SERVICE_UNAVAILABLE).body(Map.of("batch_id", batch, "status", "unconfirmed",
                "message", "The database could not confirm this batch. Check Audit Log and the saved ID mappings before retrying."));
        }
    }

    private void recordFailedImport(Map<String, Object> actor, String type, String batch, String source,
        ImportCsv.File csv, long duplicates, String status, String validation) {
        try {
            tx.executeWithoutResult(transaction -> {
                var details = new LinkedHashMap<>(importAudit(batch, source, csv, 0, duplicates, status, validation));
                if ("unconfirmed".equals(status)) {
                    details.remove("saved");
                    details.remove("rejected");
                }
                support.log(actor, "IMPORT_BATCH", type, null, null, details);
            });
        } catch (org.springframework.dao.DataAccessException | org.springframework.transaction.TransactionException unavailable) {
            LoggerFactory.getLogger(ClinicImportApi.class).warn("Could not record import result for batch {}", batch);
        }
    }

    private Map<String, Object> importAudit(String batch, String source, ImportCsv.File csv, int saved,
        long duplicates, String status, String validation) {
        return Map.of("batch_id", batch, "source", source, "filename", csv.name(), "submitted", csv.rows().size(),
            "saved", saved, "rejected", csv.rows().size() - saved, "duplicates", duplicates, "status", status, "validation", validation);
    }

    private void persistImportMapping(String source, String type, String external, long recordId) {
        db.update("""
            INSERT INTO import_record_mappings(source,record_type,source_id,record_id) VALUES(?,?,?,?)
            ON CONFLICT DO NOTHING
            """, source, type, external, recordId);
        if (support.counted("SELECT COUNT(*) FROM import_record_mappings WHERE source=? AND record_type=? AND source_id=? AND record_id=?",
            source, type, external, recordId) != 1) throw new ResponseStatusException(HttpStatus.CONFLICT, "An external ID was mapped differently.");
    }

    private Map<String, Object> saveImportedRow(String type, Map<String, Object> row, Map<String, Object> actor) {
        return switch (type) {
            case "patients" -> {
                long patientId = support.id(records.createRecord(type, row, actor, true).get("id"));
                yield Map.of("id", patientId, "credentials", accounts.provisionPatientAccount(patientId, row.get("name").toString(), actor, true));
            }
            case "appointments" -> {
                var values = support.clean(type, row, true);
                support.requireActivePatient(values.get("patient_id"));
                validateImportedAppointment(values, true);
                yield Map.of("id", support.insert(type, values));
            }
            case "notes" -> Map.of("id", treatmentNotes.save(null, row, actor, true, true));
            case "bills" -> finance.recordBill(actor, row, true, true);
            case "expenses" -> finance.recordExpense(actor, row, null, true);
            default -> records.createRecord(type, row, actor, true);
        };
    }

    @PostMapping("/imports/{type}")
    @Transactional
    public Map<String, Object> importRecord(@PathVariable String type, @RequestBody Map<String, Object> input,
                                            HttpServletRequest request) {
        var user = support.actor(request);
        if (!support.owner(user)) throw support.denied();
        if (!IMPORT_TYPES.contains(type)) throw support.bad("This record type cannot be imported.");
        if (input.values().stream().mapToLong(value -> Objects.toString(value, "").length()).sum() > 250_000) {
            throw support.bad("This CSV row is too large.");
        }
        var values = new LinkedHashMap<>(input);
        var allowed = support.fields(type).stream().map(field -> field.get("key").toString()).toList();
        if (!allowed.containsAll(values.keySet())) throw support.bad("Use the listed CSV column headers.");
        values.replaceAll((key, value) -> value instanceof String text ? (text.isBlank() ? null : text.strip()) : value);
        var normalized = support.clean(type, values, true);
        String fingerprint = importFingerprint(normalized);
        db.queryForList("SELECT pg_advisory_xact_lock(hashtext(?),hashtext(?))", "spine_motion.import." + type, fingerprint);
        if (previouslyImported(type, fingerprint)) throw support.importConflict();
        if ("income".equals(type) && "Patient payment".equalsIgnoreCase(normalized.get("source").toString())) {
            throw support.bad("Import patient payments through Payment History. Their income entries are recorded automatically.");
        }
        if ("patients".equals(type)) {
            var consentDate = (LocalDate) normalized.get("consent_date");
            if (consentDate.isBefore((LocalDate) normalized.get("birth_date")) || consentDate.isAfter(LocalDate.now(ClinicSupport.CLINIC_TIME_ZONE))) {
                throw support.bad("Use a consent date between the patient's birth date and today.");
            }
        }
        if (Set.of("income", "expenses", "notes").contains(type) && matchingImportedRecord(type, allowed, normalized)) {
            throw support.importConflict();
        }
        if ("appointments".equals(type) && support.counted("""
            SELECT count(*) FROM appointments WHERE patient_id=? AND service_id=? AND visit_date=? AND visit_time=?
              AND status=? AND visit_type=?
            """, normalized.get("patient_id"), normalized.get("service_id"), normalized.get("visit_date"),
            normalized.get("visit_time"), normalized.get("status"), normalized.get("visit_type")) > 0) throw support.importConflict();
        var result = records.createRecord(type, values, user, true);
        long recordId = support.id(result.get("id"));
        support.log(user, "IMPORT", type, recordId, null, Map.of("fingerprint", fingerprint, "actor_id", user.get("id")));
        return Map.of("id", recordId);
    }

    private boolean matchingImportedRecord(String type, List<String> fields, Map<String, Object> values) {
        // The table and fields come from the fixed module definitions. Compare the whole record.
        var comparisons = new ArrayList<String>();
        var arguments = new ArrayList<Object>();
        for (String field : fields) {
            Object value = values.get(field);
            String column = '"' + field + '"';
            if (value instanceof String text) {
                comparisons.add("lower(btrim(" + column + "))=lower(?)");
                arguments.add(text);
            } else {
                comparisons.add(column + " IS NOT DISTINCT FROM ?");
                arguments.add(value);
            }
        }
        return support.counted("SELECT count(*) FROM " + type + " WHERE " + String.join(" AND ", comparisons), arguments.toArray()) > 0;
    }
}
