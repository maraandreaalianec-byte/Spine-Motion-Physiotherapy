"""Run only against an isolated PostgreSQL-backed clinic API on loopback."""
from concurrent.futures import ThreadPoolExecutor
from datetime import datetime, timedelta, timezone
import os
from pathlib import Path
import runpy
import secrets
from urllib.parse import urlsplit
from uuid import uuid4


def verify():
    base = urlsplit(os.environ['CLINIC_TEST_URL'])
    assert base.scheme == 'http' and base.hostname == '127.0.0.1' and base.port not in (None, 8080)
    helper = runpy.run_path(str(Path(__file__).with_name('auth-smoke.py')))
    client, call = helper['client'], helper['call']
    owner_password = os.environ['CLINIC_TEST_OWNER_PASSWORD']
    tag = secrets.token_hex(4)
    today = datetime.now(timezone(timedelta(hours=8))).date()
    yesterday = (today - timedelta(days=1)).isoformat()
    due = (today + timedelta(days=7)).isoformat()

    def login(user, password):
        session = client()
        call(session, '/login', 'POST', dict(portal='clinic', username=user, password=password))
        return session

    def patient(label, mobile):
        session = client()
        password = secrets.token_urlsafe(24)
        name = 'Payment QA ' + label + ' ' + tag
        pid = call(session, '/register', 'POST', dict(portal='patient', username=name, name=name, password=password,
            confirmPassword=password, birth_date='1997-01-01', mobile=mobile, consent=True, condition_name='Fictional'))['patient_id']
        return session, pid, name

    owner = login('owner', owner_password)
    pat, pid, name = patient('Primary', '09170019001')
    other_pat, other_id, _ = patient('Other', '09170019002')
    staff_username, staff_pw = 'qa-payment-staff-' + tag, secrets.token_urlsafe(24)
    call(owner, '/records/users', 'POST', dict(username=staff_username, name='QA Payment Staff',
        role='STAFF', active=True, password=staff_pw))
    staff = client()
    helper["activate_managed_account"](staff, staff_username, staff_pw)
    options = '/records/payments/bills'
    payments = '/records/payments'
    service = call(owner, '/records/services', 'POST', dict(name='QA payment service ' + tag, rate='2500.50'))['id']

    def bill_for(patient_id, slot, due_date=due):
        ap = call(owner, '/records/appointments', 'POST', dict(patient_id=patient_id, service_id=service,
            visit_date='2025-11-27', visit_time=slot, status='Completed', visit_type='In clinic'))['id']
        return call(owner, '/records/bills', 'POST', dict(appointment_id=ap, bill_date='2025-11-27',
            due_date=due_date, discount=0))['id']

    def details(bill_id):
        return call(owner, f'{options}/{bill_id}')

    def payload(bill_id, amount='1000.50', **overrides):
        return dict(dict(bill_id=bill_id, amount=amount, payment_date=yesterday, method='Cash',
            reference_no='', request_id=str(uuid4())), **overrides)

    def submit(session, data, expected=200):
        return call(session, payments, 'POST', data, expected=expected)

    def assert_balance(bill, paid, remaining, status):
        assert (bill['paid'], bill['balance'], bill['payment_status']) == (paid, remaining, status), bill

    original = call(owner, '/permissions/staff')
    try:
        call(owner, '/permissions/staff', 'PUT', dict(original, payments='edit', bills='view'))
        main = bill_for(pid, '18:00')
        concurrent = bill_for(pid, '18:30', '2025-11-28')
        duplicate = bill_for(other_id, '19:00')
        rollback = bill_for(other_id, '19:30')
        first = details(main)
        assert first['patient_name'] == name and first['bill_date'] == '2025-11-27'
        assert_balance(first, 0, 2500.50, 'Unpaid')
        assert {b['id'] for b in call(staff, options)}.issuperset([main, concurrent, duplicate, rollback])
        call(pat, options, expected=403)
        submit(pat, payload(main), expected=403)
        submit(staff, payload(main, patient_id=other_id), expected=400)
        for updates, field in [
            ({'bill_id': ''}, 'bill_id'), ({'amount': ''}, 'amount'), ({'amount': '0'}, 'amount'),
            ({'amount': '-1'}, 'amount'), ({'amount': '1e3'}, 'amount'), ({'amount': '10.123'}, 'amount'),
            ({'payment_date': ''}, 'payment_date'), ({'payment_date': '2026-02-30'}, 'payment_date'),
            ({'payment_date': (today + timedelta(days=1)).isoformat()}, 'payment_date'),
            ({'method': ''}, 'method'), ({'method': 'Card'}, 'method'),
            ({'method': 'PayPal', 'reference_no': 'A' * 256}, 'reference_no')
        ]:
            data = payload(main)
            data.update(updates)
            assert submit(staff, data, expected=400)['field'] == field
        for method, message in [
            ('GCash', 'Please enter the GCash reference number.'),
            ('PayPal', 'Please enter the PayPal transaction ID.'),
            ('Bank Transfer', 'Please enter the bank transfer reference number.')
        ]:
            assert submit(staff, payload(main, method=method, reference_no='   '), expected=400) == {
                'field': 'reference_no', 'message': message
            }
            assert submit(staff, payload(main, method=method, reference_no='<invalid>'), expected=400) == {
                'field': 'reference_no', 'message': 'Please enter a valid transaction reference number.'
            }
        first_request = payload(main, patient_id=pid, expected_balance='2500.50', reference_no='A' * 256)
        first_result = submit(staff, first_request)
        assert_balance(first_result['bill'], 1000.50, 1500, 'Partially paid')
        replay = submit(staff, first_request)
        assert replay['id'] == first_result['id'] and replay['replayed'] is True
        submit(staff, dict(first_request, amount='99.99'), expected=409)
        error = submit(staff, payload(main, '1500.01'), expected=400)
        assert error == {'field': 'amount', 'message': 'Payment cannot exceed the outstanding balance of \u20B11,500.00.'}
        assert submit(staff, payload(main, '500.25', expected_balance='2500.50'), expected=409)['field'] == 'amount'
        second = submit(owner, payload(main, '500.25', method='GCash', reference_no='  000QA-GCASH-1001  ', expected_balance='1500.00'))
        assert_balance(second['bill'], 1500.75, 999.75, 'Partially paid')
        duplicate_reference = submit(staff, payload(concurrent, '0.01', method='GCash',
            reference_no='000qa-gcash-1001'), expected=409)
        assert duplicate_reference == {'field': 'reference_no', 'message': 'This transaction reference has already been recorded.'}
        paypal_request = payload(main, '200.50', method='PayPal', reference_no='  000QA-PAYPAL-ID  ',
            expected_balance='999.75')
        paypal = submit(staff, paypal_request)
        assert submit(staff, paypal_request)['id'] == paypal['id']
        assert_balance(paypal['bill'], 1701.25, 799.25, 'Partially paid')
        last = submit(staff, payload(main, '799.25', method='Bank Transfer', reference_no=' 000QA-BANK/TRANSFER ',
            expected_balance='799.25'))
        assert_balance(last['bill'], 2500.50, 0, 'Paid')
        assert all(row['id'] != main for row in call(staff, options))
        submit(staff, payload(main, '0.01'), expected=400)
        history = [p for p in call(pat, payments) if p['bill_id'] == main]
        assert [p['id'] for p in history] == [last['id'], paypal['id'], second['id'], first_result['id']]
        assert [p['amount'] for p in history] == [799.25, 200.50, 500.25, 1000.50]
        assert [(p['method'], p['reference_no']) for p in history] == [
            ('Bank transfer', '000QA-BANK/TRANSFER'), ('PayPal', '000QA-PAYPAL-ID'),
            ('GCash', '000QA-GCASH-1001'), ('Cash', None)
        ]
        assert all(p['payment_date'] == yesterday for p in history)
        assert all(p['patient_name'] == name for p in history)
        assert not any(p['bill_id'] == main for p in call(other_pat, payments))
        ledger = [row for row in call(owner, '/records/income') if row['payment_id'] in [p['id'] for p in history]]
        assert len(ledger) == 4 and sum(row['amount'] for row in ledger) == 2500.50
        assert all(row['source'] == 'Patient payment' and row['patient_name'] == name for row in ledger)
        gcash_income = next(row for row in ledger if row['payment_id'] == second['id'])
        assert (gcash_income['payment_method'], gcash_income['reference_no'], gcash_income['bill_id']) == ('GCash', '000QA-GCASH-1001', main)
        income_path = '/records/income/' + str(gcash_income['id'])
        assert call(owner, income_path) == gcash_income
        call(owner, income_path, 'PUT', dict(amount='99'), expected=400)
        call(owner, income_path, 'DELETE', expected=400)
        call(pat, income_path, expected=403)
        receipt_path = f"{payments}/{second['id']}/receipt"
        receipt = call(staff, receipt_path)
        assert receipt['payment']['recorded_by'] == 'owner'
        assert call(owner, f"{payments}/{first_result['id']}/receipt")['payment']['recorded_by'] == staff_username
        assert receipt['payment']['receipt_number'] == second['id'] and receipt['payment']['amount'] == 500.25
        assert receipt['bill']['balance'] == 0 and receipt['bill']['paid'] == 2500.50
        assert call(staff, receipt_path) == receipt
        assert 'recorded_by' not in call(pat, receipt_path)['payment']
        call(other_pat, receipt_path, expected=404)
        assert call(pat, f'/records/bills/{main}/payments') == history
        assert call(other_pat, f'/records/bills/{main}/payments') == []
        assert call(owner, income_path) == gcash_income
        call(owner, '/permissions/staff', 'PUT', dict(original, payments='none', bills='view', income='view'))
        limited = call(staff, income_path)
        assert limited['amount'] == 500.25 and limited['payment_method'] == 'GCash'
        assert all(field not in limited for field in ('bill_id', 'patient_id', 'patient_name', 'reference_no'))
        call(staff, receipt_path, expected=403)
        call(owner, '/permissions/staff', 'PUT', dict(original, payments='edit', bills='view'))

        def compete(request):
            session = login('owner', owner_password)
            try:
                return submit(session, request)['id']
            except AssertionError as error:
                assert 'received 400' in str(error)
                return None

        with ThreadPoolExecutor(max_workers=2) as pool:
            outcomes = list(pool.map(compete, [payload(concurrent, '1500.00'), payload(concurrent, '1500.00')]))
        assert sum(value is not None for value in outcomes) == 1
        late = details(concurrent)
        assert_balance(late, 1500, 1000.50, 'Partially paid')
        assert late['status'] == 'Overdue'

        same_request = payload(duplicate, '2500.50', expected_balance='2500.50')
        with ThreadPoolExecutor(max_workers=2) as pool:
            repeated = list(pool.map(compete, [same_request, same_request]))
        assert repeated[0] is not None and repeated[0] == repeated[1]
        assert len([row for row in call(owner, '/records/income') if row['payment_id'] == repeated[0]]) == 1
        assert_balance(details(duplicate), 2500.50, 0, 'Paid')

        if os.environ.get('CLINIC_TEST_FORCE_INCOME_FAILURE') == '1':
            submit(owner, payload(rollback, '500.00', method='GCash', reference_no='QA-ROLLBACK'), expected=409)
            assert all(row['bill_id'] != rollback for row in call(owner, payments))
            assert_balance(details(rollback), 0, 2500.50, 'Unpaid')

        banked = [
            payload(concurrent, '10.00', method='Bank transfer', reference_no='QA-CONCURRENT-REF-' + tag),
            payload(rollback, '10.00', method='Bank Transfer', reference_no='qa-concurrent-ref-' + tag),
        ]

        def record_same_reference(request):
            session = login('owner', owner_password)
            try:
                return submit(session, request)['id']
            except AssertionError as error:
                assert 'received 409' in str(error) and 'already been recorded' in str(error)
                return None

        with ThreadPoolExecutor(max_workers=2) as pool:
            outcomes = list(pool.map(record_same_reference, banked))
        assert sum(value is not None for value in outcomes) == 1
        provider_payments = [p for p in call(owner, payments) if p['id'] in outcomes]
        assert len(provider_payments) == 1 and provider_payments[0]['amount'] == 10
        call(owner, '/permissions/staff', 'PUT', dict(original, payments='view', bills='view'))
        submit(staff, payload(rollback), expected=403)
        call(staff, options, expected=403)
        assert any(p['id'] == last['id'] for p in call(staff, payments))
        call(owner, f'/records/patients/{pid}', 'PUT', dict(name='Renamed QA Patient ' + tag))
        assert call(owner, receipt_path)['payment']['patient_name'] == name
        assert call(owner, income_path)['patient_name'] == name
        print('PASS: partial/full payments, exact ledger, shared receipts, protected income, privacy, historical names, replay, concurrency, and rollback.')
    finally:
        call(owner, '/permissions/staff', 'PUT', original)


if __name__ == '__main__':
    verify()
