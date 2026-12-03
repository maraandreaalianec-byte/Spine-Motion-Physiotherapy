"""Run only against a disposable test clinic database. Creates a fictional patient.
Usage: python tests/auth-smoke.py (backend must already be running).
Uses Python standard library and the real HTTP session/CSRF cookies.
"""
import http.cookiejar
import json
import secrets
import urllib.error
import urllib.request
import os

BASE = os.environ.get('CLINIC_TEST_URL', 'http://127.0.0.1:8080/api')

def client():
    return urllib.request.build_opener(urllib.request.HTTPCookieProcessor(http.cookiejar.CookieJar()))

def call(browser, path, method='GET', data=None, expected=200):
    headers = {'Content-Type': 'application/json'}
    if method != 'GET':
        headers['X-CSRF-TOKEN'] = call(browser, '/csrf')['token']
    request = urllib.request.Request(BASE + path, data=None if data is None else json.dumps(data).encode(),
                                     headers=headers, method=method)
    try:
        response = browser.open(request, timeout=30)
    except urllib.error.HTTPError as error:
        response = error
    with response:
        status = response.code
        body = response.read()
    assert status == expected, f'{path}: expected {expected}, received {status}: {body[:200]}'
    return json.loads(body) if body else None

def activate_managed_account(browser, username, temporary_password, password=None):
    result = call(browser, '/login', 'POST', dict(username=username, password=temporary_password, portal='clinic'))
    assert result['activationRequired'] and not result['codeRequired']
    password = password or secrets.token_urlsafe(24)
    call(browser, '/activation', 'POST', dict(password=password, confirmPassword=password))
    return password

if __name__ == '__main__':
    print('This creates a fictional patient in the configured database.')
    if input('Confirm this is a disposable test database (yes): ') != 'yes':
        raise SystemExit('Cancelled.')
    browser = client()
    username = 'test_patient_' + secrets.token_hex(5)
    password = secrets.token_urlsafe(22)
    payload = dict(portal='patient', username=username, password=password,
                   confirmPassword=password, name='Fictional Test Patient', birth_date='1999-01-01',
                   sex='Other', mobile='09170000000', email='', address='',
                   condition_name='Test only', consent=True)
    call(browser, '/me', expected=401)
    call(browser, '/register', 'POST', dict(payload, confirmPassword='wrong'), expected=400)
    created = call(browser, '/register', 'POST', payload)
    assert created['role'] == 'PATIENT' and created['patient_id']
    assert 'password_hash' not in created
    assert call(browser, '/me')['id'] == created['id']
    patients = call(browser, '/records/patients')
    assert len(patients) == 1 and patients[0]['id'] == created['patient_id']
    for table in ['appointments', 'programs', 'bills', 'payments', 'messages']:
        assert call(browser, '/records/' + table) == [], table
    call(browser, '/records/users', expected=403)
    call(browser, '/records/income', expected=403)
    call(browser, '/logout', 'POST')
    call(browser, '/me', expected=401)
    call(browser, '/login', 'POST', dict(username=username, password=password, portal='clinic'), expected=403)
    call(browser, '/login', 'POST', dict(username=username, password=password, portal='patient'))
    assert call(browser, '/me')['id'] == created['id']
    call(browser, '/logout', 'POST')
    call(browser, '/register', 'POST', payload, expected=409)
    print('PASS: registration, account linkage, session, portal restriction, empty states, protected API and duplicate username.')
    print('Verify this fictional username in Supabase:', username)
