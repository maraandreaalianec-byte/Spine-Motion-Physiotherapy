"""Run against a disposable PostgreSQL clinic API on a nonproduction loopback port."""

from concurrent.futures import ThreadPoolExecutor
from decimal import Decimal
import os
from pathlib import Path
import runpy
import sys
from urllib.parse import urlparse


def run():
    url = urlparse(os.environ.get("CLINIC_TEST_URL", ""))
    if (os.environ.get("CLINIC_TEST_DISPOSABLE") != "yes" or url.scheme != "http"
            or url.hostname != "127.0.0.1" or not url.port or url.port in {8080, 5173}):
        raise RuntimeError("Use an explicitly confirmed disposable loopback database and backend.")
    helpers = runpy.run_path(str(Path(__file__).with_name("auth-smoke.py")))
    client, call = helpers["client"], helpers["call"]
    owner = client()
    password = os.environ["CLINIC_TEST_OWNER_PASSWORD"]
    call(owner, "/login", "POST", dict(portal="clinic", username="owner", password=password))
    def create(module, values, status=200, session=owner):
        return call(session, "/imports/" + module, "POST", values, expected=status)
    def find(module, record_id, session=owner):
        return next(row for row in call(session, "/records/" + module) if row["id"] == record_id)

    if "--verify-restart" in sys.argv:
        patient = next(row for row in call(owner, "/records/patients") if row["mobile"] == "09171230041")
        assert patient["name"] == "Fictional Import, Patient" and patient["consent_date"][:10] == "2024-04-12"
        imported_bill = next(row for row in call(owner, "/records/bills") if row["patient_id"] == patient["id"])
        assert Decimal(str(imported_bill["balance"])) == Decimal("400")
        print("PASS: imported patient, historical bill and linked balance persisted after backend restart.")
        return

    patient_data = dict(name="Fictional Import, Patient", birth_date="1999-04-08", sex="Other",
                        mobile="09171230041", email="import-fixture@example.test", address="Fixture only",
                        condition_name="Fictional condition", consent=True, consent_date="2024-04-12")
    create("patients", patient_data, 401, client())
    create("patients", dict(patient_data, consent=False), 400)
    create("patients", dict(patient_data, consent_date=""), 400)
    create("patients", dict(patient_data, consent_date="1990-04-12"), 400)
    create("patients", dict(patient_data, id=921), 400)
    patient = create("patients", patient_data)["id"]
    assert call(owner, f"/records/patients/{patient}/account")["status"] == "unlinked"
    assert find("patients", patient)["consent_date"][:10] == "2024-04-12"
    create("patients", dict(patient_data, name="FICTIONAL IMPORT, PATIENT"), 409)
    different = create("patients", dict(patient_data, mobile="09171230042", email="import-other@example.test"))["id"]
    assert different != patient

    service = create("services", dict(name="Fictional Imported Service", rate="1100"))["id"]
    assert Decimal(str(find("services", service)["rate"])) == 1100
    create("services", dict(name="Fictional Imported Service", rate="1100.00"), 409)
    category = create("categories", dict(name="Fictional Imported Category", status="Active"))["id"]
    assert find("categories", category)["status"] == "Active"
    visit_data = dict(patient_id=patient, service_id=service, visit_date="2024-04-15", visit_time="18:00",
                      status="Completed", visit_type="In clinic")
    create("appointments", dict(visit_data, patient_id=999999999), 400)
    appointment = create("appointments", visit_data)["id"]
    assert find("appointments", appointment)["visit_date"] == "2024-04-15"
    create("appointments", dict(visit_data, visit_time="18:00:00"), 409)
    assert not any(row["appointment_id"] == appointment for row in call(owner, "/reminders/deliveries"))

    note_data = dict(patient_id=patient, appointment_id=appointment, session_date="2024-04-15", diagnosis="Fictional",
                     subjective="Fictional, symptoms\nsecond line", objective="Fictional findings",
                     assessment="Fictional assessment", plan="Fictional plan")
    create("notes", dict(note_data, patient_id=different), 400)
    create("notes", dict(note_data, session_date="2024-04-16"), 400)
    note = create("notes", note_data)["id"]
    assert find("notes", note)["status"] == "Finalized"
    assert find("notes", note)["session_date"][:10] == "2024-04-15"
    assert not find("notes", note)["share_with_patient"]
    assert any(row["id"] == note for row in call(owner, "/records/notes?patientId=" + str(patient)))
    create("notes", note_data, 409)
    standalone = create("notes", dict(note_data, appointment_id="", session_date="2024-04-10"))["id"]
    assert find("notes", standalone)["appointment_id"] is None

    bill_data = dict(appointment_id=appointment, patient_id=patient, bill_date="2024-04-15", due_date="2024-04-29",
                     amount="900.00", discount="100.00", discount_type="Senior Citizen")
    create("bills", dict(bill_data, patient_id=different), 400)
    bill = create("bills", bill_data)["id"]
    assert Decimal(str(find("bills", bill)["amount"])) == 900
    assert Decimal(str(find("bills", bill)["service_rate"])) == 1000
    create("bills", bill_data, 409)
    payment_data = dict(bill_id=bill, amount="500.00", payment_date="2024-04-16", method="Cash")
    create("payments", dict(payment_data, amount="99999.00"), 400)
    payment = create("payments", payment_data)["id"]
    create("payments", dict(payment_data, amount="500"), 409)
    assert Decimal(str(find("bills", bill)["balance"])) == 400
    assert find("payments", payment)["payment_date"][:10] == "2024-04-16"
    assert call(owner, f"/records/payments/{payment}/receipt")["payment"]["id"] == payment
    assert len([entry for entry in call(owner, "/records/income") if entry["payment_id"] == payment]) == 1
    create("income", dict(description=f"Payment for bill {bill}", source="Patient payment", amount="500",
                         transaction_date="2024-04-16"), 400)
    income = create("income", dict(description="Independent historical income", source="Other", amount="500",
                                  transaction_date="2024-04-16"))["id"]
    assert find("income", income)["transaction_date"][:10] == "2024-04-16"

    expense_data = dict(category_id=category, payee="Fictional Vendor", description="Fictional historical expense",
                        amount="100.00", transaction_date="2024-04-17")
    create("expenses", dict(expense_data, category_id=999999999), 400)
    create("expenses", dict(expense_data, amount="-1.00"), 400)
    manual = call(owner, "/records/expenses", "POST", dict(expense_data, description="Existing independent expense"))["id"]
    assert manual and create("expenses", dict(expense_data, description="Existing independent expense"), 409)
    second_owner = client()
    call(second_owner, "/login", "POST", dict(portal="clinic", username="owner", password=password))
    def submit(session):
        try:
            return create("expenses", expense_data, session=session)["id"]
        except AssertionError as error:
            if "received 409" not in str(error):
                raise
            return None
    with ThreadPoolExecutor(max_workers=2) as workers:
        created = [record for record in workers.map(submit, (owner, second_owner)) if record is not None]
    assert len(created) == 1
    assert find("expenses", created[0])["transaction_date"][:10] == "2024-04-17"

    staff_password = "Disposable staff imported data fixture 41"
    call(owner, "/records/users", "POST", dict(username="import_fixture_staff", name="Fictional Import Staff",
                                               role="STAFF", active=True, password=staff_password))
    staff = client()
    call(staff, "/login", "POST", dict(portal="clinic", username="import_fixture_staff", password=staff_password))
    create("income", dict(description="Unauthorized", source="Other", amount=104, transaction_date="2024-04-16"),
           403, staff)
    create("recurring", {}, 400)
    audit = call(owner, "/audit")
    assert {r["record_type"] for r in audit if r["action"] == "IMPORT"} >= {
        "patients", "services", "categories", "appointments", "notes", "bills", "payments", "income", "expenses",
    }
    print("PASS: all nine import types, original dates, archived workflow boundaries, historical billing, one linked income,"
          " validation, owner-only authorization, active references, audit, and concurrent replay protection.")


if __name__ == "__main__":
    run()
