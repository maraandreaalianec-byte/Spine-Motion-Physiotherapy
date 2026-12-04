package ph.spinemotion;

import org.springframework.jdbc.core.JdbcTemplate;
import org.springframework.security.crypto.password.PasswordEncoder;
import org.springframework.security.web.context.HttpSessionSecurityContextRepository;
import tools.jackson.databind.ObjectMapper;

final class ClinicApiFixture {
    final ClinicApi records;
    final ClinicAuthApi auth;
    final ClinicAppointmentsApi appointments;
    final ClinicMessagesApi messages;
    final ClinicPatientsApi patients;
    final ClinicSystemApi system;

    ClinicApiFixture(JdbcTemplate db, PasswordEncoder encoder, ObjectMapper json,
            HttpSessionSecurityContextRepository sessions) throws Exception {
        var support = new ClinicSupport(db, json, encoder);
        var notes = new TreatmentNotes(db);
        var exercises = new ClinicExerciseApi(db, support);
        messages = new ClinicMessagesApi(db, support);
        var queries = new ClinicRecordQueries(db, notes, support, messages, exercises);
        patients = new ClinicPatientsApi(db, support);
        var accounts = new ClinicAccountsApi(db, encoder, support, patients);
        var finance = new ClinicFinanceApi(db, json, support, queries);
        appointments = new ClinicAppointmentsApi(db, support, queries);
        var reminders = new ClinicReminderSettings(db, support);
        records = new ClinicApi(db, notes, support, queries, finance, accounts, exercises, appointments, reminders, patients);
        auth = new ClinicAuthApi(db, encoder, null, sessions, support, accounts);
        system = new ClinicSystemApi(db, support);
    }
}
