"""Exercise message retention and access against a disposable clinic on loopback."""
import os
from concurrent.futures import ThreadPoolExecutor
from pathlib import Path
import runpy
import secrets
from urllib.parse import urlencode, urlsplit


def verify():
    base = urlsplit(os.environ['CLINIC_TEST_URL'])
    assert base.scheme == 'http' and base.hostname == '127.0.0.1' and base.port not in (None, 8080)
    helper = runpy.run_path(str(Path(__file__).with_name('auth-smoke.py')))
    client, call = helper['client'], helper['call']
    tag = secrets.token_hex(4)
    owner_password = os.environ['CLINIC_TEST_OWNER_PASSWORD']

    def login(username, password, portal='clinic'):
        session = client()
        call(session, '/login', 'POST', dict(username=username, password=password, portal=portal))
        return session

    def register(name, mobile):
        session = client()
        username = name + ' ' + tag
        password = secrets.token_urlsafe(24)
        account = call(session, '/register', 'POST', dict(portal='patient', username=username, name=username,
            password=password, confirmPassword=password, birth_date='1998-03-24', mobile=mobile,
            condition_name='Fictional QA', consent=True))
        return session, account['patient_id']

    def send(actor, patient_id, text):
        return call(actor, '/records/messages', 'POST', dict(patient_id=patient_id, message=text))['id']

    def sync(actor, patient_id):
        return call(actor, '/messages/sync?' + urlencode(dict(patient_id=patient_id)))

    def workspace(actor, patient_id):
        result = call(actor, '/messages/workspace?' + urlencode(dict(patient_id=patient_id)))
        return next((p for p in result['patients'] if p['id'] == patient_id), None)

    def remove(actor, message_id, scope, expected=200):
        return call(actor, f'/messages/{message_id}?scope={scope}', 'DELETE', expected=expected)

    owner = login('owner', owner_password)
    patient, pid = register('Messaging QA Salcedo', '09170014701')
    other_patient, other_id = register('Messaging QA Other', '09170014702')
    staff_name, staff_pw = 'messages-fixture-' + tag, secrets.token_urlsafe(24)
    staff_id = call(owner, '/records/users', 'POST', dict(username=staff_name, name='Fictional Staff',
        role='STAFF', active=True, password=staff_pw))['id']
    staff = client()
    staff_pw = helper["activate_managed_account"](staff, staff_name, staff_pw)
    original = call(owner, '/permissions/staff')
    policy = dict(original, messages='edit', patients='edit')
    try:
        call(owner, '/permissions/staff', 'PUT', policy)
        call(client(), '/messages/workspace', expected=401)
        call(client(), '/messages/1?scope=me', 'DELETE', expected=401)
        first = send(staff, pid, 'QA API original content')
        original_message = sync(patient, pid)[0]
        assert original_message['id'] == first and original_message['owned'] is False
        assert sync(staff, pid)[0]['owned'] is True and sync(owner, pid)[0]['owned'] is False
        assert workspace(patient, pid)['unread_count'] == 1
        assert sync(other_patient, pid) == []
        assert workspace(other_patient, pid) is None
        call(other_patient, f'/messages/{first}', 'PUT', dict(message='wrong patient', revision=0), expected=404)
        remove(other_patient, first, 'me', expected=404)
        remove(patient, first, 'everyone', expected=403)
        call(owner, f'/messages/{first}', 'PUT', dict(message='wrong sender', revision=0), expected=403)
        call(staff, f'/messages/{first}', 'PUT', dict(message='   ', revision=0), expected=400)
        call(staff, f'/messages/{first}', 'PUT', dict(message='QA API revised content', revision=0))
        updated = sync(patient, pid)[0]
        assert updated['message'] == 'QA API revised content' and updated['edited_at'] and updated['revision'] == 1
        assert (updated['id'], updated['sender'], updated['created_at']) == (
            first, original_message['sender'], original_message['created_at'])
        call(staff, f'/messages/{first}', 'PUT', dict(message='stale revision', revision=0), expected=409)
        call(patient, '/messages/delivered', 'POST', dict(message_ids=[first]))
        call(patient, '/messages/seen', 'POST', dict(message_ids=[first]))
        assert workspace(patient, pid)['unread_count'] == 0 and sync(staff, pid)[0]['seen_at']
        reply = send(patient, pid, 'QA patient response')
        call(patient, f'/messages/{reply}', 'PUT', dict(message='QA patient response revised', revision=0))
        assert sync(staff, pid)[-1]['message'] == 'QA patient response revised'
        assert workspace(staff, pid)['unread_count'] == 1
        remove(staff, reply, 'me')
        remove(staff, reply, 'me')
        assert workspace(staff, pid)['unread_count'] == 0
        assert workspace(owner, pid)['unread_count'] == 1
        assert [m['id'] for m in sync(staff, pid)] == [first]
        assert [m['id'] for m in sync(patient, pid)] == [first, reply]
        assert call(staff, '/messages/seen', 'POST', dict(message_ids=[reply])) == {'updated': 0}

        remove(staff, first, 'everyone')
        remove(staff, first, 'everyone')
        assert sync(patient, pid)[0]['message'] == 'This message was deleted.'
        assert sync(owner, pid)[0]['deleted_at']
        call(staff, f'/messages/{first}', 'PUT', dict(message='Cannot restore', revision=1), expected=409)

        unrelated = send(owner, other_id, 'QA unrelated conversation')
        call(staff, f'/messages/conversations/{pid}', 'DELETE')
        assert workspace(staff, pid)['last_message_id'] is None and sync(staff, pid) == []
        assert sync(staff, other_id)[0]['id'] == unrelated
        assert len(sync(owner, pid)) == 2 and len(sync(patient, pid)) == 2
        call(patient, f'/messages/conversations/{other_id}', 'DELETE', expected=403)
        call(patient, f'/messages/conversations/{pid}', 'DELETE')
        assert sync(patient, pid) == [] and len(sync(owner, pid)) == 2
        fresh = send(owner, pid, 'QA message after conversation removal')
        assert [m['id'] for m in sync(patient, pid)] == [fresh]
        assert [m['id'] for m in sync(staff, pid)] == [fresh]
        assert workspace(staff, pid)['last_message_id'] == fresh

        def change_concurrently(text):
            session = login('owner', owner_password)
            try:
                call(session, f'/messages/{fresh}', 'PUT', dict(message=text, revision=0))
                return 200
            except AssertionError as error:
                assert 'received 409' in str(error)
                return 409

        with ThreadPoolExecutor(max_workers=2) as executor:
            results = list(executor.map(change_concurrently, ['QA concurrent edit one', 'QA concurrent edit two']))
        assert sorted(results) == [200, 409]
        call(owner, '/permissions/staff', 'PUT', dict(policy, messages='view'))
        assert sync(staff, pid)[0]['id'] == fresh
        remove(staff, fresh, 'me', expected=403)
        call(staff, f'/messages/conversations/{pid}', 'DELETE', expected=403)
        call(owner, '/permissions/staff', 'PUT', dict(policy, messages='none'))
        call(staff, '/messages/workspace', expected=403)
        call(owner, '/permissions/staff', 'PUT', policy)

        def hide_concurrently(scope):
            session = login(staff_name, staff_pw)
            if scope == 'conversation':
                return call(session, f'/messages/conversations/{pid}', 'DELETE')
            return remove(session, fresh, 'me')

        with ThreadPoolExecutor(max_workers=2) as executor:
            assert list(executor.map(hide_concurrently, ['conversation', 'message'])) == [{'ok': True}] * 2
        assert sync(staff, pid) == [] and [m['id'] for m in sync(patient, pid)] == [fresh]

        # A renamed account still owns its original messages by ID.
        restored = send(staff, pid, 'QA active before patient archive')
        call(owner, f'/records/users/{staff_id}', 'PUT', dict(username=staff_name + '-renamed'))
        assert sync(staff, pid)[-1]['owned'] is True and sync(owner, pid)[-1]['owned'] is False
        assert sync(staff, pid)[-1]['sender'] == staff_name
        call(staff, f'/messages/{restored}', 'PUT', dict(message='QA renamed sender edit', revision=0))
        assert call(owner, f'/records/patients/{pid}?patientAction=archive', 'DELETE')['archived'] is True
        for session in (owner, staff, patient):
            assert sync(session, pid) == [] and workspace(session, pid) is None
            assert all(row['patient_id'] != pid for row in call(session, '/records/messages'))
            call(session, '/records/messages', 'POST', dict(patient_id=pid, message='Blocked'), expected=400)
        remove(patient, restored, 'me', expected=404)
        call(owner, f'/messages/{fresh}', 'PUT', dict(message='blocked after archive', revision=1), expected=404)
        assert sync(other_patient, other_id)[0]['id'] == unrelated
        assert call(patient, '/messages/seen', 'POST', dict(message_ids=[fresh])) == {'updated': 0}
        call(staff, '/audit', expected=403)
        assert any(event['action'] == 'EDIT_MESSAGE' and event['record_id'] == first for event in call(owner, '/audit'))
        print('PASS: message ownership, recipient isolation, revision races, receipts, visibility scopes, reopen, and archive permissions.')
    finally:
        call(owner, '/permissions/staff', 'PUT', original)


if __name__ == '__main__':
    verify()
