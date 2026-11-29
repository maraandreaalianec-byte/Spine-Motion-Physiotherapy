"""Run against a disposable clinic API on a separate loopback port."""
from concurrent.futures import ThreadPoolExecutor
import os
from pathlib import Path
import runpy
import secrets
from urllib.error import HTTPError
from urllib.parse import urlsplit
from urllib.request import Request


def verify():
    url = urlsplit(os.environ['CLINIC_TEST_URL'])
    assert url.scheme == 'http' and url.hostname == '127.0.0.1' and url.port not in (None, 8080)
    assert url.path == '/api'
    helpers = runpy.run_path(str(Path(__file__).with_name('auth-smoke.py')))
    client, call = helpers['client'], helpers['call']
    owner = client()
    call(owner, '/login', 'POST', dict(username='owner', portal='clinic',
                                     password=os.environ['CLINIC_TEST_OWNER_PASSWORD']))
    permissions = call(owner, '/permissions/staff')
    suffix = secrets.token_hex(4)
    staff_name, staff_password = 'staff-activation-' + suffix, secrets.token_urlsafe(20)
    call(owner, '/records/users', 'POST', dict(username=staff_name, name='Fictional Staff',
                                             password=staff_password, role='STAFF', active=True))

    def staff_login():
        session = client()
        call(session, '/login', 'POST', dict(username=staff_name, password=staff_password, portal='clinic'))
        return session

    staff = staff_login()
    patient_name = "Fixture Dela Cruz-O'Neil Jr. " + suffix
    patient_record = dict(name='  ' + patient_name.replace('Dela Cruz', 'Dela   Cruz') + '  ',
                          birth_date='1991-06-10', sex='Other', mobile='09170001100',
                          condition_name='Fictional fixture', consent=True, consent_date='2026-01-10')

    def create(session, birth_date):
        return call(session, '/records/patients', 'POST',
                    dict(patient_record, birth_date=birth_date, role='OWNER', username='owner'))

    def login(session, username, password='123456', expected=200):
        return call(session, '/login', 'POST', dict(username=username, password=password, portal='patient'),
                    expected=expected)

    try:
        call(owner, '/permissions/staff', 'PUT', dict(permissions, patients='view'))
        call(staff, '/records/patients', 'POST', patient_record, expected=403)
        call(owner, '/permissions/staff', 'PUT', dict(permissions, patients='edit'))
        with ThreadPoolExecutor(max_workers=2) as pool:
            first = pool.submit(create, staff, '1991-06-10')
            second = pool.submit(create, owner, '1991-06-11')
            records = [first.result(), second.result()]
        assert {record['credentials']['username'] for record in records} == {patient_name, patient_name + ' 2'}
        assert len({record['credentials']['activationCode'] for record in records}) == 2
        first, second = records
        patient_id = first['id']
        username = first['credentials']['username']
        code = first['credentials']['activationCode']
        assert first['credentials']['role'] == 'PATIENT'
        assert first['credentials']['temporaryPassword'] == '123456'
        call(staff, '/records/patients', 'POST', dict(patient_record, mobile='+63 917-000-1100'), expected=409)
        call(staff, f'/records/patients/{patient_id}/account', 'POST', expected=409)
        assert call(staff, f'/records/patients/{patient_id}/account') == {'status': 'pending'}

        access = client()
        assert login(access, username.swapcase()) == {'activationRequired': True, 'name': patient_record['name'].strip()}
        assert call(access, '/activation')['activationRequired']
        for path in ('/me', '/records/patients', '/records/appointments', '/records/messages', '/records/bills'):
            call(access, path, expected=401)
        call(access, '/password', 'POST', {}, expected=401)
        code_path = f'/records/patients/{patient_id}/activation-code'
        call(access, code_path, 'POST', expected=401)
        permanent = secrets.token_urlsafe(24)
        activation = dict(code=code, password=permanent, confirmPassword=permanent)
        no_csrf = Request(os.environ['CLINIC_TEST_URL'] + '/activation', data=b'{}',
                          headers={'Content-Type': 'application/json'}, method='POST')
        try:
            access.open(no_csrf, timeout=30).close()
        except HTTPError as error:
            with error:
                assert error.code == 403
        else:
            raise AssertionError('Activation accepted an unsafe request without CSRF protection')
        call(access, '/activation', 'DELETE')
        call(access, '/activation', 'POST', activation, expected=401)
        login(access, username)
        call(access, '/activation', 'POST', dict(activation, confirmPassword='Unmatched password'), expected=400)
        call(access, '/activation', 'POST', dict(activation, password='123456', confirmPassword='123456'), expected=400)
        call(access, '/activation', 'POST', dict(activation, code='Invalid-activation-code'), expected=400)
        replacement = call(staff, code_path, 'POST')['activationCode']
        assert code != replacement
        call(access, '/activation', 'POST', activation, expected=400)
        activated = call(access, '/activation', 'POST', dict(activation, code=replacement))
        assert activated['patient_id'] == patient_id and activated['role'] == 'PATIENT'
        assert call(access, '/me')['id'] == activated['id']
        assert [row['id'] for row in call(access, '/records/patients')] == [patient_id]
        assert call(access, '/activation') == {'activationRequired': False}
        call(access, '/activation', 'POST', dict(activation, code=replacement), expected=401)
        call(access, f'/records/patients/{second["id"]}/account', 'POST', expected=403)
        call(access, '/records/users', expected=403)
        call(staff, code_path, 'POST', expected=409)
        call(staff, f'/records/patients/{patient_id}', 'PUT', dict(name=patient_name + ' Updated'))
        call(access, '/logout', 'POST')
        login(access, username, expected=401)
        assert login(access, username.upper(), permanent)['name'] == patient_name + ' Updated'
        assert call(staff, f'/records/patients/{patient_id}/account') == {'status': 'linked'}
        assert all('activation_code_hash' not in row and 'password_hash' not in row for row in call(owner, '/records/users'))

        second_login = client()
        second_username = second['credentials']['username']
        login(second_login, second_username)
        for _ in range(5):
            call(second_login, '/activation', 'POST', dict(activation, code='a' * 32), expected=400)
        call(second_login, '/activation', 'POST', dict(activation, code=second['credentials']['activationCode']), expected=429)
        login(client(), second_username, expected=429)

        third = create(owner, '1991-06-12')
        third_login = client()
        third_username = third['credentials']['username']
        login(third_login, third_username)
        third_user = next(row for row in call(owner, '/records/users') if row['patient_id'] == third['id'])
        call(owner, f'/records/users/{third_user["id"]}', 'PUT', {'active': False})
        call(third_login, '/activation', 'POST', dict(activation, code=third['credentials']['activationCode']), expected=401)
        login(client(), third_username, expected=401)
        print('PASS: simultaneous staff and owner registration, username allocation, protected activation session, '
              'password validation, replacement and single-use codes, lockout, deactivation and patient scoping.')
    finally:
        call(owner, '/permissions/staff', 'PUT', permissions)


if __name__ == '__main__':
    verify()
