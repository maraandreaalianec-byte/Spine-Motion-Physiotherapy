package ph.spinemotion;

import jakarta.servlet.http.*;
import org.springframework.transaction.annotation.Transactional;
import org.springframework.web.bind.annotation.*;
import java.util.*;

@RestController
@RequestMapping("/api")
public class ClinicNotesApi {
    private final TreatmentNotes treatmentNotes;
    private final ClinicSupport support;

    ClinicNotesApi(TreatmentNotes treatmentNotes, ClinicSupport support) {
        this.treatmentNotes = treatmentNotes;
        this.support = support;
    }

    @GetMapping("/records/notes")
    public List<Map<String, Object>> notes(@RequestParam(name = "patientId", required = false) Long patientId,
        HttpServletRequest request) {
        var user = support.actor(request);
        support.access("notes", user, false);
        support.log(user, "READ", "notes", null, null, null);
        return treatmentNotes.list(patientId);
    }

    @GetMapping("/records/notes/{noteId}")
    public Map<String, Object> treatmentNote(@PathVariable long noteId, HttpServletRequest request) {
        var user = support.actor(request);
        support.access("notes", user, false);
        var note = treatmentNotes.detail(noteId);
        support.log(user, "READ", "notes", noteId, null, null);
        return note;
    }

    @GetMapping("/records/notes/appointment-links")
    public List<Map<String, Object>> treatmentNoteLinks(HttpServletRequest request) {
        support.access("notes", support.actor(request), false);
        return treatmentNotes.appointmentLinks();
    }

    @GetMapping("/records/notes/options")
    public Map<String, Object> treatmentNoteOptions(
        @RequestParam(name = "patientId", required = false) Long patientId,
        @RequestParam(name = "patientsOnly", defaultValue = "false") boolean patientsOnly,
        HttpServletRequest request) {
        var user = support.actor(request);
        support.access("notes", user, true);
        support.access("patients", user, false);
        support.access("appointments", user, false);
        boolean programs = support.owner(user) || Set.of("view", "edit").contains(
            Objects.toString(((Map<?, ?>) user.get("permissions")).get("programs"), "none"));
        return treatmentNotes.options(programs, patientId, patientsOnly);
    }

    @PostMapping("/records/notes/import")
    @Transactional
    public Map<String, Long> importTreatmentNote(@RequestBody Map<String, Object> input, HttpServletRequest request) {
        var user = support.actor(request);
        if (!support.owner(user)) throw support.denied();
        long id = treatmentNotes.save(null, input, user, true);
        support.log(user, "IMPORT", "notes", id, null, null);
        return Map.of("id", id);
    }

    @PostMapping("/records/notes/{noteId}/amendments")
    @Transactional
    public Map<String, Long> amendTreatmentNote(@PathVariable long noteId, @RequestBody Map<String, Object> input,
        HttpServletRequest request) {
        var user = support.actor(request);
        support.access("notes", user, true);
        long amendmentId = treatmentNotes.amend(noteId, input, user);
        support.log(user, "AMEND", "notes", noteId, null, Map.of("amendment_id", amendmentId));
        return Map.of("id", amendmentId);
    }

    @GetMapping("/patient/treatment-summaries")
    public List<Map<String, Object>> patientTreatmentSummaries(HttpServletRequest request) {
        var user = support.actor(request);
        if (!support.patient(user) || user.get("patient_id") == null) throw support.denied();
        return treatmentNotes.shared(user.get("patient_id"));
    }
}
