"""Integration test: use a disposable database only. Creates a staff account and
changes the Staff role policy temporarily, restoring it in a finally block.
Run: python tests/permissions-smoke.py
"""
from pathlib import Path
import runpy
import getpass
import secrets

helpers = runpy.run_path(str(Path(__file__).with_name('auth-smoke.py')))
client, call = helpers['client'], helpers['call']

if input('Confirm disposable test database (yes): ') != 'yes':
    raise SystemExit('Cancelled.')
owner = client()
call(owner, '/login', 'POST', dict(username=input('Owner username: '),
    password=getpass.getpass('Owner password: '), portal='clinic'))
original = call(owner, '/permissions/staff')
username, password = 'test_staff_' + secrets.token_hex(5), secrets.token_urlsafe(22)
created = call(owner, '/records/users', 'POST', dict(username=username, name='Fictional Staff',
    password=password, role='STAFF', active=True))
staff = client()
call(staff, '/login', 'POST', dict(username=username, password=password, portal='clinic'))
try:
    patient_id = call(owner, '/records/patients', 'POST', dict(name='Fictional Permission Test Patient',
        birth_date='1999-01-01', mobile='09170000000', condition_name='Test only',
        consent=True, consent_date='2025-01-01'))['id']
    policy = dict.fromkeys(original, 'none')
    policy['patients'] = 'view'
    call(owner, '/permissions/staff', 'PUT', policy)
    assert call(staff, '/me')['permissions']['patients'] == 'view'
    call(staff, '/records/patients')
    call(staff, '/records/patients', 'POST', {}, expected=403)
    call(staff, f'/records/patients/{patient_id}', 'PUT', {}, expected=403)
    assert call(staff, f'/records/patients/{patient_id}', 'DELETE')['ok'] is True
    assert all(row['id'] != patient_id for row in call(staff, '/records/patients'))
    call(staff, '/records/income', expected=403)
    call(staff, '/records/users', expected=403)
    call(staff, '/permissions/staff', expected=403)
    call(staff, '/permissions/staff', 'PUT', policy, expected=403)
    call(staff, '/audit', expected=403)
    invalid = dict(policy, appointments='edit')
    call(owner, '/permissions/staff', 'PUT', invalid, expected=400)
    policy['patients'] = 'edit'
    call(owner, '/permissions/staff', 'PUT', policy)
    assert call(staff, '/me')['permissions']['patients'] == 'edit'
    call(staff, '/records/patients', 'POST', {}, expected=400)  # authorized, invalid payload
    policy['patients'] = 'none'
    call(owner, '/permissions/staff', 'PUT', policy)
    call(staff, '/records/patients', expected=403)
    print('PASS: view-only deletion, edit restrictions, revocation, dependencies, and owner controls.')
finally:
    call(owner, '/permissions/staff', 'PUT', original)
    call(owner, '/records/users/' + str(created['id']), 'PUT', {'active': False})
    print('Original staff policy restored; fictional staff account deactivated.')
