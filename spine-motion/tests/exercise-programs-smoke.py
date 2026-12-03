"""Run only against a disposable clinic API on a separate loopback port."""
from concurrent.futures import ThreadPoolExecutor
import os
from pathlib import Path
import runpy
import secrets
from urllib.parse import urlsplit


def verify():
    url = urlsplit(os.environ['CLINIC_TEST_URL'])
    assert url.scheme == 'http' and url.hostname == '127.0.0.1' and url.port not in (None, 8080)
    assert url.path == '/api'
    helpers = runpy.run_path(str(Path(__file__).with_name('auth-smoke.py')))
    client, call = helpers['client'], helpers['call']
    path = '/records/programs'
    list_path = path + '/names'
    tag = secrets.token_hex(4)

    def login(username, password):
        browser = client()
        call(browser, '/login', 'POST', dict(username=username, password=password, portal='clinic'))
        return browser

    owner = login('owner', os.environ['CLINIC_TEST_OWNER_PASSWORD'])
    original_permissions = call(owner, '/permissions/staff')
    enabled = dict(original_permissions, programs='edit', patients='edit', exercises='view', notes='edit',
                   appointments='edit', services='view')

    def patient(label, mobile):
        browser = client()
        username = 'Exercise Program Fixture ' + tag + label
        password = secrets.token_urlsafe(24)
        patient_id = call(browser, '/register', 'POST', dict(portal='patient', username=username,
            name=username, password=password, confirmPassword=password, birth_date='1997-01-01', mobile=mobile,
            condition_name='Fictional test', consent=True))['patient_id']
        return browser, patient_id

    try:
        names = call(owner, list_path)
        assert len(names) == len(set(names)) == 10
        call(client(), list_path, expected=401)
        patient_session, patient_id = patient(' A', '09170009821')
        other, other_id = patient(' B', '09170009822')
        staff_user = 'fixture-exercise-staff-' + tag
        password = secrets.token_urlsafe(24)
        staff_id = call(owner, '/records/users', 'POST', dict(username=staff_user, name=staff_user,
            password=password, role='STAFF', active=True))['id']
        staff = client()
        helpers["activate_managed_account"](staff, staff_user, password)
        exercise = call(owner, '/records/exercises', 'POST', dict(name='Fictional QA exercise ' + tag,
            category='Fixture', instructions='Fictional data'))['id']
        values = dict(patient_id=patient_id, name=names[0], exercise_id=exercise, sets=3, repetitions=5,
                      duration='10 minutes', frequency='Weekly', instructions='Fixture instructions',
                      assigned_date='2025-11-28', status='Active')
        call(owner, '/permissions/staff', 'PUT', enabled)
        assert isinstance(call(staff, path), list)
        call(staff, list_path, expected=403)
        call(staff, path, 'POST', values, expected=403)
        call(owner, f'/records/users/{staff_id}', 'PUT', dict(clinical_notes_access=True))
        call(owner, '/permissions/staff', 'PUT', dict(enabled, programs='view'))
        call(staff, path, 'POST', values, expected=403)
        call(owner, '/permissions/staff', 'PUT', enabled)
        assert call(staff, list_path) == names
        assert call(staff, '/me')['clinical_notes_access'] is True
        call(patient_session, list_path, expected=403)
        call(patient_session, path, 'POST', values, expected=403)
        call(staff, path, 'POST', dict(values, name='Unlisted program name'), expected=400)
        call(staff, path, 'POST', dict(values, name=''), expected=400)
        assignment = call(staff, path, 'POST', values)['id']
        other_assignment = call(owner, path, 'POST', dict(values, patient_id=other_id))['id']
        target = f'{path}/{assignment}'
        call(staff, target, 'PUT', dict(name='Unlisted replacement'), expected=400)
        call(staff, target, 'PUT', dict(name=names[1], repetitions=7))
        owner_record = next(row for row in call(owner, path) if row['id'] == assignment)
        assert owner_record['name'] == names[1] and owner_record['exercise_id'] == exercise
        assert owner_record['sets'] == 3 and owner_record['repetitions'] == 7
        assert owner_record['frequency'] == values['frequency'] and owner_record['instructions'] == values['instructions']
        assert [row['id'] for row in call(patient_session, path)] == [assignment]
        assert [row['id'] for row in call(other, path)] == [other_assignment]
        options = call(staff, f'/records/notes/options?patientId={patient_id}')
        assert [(row['id'], row['name']) for row in options['programs']] == [(assignment, names[1])]
        options = call(staff, f'/records/notes/options?patientId={other_id}')
        assert [(row['id'], row['name']) for row in options['programs']] == [(other_assignment, names[0])]

        legacy = os.environ.get('CLINIC_TEST_LEGACY_PROGRAM_ID')
        if legacy:
            before = next(row for row in call(owner, path) if row['id'] == int(legacy))
            assert before['name'] not in names
            call(staff, f'{path}/{legacy}', 'PUT', dict(sets=4))
            call(staff, f'{path}/{legacy}', 'PUT', dict(name=before['name'], sets=5))
            after = next(row for row in call(owner, path) if row['id'] == int(legacy))
            assert after['name'] == before['name'] and after['sets'] == 5
            call(staff, f'{path}/{legacy}', 'PUT', dict(name=names[2]))
            assert next(row for row in call(owner, path) if row['id'] == int(legacy))['name'] == names[2]
            print('PASS: historical names retain their exact saved value and can be deliberately replaced.')
        library_path = '/records/exercises'
        custom_name = 'QA Shoulder Motion ' + tag
        program_name = 'QA Progress Plan ' + tag
        custom = dict(values, exercise_id=None, custom_exercise_name=custom_name, custom_program_name=program_name,
                      custom_exercise_category='Shoulder', custom_exercise_instructions='Reusable fixture instructions',
                      repetitions='10 per leg', video_url='https://vimeo.com/123456789')
        call(staff, path, 'POST', custom, expected=403)
        assert program_name not in call(owner, list_path)
        assert not any(row['name'] == custom_name for row in call(owner, library_path))
        call(owner, '/permissions/staff', 'PUT', dict(enabled, exercises='edit'))
        call(staff, path, 'POST', dict(custom, patient_id=90000001), expected=400)
        assert program_name not in call(owner, list_path)
        assert not any(row['name'] == custom_name for row in call(owner, library_path))

        first = call(staff, path, 'POST', custom)['id']
        shared = next(row for row in call(owner, library_path) if row['name'] == custom_name)
        assert shared['instructions'] == custom['custom_exercise_instructions']
        assert (shared['suggested_sets'], shared['suggested_repetitions'], shared['suggested_duration'],
                shared['suggested_frequency'], shared['video_url']) == ('3', '10 per leg', '10 minutes', 'Weekly', custom['video_url'])
        assigned = next(row for row in call(patient_session, path) if row['id'] == first)
        assert assigned['exercise_id'] == shared['id'] and assigned['exercise_name'] == custom_name
        assert assigned['repetitions'] == '10 per leg' and assigned['instructions'] == values['instructions']
        assert assigned['name'] == program_name and assigned['assigned_date'] == values['assigned_date']
        assert first not in [row['id'] for row in call(other, path)]
        call(owner, library_path, 'POST', dict(name='  ' + custom_name.upper().replace(' ', '   '),
            category='Shoulder', instructions='Another fixture'), expected=409)
        call(owner, '/permissions/staff', 'PUT', enabled)
        duplicate = call(staff, path, 'POST', dict(custom, custom_exercise_name=custom_name.upper(),
            custom_program_name=program_name.lower().replace(' ', '  '), sets=9, repetitions=12, video_url=None))
        assert duplicate['exercise_reused'] is True
        assert call(owner, list_path).count(program_name) == 1
        assert next(row for row in call(owner, library_path) if row['id'] == shared['id']) == shared
        call(owner, f"{library_path}/{shared['id']}", 'PUT', dict(suggested_sets='4',
             suggested_duration='15 minutes', video_url='https://youtu.be/FictionalVideo'))
        after = next(row for row in call(patient_session, path) if row['id'] == first)
        assert after['sets'] == 3 and after['duration'] == '10 minutes' and after['video_url'] == custom['video_url']
        call(staff, f'{path}/{first}', 'PUT', dict(frequency='Alternate days'))
        assert next(row for row in call(patient_session, path) if row['id'] == first)['repetitions'] == '10 per leg'
        call(staff, f'{path}/{first}', 'PUT', dict(repetitions=8, video_url=''))
        after = next(row for row in call(patient_session, path) if row['id'] == first)
        assert after['repetitions'] == 8 and after['video_url'] is None

        def assign_concurrently(variant):
            separate = login('owner', os.environ['CLINIC_TEST_OWNER_PASSWORD'])
            return call(separate, path, 'POST', dict(custom, custom_exercise_name=variant,
                custom_program_name='QA Concurrent Plan ' + tag))

        concurrent_name = 'QA Concurrent Movement ' + tag
        with ThreadPoolExecutor(max_workers=2) as executor:
            parallel = list(executor.map(assign_concurrently, [concurrent_name, concurrent_name.upper().replace(' ', '  ')]))
        concurrent_assignments = [row for row in call(owner, path) if row['id'] in {entry['id'] for entry in parallel}]
        assert len(concurrent_assignments) == 2 and len({row['exercise_id'] for row in concurrent_assignments}) == 1
        assert sum(row.get('exercise_reused', False) for row in parallel) == 1
        assert call(owner, list_path).count('QA Concurrent Plan ' + tag) == 1
        print('PASS: shared options, authorization, rollback, concurrent normalization, textual repetitions, and assignment snapshots.')
        print('PASS: exercise program validation, Staff grants, patient isolation, and assigned Treatment Notes choices.')
    finally:
        call(owner, '/permissions/staff', 'PUT', original_permissions)


if __name__ == '__main__':
    verify()
