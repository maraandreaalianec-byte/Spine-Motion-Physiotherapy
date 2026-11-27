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
    policy = dict.fromkeys(original, 'none')
    policy['patients'] = 'view'
    call(owner, '/permissions/staff', 'PUT', policy)
    assert call(staff, '/me')['permissions']['patients'] == 'view'
    call(staff, '/records/patients')
    call(staff, '/records/patients', 'POST', {}, expected=403)
    call(staff, '/records/patients/1', 'DELETE', expected=403)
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
    print('PASS: view, edit, revocation, dependency validation, owner-only controls.')
finally:
    call(owner, '/permissions/staff', 'PUT', original)
    call(owner, '/records/users/' + str(created['id']), 'PUT', {'active': False})
    print('Original staff policy restored; fictional staff account deactivated.')
