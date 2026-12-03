"""Exercise treatment notes against a disposable clinic API on a separate loopback port."""
from concurrent.futures import ThreadPoolExecutor
from datetime import date, timedelta
import json
import os
from pathlib import Path
import runpy
import secrets
from urllib.error import HTTPError
from urllib.parse import urlsplit
from urllib.request import Request


def verify():
    base = os.environ['CLINIC_TEST_URL']
    url = urlsplit(base)
    assert url.scheme == 'http' and url.hostname == '127.0.0.1' and url.port not in (None, 8080)
    assert url.path == '/api'
    helpers = runpy.run_path(str(Path(__file__).with_name('auth-smoke.py')))
    client, call = helpers['client'], helpers['call']
    prefix = 'Treatment Fixture ' + secrets.token_hex(4)
    notes = '/records/notes'
    summaries = '/patient/treatment-summaries'

    def login(username, password, portal='clinic'):
        browser = client()
        call(browser, '/login', 'POST', dict(username=username, password=password, portal=portal))
        return browser

    owner = login('owner', os.environ['CLINIC_TEST_OWNER_PASSWORD'])
    original_permissions = call(owner, '/permissions/staff')

    def create(module, **values):
        return call(owner, '/records/' + module, 'POST', values)['id']

    def patient(label, mobile):
        password = secrets.token_urlsafe(24)
        browser = client()
        user = call(browser, '/register', 'POST', dict(portal='patient', username=prefix + label,
            name=prefix + label, password=password, confirmPassword=password, birth_date='2001-01-01',
            mobile=mobile, condition_name='Fictional test', consent=True))
        return browser, user['patient_id']

    try:
        enabled_permissions = dict(original_permissions, notes='edit', patients='edit', appointments='edit',
                                   services='view', programs='view', exercises='view')
        call(owner, '/permissions/staff', 'PUT', enabled_permissions)
        staff_password = secrets.token_urlsafe(24)
        staff_id = create('users', username=prefix, password=staff_password, name=prefix, role='STAFF', active=True)
        staff = client()
        staff_password = helpers["activate_managed_account"](staff, prefix, staff_password)
        first, patient_id = patient(' First', '09170003271')
        second, other_id = patient(' Second', '09170003272')
        service_id = create('services', name=prefix + ' Service', rate=100)
        past = '2025-11-28'
        future = date.today() + timedelta(days=32)
        while future.weekday() >= 5:
            future += timedelta(days=1)

        def visit(patient_id, visit_time, status, visit_date=past):
            return create('appointments', patient_id=patient_id, service_id=service_id,
                          visit_date=visit_date, visit_time=visit_time, status=status, visit_type='In clinic')

        completed = visit(patient_id, '18:00', 'Completed')
        scheduled = visit(patient_id, '18:30', 'Scheduled')
        pending = visit(patient_id, '19:00', 'Pending')
        other_appointment = visit(other_id, '19:30', 'Completed')
        future_completed = visit(patient_id, '18:00', 'Completed', str(future))
        exercise = create('exercises', name=prefix + ' Exercise', category='Fixture', instructions='Fictional')
        program = create('programs', patient_id=patient_id, name='Postural Correction Program', exercise_id=exercise,
                         sets=2, repetitions=3, assigned_date=past, status='Active')
        other_program = create('programs', patient_id=other_id, name='Postural Correction Program', exercise_id=exercise,
                               sets=2, repetitions=3, assigned_date=past, status='Active')
        payload = dict(patient_id=patient_id, appointment_id=completed, status='Draft',
                       diagnosis='Fixture diagnosis', subjective='Private symptoms', objective='Private findings',
                       assessment='Private assessment', treatment_performed='Fictional intervention',
                       plan='Private care plan', next_session_date='2025-12-01',
                       patient_summary='Approved fictional follow-up', share_with_patient=True, program_id=program)
        call(client(), notes, expected=401)
        call(staff, notes, 'POST', payload, expected=403)
        call(staff, notes + '/options', expected=403)
        assert isinstance(call(staff, notes), list)
        call(owner, f'/records/users/{staff_id}', 'PUT', dict(clinical_notes_access=True))
        assert call(staff, '/me')['clinical_notes_access'] is True
        options = call(staff, notes + '/options')
        assert {completed, scheduled, other_appointment, future_completed} <= {item['id'] for item in options['appointments']}
        assert pending not in {item['id'] for item in options['appointments']}
        patients_only = call(staff, notes + '/options?patientsOnly=true')
        assert set(patients_only) == {'patients'}
        assert {patient_id, other_id} <= {item['id'] for item in patients_only['patients']}
        scoped_path = notes + f'/options?patientId={patient_id}'
        scoped = call(staff, scoped_path)
        assert scoped['can_select_programs']
        assert {item['id'] for item in scoped['appointments']} == {completed, scheduled, future_completed}
        assert [(item['id'], item['status']) for item in scoped['programs']] == [(program, 'Active')]
        call(staff, notes, 'POST', dict(payload, appointment_id=other_appointment), expected=400)
        call(staff, notes, 'POST', dict(payload, appointment_id=pending), expected=409)
        call(staff, notes, 'POST', dict(payload, appointment_id=scheduled, status='Finalized'), expected=409)
        call(staff, notes, 'POST', dict(payload, appointment_id=future_completed, status='Finalized'), expected=409)
        call(staff, notes, 'POST', dict(payload, program_id=other_program), expected=404)

        def submit_draft(browser):
            token = call(browser, '/csrf')['token']
            request = Request(base + notes, data=json.dumps(payload).encode(), method='POST',
                              headers={'Content-Type': 'application/json', 'X-CSRF-TOKEN': token})
            try:
                with browser.open(request, timeout=30) as response:
                    return response.status, json.load(response)['id']
            except HTTPError as error:
                with error:
                    return error.status, None

        with ThreadPoolExecutor(max_workers=2) as pool:
            results = list(pool.map(submit_draft, [staff, login(prefix, staff_password)]))
        assert sorted(status for status, _ in results) == [200, 409]
        note_id = next(id for _, id in results if id is not None)
        path = f'{notes}/{note_id}'
        saved = call(staff, path)
        assert saved['status'] == 'Draft' and saved['session_date'] == past
        assert saved['recorded_by'] == staff_id and saved['program_id'] == program
        assert call(first, summaries) == []
        assert note_id in [row['id'] for row in call(staff, notes + '/appointment-links')]
        assert note_id not in [row['id'] for row in call(staff, notes + f'?patientId={other_id}')]
        call(owner, f'/records/programs/{program}', 'PUT', dict(patient_id=other_id), expected=409)
        call(staff, path, 'PUT', dict(payload, program_id=None))
        assert call(staff, path)['program_id'] is None
        call(staff, path, 'PUT', dict(payload, diagnosis='Updated fixture diagnosis'))
        call(owner, '/permissions/staff', 'PUT', dict(enabled_permissions, programs='none'))
        restricted = call(staff, scoped_path)
        assert restricted['programs'] == [] and restricted['can_select_programs'] is False
        without_program = {key: value for key, value in payload.items() if key != 'program_id'}
        call(staff, path, 'PUT', dict(without_program, diagnosis='Updated fixture diagnosis'))
        assert call(staff, path)['program_id'] == program
        call(owner, '/permissions/staff', 'PUT', enabled_permissions)
        call(staff, path, 'PUT', dict(payload, patient_id=other_id, appointment_id=other_appointment), expected=400)
        call(staff, path, 'PUT', dict(payload, status='Finalized', treatment_performed=''), expected=400)
        call(staff, path, 'PUT', dict(payload, status='Finalized', diagnosis='Updated fixture diagnosis'))
        finalized = call(staff, path)
        assert finalized['status'] == 'Finalized' and finalized['finalized_at'] and finalized['updated_at']
        assert finalized['diagnosis'] == 'Updated fixture diagnosis'
        call(staff, path, 'PUT', payload, expected=409)
        call(staff, path, 'DELETE', expected=409)
        call(staff, f'/records/appointments/{completed}', 'PUT', dict(patient_id=other_id), expected=409)
        call(staff, f'/records/appointments/{completed}', 'DELETE', expected=409)
        call(staff, path + '/amendments', 'POST', dict(reason=' ', documentation='Private addendum'), expected=400)
        call(staff, path + '/amendments', 'POST', dict(reason='Clarify fictional detail', documentation='Private addendum'))
        amended = call(staff, path)
        assert amended['subjective'] == finalized['subjective'] and amended['diagnosis'] == finalized['diagnosis']
        assert amended['amendments'][0]['author_name'] == prefix and amended['amendments'][0]['documentation'] == 'Private addendum'
        assert all(row['id'] in {completed, scheduled, pending, other_appointment, future_completed}
                   for row in call(first, '/records/appointments'))
        assert len(call(first, '/records/appointments')) == 4
        assert next(row for row in call(staff, '/records/appointments') if row['id'] == completed)['status'] == 'Completed'
        visible = call(first, summaries + f'?patientId={other_id}')
        assert visible == [dict(id=note_id, session_date=past, patient_summary=payload['patient_summary'])]
        assert call(second, summaries) == []
        call(first, path, expected=403)
        call(first, path, 'PUT', payload, expected=403)
        call(first, path, 'DELETE', expected=403)
        call(first, notes + '/import', 'POST', payload, expected=403)
        call(first, path + '/amendments', 'POST', {}, expected=403)

        draft_id = call(staff, notes, 'POST', dict(patient_id=patient_id, appointment_id=scheduled,
                                                  status='Draft', program_id=program))['id']
        call(staff, f'{notes}/{draft_id}/amendments', 'POST', dict(reason='Fixture', documentation='Fixture'), expected=409)
        call(staff, f'{notes}/{draft_id}', 'DELETE')
        call(staff, f'{notes}/{draft_id}', expected=404)
        assert scheduled not in [row['appointment_id'] for row in call(staff, notes + '/appointment-links')]
        assert draft_id not in [row['id'] for row in call(staff, notes + f'?patientId={patient_id}')]
        assert patient_id in [row['id'] for row in call(owner, '/records/patients')]
        assert scheduled in [row['id'] for row in call(owner, '/records/appointments')]
        assert program in [row['id'] for row in call(owner, '/records/programs')]
        call(owner, f'/records/users/{staff_id}', 'PUT', dict(clinical_notes_access=False))
        call(staff, notes, 'POST', dict(payload, appointment_id=scheduled), expected=403)
        call(owner, notes + '/import', 'POST',
             dict(payload, patient_id=other_id, appointment_id=other_appointment, session_date='2025-01-05'), expected=400)
        imported = call(owner, notes + '/import', 'POST', dict(payload, appointment_id=None, session_date='2025-01-05'))['id']
        assert call(owner, f'{notes}/{imported}')['session_date'] == '2025-01-05'
        assert call(first, summaries) == visible
        print('PASS: clinical grant, eligible visits, draft lifecycle, concurrent duplicate prevention, finalization, '
              'amendment integrity, appointment and patient history, exercise links, imports and patient privacy.')
    finally:
        call(owner, '/permissions/staff', 'PUT', original_permissions)


if __name__ == '__main__':
    verify()
