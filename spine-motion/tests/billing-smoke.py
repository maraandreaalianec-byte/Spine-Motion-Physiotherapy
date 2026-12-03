"""Use only a disposable PostgreSQL clinic API on loopback."""
from concurrent.futures import ThreadPoolExecutor
from datetime import datetime, timedelta, timezone
import os
from pathlib import Path
import runpy
import secrets
from urllib.parse import urlsplit


def verify():
    base = urlsplit(os.environ['CLINIC_TEST_URL'])
    assert base.scheme == 'http' and base.hostname == '127.0.0.1' and base.port not in (None, 8080)
    helper = runpy.run_path(str(Path(__file__).with_name('auth-smoke.py')))
    client, call = helper['client'], helper['call']
    tag = secrets.token_hex(4)
    password = os.environ['CLINIC_TEST_OWNER_PASSWORD']
    day = datetime.now(timezone(timedelta(hours=8))).date()
    service_name = 'Sports Rehabilitation QA ' + tag
    choices = '/records/bills/appointments'
    bills = '/records/bills'

    def login(username, secret):
        session = client()
        call(session, '/login', 'POST', dict(portal='clinic', username=username, password=secret))
        return session

    def patient(surname, mobile):
        session = client()
        secret = secrets.token_urlsafe(24)
        name = 'QA Billing ' + surname + ' ' + tag
        pid = call(session, '/register', 'POST', dict(portal='patient', username=name, name=name, password=secret,
            confirmPassword=secret, birth_date='1998-02-10', mobile=mobile, condition_name='Fictional',
            consent=True))['patient_id']
        return session, pid

    owner = login('owner', password)
    patient_portal, pid = patient('Santos', '09170019501')
    stranger, stranger_id = patient('Reyes', '09170019502')
    staff_password = secrets.token_urlsafe(24)
    staff_name = 'qa-billing-staff-' + tag
    call(owner, '/records/users', 'POST', dict(username=staff_name, name='QA Billing Staff', role='STAFF',
        active=True, password=staff_password))
    staff = client()
    helper["activate_managed_account"](staff, staff_name, staff_password)
    original = call(owner, '/permissions/staff')
    policy = dict(original, appointments='edit', bills='edit', payments='edit', services='view', patients='view')

    def appointment(date, time, status='Completed'):
        return call(owner, '/records/appointments', 'POST', dict(patient_id=pid, service_id=service,
            visit_date=date, visit_time=time, visit_type='In clinic', status=status))['id']

    def make_bill(session, visit, expected=200, **overrides):
        request = dict(appointment_id=visit, bill_date=day.isoformat(), due_date=day.isoformat())
        request.update(overrides)
        return call(session, bills, 'POST', request, expected=expected)

    def get_bill(session, bill_id):
        return next(bill for bill in call(session, bills) if bill['id'] == bill_id)

    try:
        call(owner, '/permissions/staff', 'PUT', policy)
        original_income = call(owner, '/records/income')
        service = call(owner, '/records/services', 'POST', dict(name=service_name, rate='1500.50'))['id']
        call(owner, '/records/services', 'POST', dict(name='  '+service_name.swapcase()+'  ', rate='0'), expected=409)
        for invalid in ('-1', '15.999', '1e2', 'PHP 600'):
            call(owner, '/records/services', 'POST', dict(name='Invalid rate '+tag, rate=invalid), expected=400)
        assert any(row['id'] == service for row in call(patient_portal, '/records/services'))
        assert any(row['id'] == service for row in call(staff, '/records/services'))
        call(staff, f'/records/services/{service}', 'PUT', dict(rate='75'), expected=403)
        call(patient_portal, f'/records/services/{service}', 'PUT', dict(rate='75'), expected=403)
        requested_day = day + timedelta(days=117)
        if requested_day.weekday() == 6:
            requested_day += timedelta(days=1)
        patient_visit = call(patient_portal, '/records/appointments', 'POST', dict(service_id=service,
            visit_date=requested_day.isoformat(), visit_time='09:00' if requested_day.weekday() == 5 else '18:00',
            visit_type='In clinic'))['id']
        assert patient_visit not in [visit['id'] for visit in call(staff, choices)]
        call(staff, f'/records/appointments/{patient_visit}', 'PUT', dict(status='Scheduled'))
        call(staff, f'/records/appointments/{patient_visit}', 'PUT', dict(status='Completed'))
        call(staff, f'/records/appointments/{patient_visit}', 'PUT', dict(status='Completed'))
        assert all(bill['appointment_id'] != patient_visit for bill in call(owner, bills)), 'Issuance requires confirmation'
        quote = call(staff, f'{choices}/{patient_visit}')
        assert quote['service_id'] == service and quote['service_name'] == service_name
        assert quote['service_rate'] == 1500.50 and quote['patient_id'] == pid
        standard = make_bill(staff, patient_visit, patient_id=pid, amount='1',
            expected_service_id=service, expected_service_rate='1500.50')['id']
        issued = get_bill(owner, standard)
        assert (issued['amount'], issued['discount'], issued['service_rate'], issued['discount_type']) == (1500.50, 0, 1500.50, None)
        assert all(visit['id'] != patient_visit for visit in call(staff, choices))
        assert make_bill(staff, patient_visit, expected=409)['field'] == 'appointment_id'
        call(patient_portal, choices, expected=403)
        make_bill(patient_portal, patient_visit, expected=403)
        assert call(owner, '/records/income') == original_income, 'Issuing a bill must not collect income'

        visit_ph, visit_senior, visit_others, visit_zero = [
            appointment('2024-08-02', time) for time in ['18:00', '18:30', '19:00', '19:30']
        ]
        visit_pending = appointment('2024-08-03', '09:00', status='Pending')
        assert visit_pending not in [row['id'] for row in call(staff, choices)]
        make_bill(owner, visit_pending, expected=409)
        for attributes, field in [
            ({'discount': '-1'}, 'discount'), ({'discount': '1.005'}, 'discount'),
            ({'discount': '1'}, 'discount_type'), ({'discount': '1', 'discount_type': 'Others'}, 'discount_source'),
            ({'discount': '1500.51', 'discount_type': 'PhilHealth'}, 'discount'),
            ({'bill_date': '2026-02-30'}, 'bill_date'), ({'due_date': '1900-01-01'}, 'due_date'),
            ({'patient_id': stranger_id}, 'appointment_id'),
        ]:
            assert make_bill(owner, visit_ph, expected=400, **attributes)['field'] == field

        ph = make_bill(owner, visit_ph, discount='100.50', discount_type='PhilHealth', discount_source='Ignored stale field')['id']
        senior = make_bill(staff, visit_senior, discount='200.00', discount_type='Senior Citizen')['id']
        assert get_bill(staff, ph)['discount_source'] is None
        assert get_bill(owner, senior)['discount_type'] == 'Senior Citizen'
        fully = make_bill(staff, visit_zero, discount='1500.50', discount_type='PhilHealth')['id']
        zero = get_bill(owner, fully)
        assert (zero['amount'], zero['balance'], zero['status']) == (0, 0, 'Paid')
        assert not any(bill['id'] == fully for bill in call(staff, '/records/payments/bills'))
        assert call(owner, '/records/income') == original_income

        renamed = service_name + ' Updated'
        call(owner, f'/records/services/{service}', 'PUT', dict(rate='1600.50', name=renamed))
        assert make_bill(staff, visit_others, expected=409,
            expected_service_rate='1600.50', expected_service_id=service)['field'] == 'service_rate'
        after_rate_change = get_bill(staff, standard)
        assert (after_rate_change['amount'], after_rate_change['service_rate'], after_rate_change['service_name']) == (1500.50, 1500.50, service_name)
        fresh = call(staff, f'{choices}/{visit_others}')
        assert (fresh['service_rate'], fresh['service_name']) == (1500.50, service_name)
        others = make_bill(staff, visit_others, discount='100.25', discount_type='Others',
            discount_source='  QA approved promotion  ', expected_service_rate='1500.50')['id']
        result = get_bill(owner, others)
        assert (result['service_subtotal'], result['discount_source'], result['amount'], result['balance']) == (
            1500.50, 'QA approved promotion', 1400.25, 1400.25)
        assert get_bill(patient_portal, others)['discount_type'] == 'Others'
        assert all('discount_source' not in bill for bill in call(patient_portal, bills))
        assert all(bill['id'] != others for bill in call(stranger, bills))

        first = call(staff, '/records/payments', 'POST', dict(bill_id=others, amount='500.25',
            payment_date=day.isoformat(), method='Cash'))
        assert first['bill']['balance'] == 900 and first['bill']['payment_status'] == 'Partially paid'
        second = call(owner, '/records/payments', 'POST', dict(bill_id=others, amount='900',
            payment_date=day.isoformat(), method='PayPal', reference_no='QA-BILL-PAYPAL-' + tag))
        assert second['bill']['status'] == 'Paid' and second['bill']['balance'] == 0
        
        income = [row for row in call(owner, '/records/income') if row['payment_id'] in {first['id'], second['id']}]
        assert len(income) == 2 and sum(row['amount'] for row in income) == 1400.25
        call(owner, f'/records/services/{service}', 'PUT', dict(name=renamed + ' Again', rate='1700.00'))
        assert get_bill(owner, others)['service_rate'] == 1500.50
        income_after_update = [row for row in call(owner, '/records/income') if row['payment_id'] in {first['id'], second['id']}]
        assert income_after_update == income
        assert all(row['service_name'] == service_name for row in income)
        assert len([row for row in call(patient_portal, '/records/payments') if row['bill_id'] == others]) == 2

        concurrent = appointment('2024-08-09', '18:00')
        assert call(owner, f'{choices}/{concurrent}')['service_rate'] == 1700
        def issue_bill(_):
            session = login('owner', password)
            try:
                return make_bill(session, concurrent)['id']
            except AssertionError as error:
                assert 'received 409' in str(error)
                return None
        with ThreadPoolExecutor(max_workers=2) as executor:
            outcomes = list(executor.map(issue_bill, (1, 2)))
        assert sum(value is not None for value in outcomes) == 1
        call(owner, f'/records/services/{service}', 'DELETE')
        call(owner, f'/records/services/{service}', 'DELETE')
        assert all(row['id'] != service for row in call(patient_portal, '/records/services'))
        assert any(row['id'] == service and not row['active'] for row in call(owner, '/records/services'))
        call(owner, '/records/appointments', 'POST', dict(patient_id=pid, service_id=service,
            visit_date='2024-08-09', visit_time='18:30', visit_type='In clinic', status='Scheduled'), expected=400)
        assert any(row['id'] == patient_visit and row['service_rate'] == 1500.50 for row in call(patient_portal, '/records/appointments'))
        assert get_bill(patient_portal, standard)['service_name'] == service_name
        print('PASS: service validation and deactivation, appointment snapshots, concurrent bill issuance, discounts, partial/full payments, and income.')
    finally:
        call(owner, '/permissions/staff', 'PUT', original)


if __name__ == '__main__':
    verify()
