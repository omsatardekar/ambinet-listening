"""Front desk workspace: the dashboard (counts, waiting room, doctors busy or available), arrivals with doctor assignment and walk-ins, the consent overview, and that doctors see the result at once."""
from __future__ import annotations

from datetime import timedelta

import pytest
from sqlalchemy import select

from backend.app.webapp import admin, admin_audit, admin_ops, doctor_extra, frontdesk_ops
from backend.app.webapp.models import ActivityLog, Appointment, Patient, utcnow
from test_webapp_doctor import env, login, make_patient, start, uid  # noqa: F401  (the shared fixtures)


@pytest.fixture()
def x(env):
    for r in (frontdesk_ops.router, admin.router, admin_ops.router, admin_audit.router, doctor_extra.router):
        env.app.include_router(r)
    return env


def window():
    return {"start": (utcnow() - timedelta(hours=12)).isoformat() + "Z", "end": (utcnow() + timedelta(hours=12)).isoformat() + "Z"}


def desk(x):
    return login(x, "front@clinic.org")


# ------------------------------------------------------------------ access
def test_only_the_front_desk_uses_these_routes(x):
    for email in ("doc@clinic.org", "admin@clinic.org"):
        c = login(x, email)
        assert c.get("/api/frontdesk/dashboard", params=window()).status_code == 403
        assert c.get("/api/frontdesk/consents").status_code == 403
        assert c.post("/api/frontdesk/arrivals", json={"patient_id": "x"}).status_code == 403


# ------------------------------------------------------------------ dashboard
def test_dashboard_counts_the_waiting_room_and_doctor_availability(x):
    _, a1 = make_patient(x, status="checked_in")
    _, a2 = make_patient(x, mrn="PAT-100002", name="Noah", status="in_room", doctor="doc2@clinic.org")
    _, a3 = make_patient(x, mrn="PAT-100003", name="Ivy", status="scheduled")
    _, a4 = make_patient(x, mrn="PAT-100004", name="Lena", status="completed")
    _, a5 = make_patient(x, mrn="PAT-100005", name="Cora", status="cancelled")
    with x.factory() as s:
        s.get(Appointment, a1).checked_in_at = utcnow() - timedelta(minutes=12)
        s.commit()
    d = desk(x).get("/api/frontdesk/dashboard", params=window()).json()
    assert d["counts"] == {"patients": 4, "arrived": 3, "waiting": 1, "in_consultation": 1, "completed": 1, "expected": 1, "cancelled": 1}
    assert [q["patient"]["name"] for q in d["queue"]] == ["Priya Raman"] and d["queue"][0]["wait_min"] >= 12 and d["queue"][0]["doctor"]["name"] == "Dr. Maya Patel"
    by = {doc["name"]: doc for doc in d["doctors"]}
    assert by["Dr. Linh Nguyen"]["status"] == "busy" and by["Dr. Linh Nguyen"]["current_patient"] == "Noah Raman"
    assert by["Dr. Maya Patel"]["status"] == "available" and by["Dr. Maya Patel"]["waiting"] == 1 and by["Dr. Maya Patel"]["next"]["patient"] == "Ivy Raman"
    assert by["Dr. Maya Patel"]["staff_code"] == "DOC-001" or by["Dr. Maya Patel"]["staff_code"] is None


def test_a_doctor_recording_a_visit_is_busy_even_without_a_room_status(x):
    _, a1 = make_patient(x)
    login(x).post("/api/doctor/encounters", json={"appointment_id": a1})            # the doctor opens the visit: the appointment goes in_room
    with x.factory() as s:
        s.get(Appointment, a1).status = "checked_in"                                 # but suppose only the visit itself is open
        s.commit()
    docs = desk(x).get("/api/frontdesk/doctors", params=window()).json()
    assert next(d for d in docs if d["name"] == "Dr. Maya Patel")["status"] == "busy"


# ------------------------------------------------------------------ arrival
def test_checking_in_a_booked_patient_puts_them_in_the_doctors_queue_and_the_admin_numbers(x):
    pid, appt = make_patient(x, status="scheduled")
    r = desk(x).post("/api/frontdesk/arrivals", json={"patient_id": pid})
    assert r.status_code == 201 and r.json()["walk_in"] is False and r.json()["appointment"]["status"] == "checked_in" and r.json()["ahead"] == 0
    q = login(x).get("/api/doctor/dashboard", params=window()).json()["queue"]
    assert [i["patient"]["name"] for i in q] == ["Priya Raman"] and q[0]["status"] == "checked_in"                # the doctor's queue updated by itself
    assert login(x, "admin@clinic.org").get("/api/admin/dashboard", params={**window(), "tz": 0}).json()["today"]["appointments"] >= 1
    again = desk(x).post("/api/frontdesk/arrivals", json={"patient_id": pid})
    assert again.status_code == 409 and again.json()["detail"]["code"] == "already_here"


def test_a_booked_patient_can_be_sent_to_another_doctor_at_the_desk(x):
    pid, appt = make_patient(x, status="scheduled")
    other = uid(x, "doc2@clinic.org")
    r = desk(x).post("/api/frontdesk/arrivals", json={"patient_id": pid, "doctor_id": other, "reason": "Needs cardiology"})
    assert r.status_code == 201 and r.json()["appointment"]["doctor"]["name"] == "Dr. Linh Nguyen" and r.json()["appointment"]["reason"] == "Needs cardiology"
    d2 = login(x, "doc2@clinic.org")
    assert [i["patient"]["name"] for i in d2.get("/api/doctor/dashboard", params=window()).json()["queue"]] == ["Priya Raman"]
    assert d2.get(f"/api/doctor/patients/{pid}").status_code == 200                                              # and that doctor may open the chart
    with x.factory() as s:
        assert s.scalar(select(Appointment).where(Appointment.id == appt)).doctor_id == other


def test_a_walk_in_needs_a_doctor_and_creates_the_visit_and_joins_the_queue_in_order(x):
    p1, _ = make_patient(x, status="completed", mrn="PAT-100001", name="Old")
    p2, _ = make_patient(x, status="completed", mrn="PAT-100002", name="Mid")
    with x.factory() as s:
        for a in s.scalars(select(Appointment)):
            a.status = "completed"
        s.commit()
    c, doc = desk(x), uid(x)
    assert c.post("/api/frontdesk/arrivals", json={"patient_id": p1}).json()["detail"]["code"] == "choose_doctor"
    first = c.post("/api/frontdesk/arrivals", json={"patient_id": p1, "doctor_id": doc, "reason": "Sore throat"}).json()
    second = c.post("/api/frontdesk/arrivals", json={"patient_id": p2, "doctor_id": doc}).json()
    assert first["walk_in"] is True and first["ahead"] == 0 and second["ahead"] == 1 and second["appointment"]["reason"] == "Walk-in"
    q = c.get("/api/frontdesk/dashboard", params=window()).json()["queue"]
    assert [i["patient"]["name"] for i in q] == ["Old Raman", "Mid Raman"] and [i["position"] for i in q] == [1, 2]
    with x.factory() as s:
        log = [a.detail for a in s.scalars(select(ActivityLog).where(ActivityLog.action == "APPOINTMENT_CHECK_IN"))]
        assert any("walk-in" in d and "PAT-100001" in d for d in log)


def test_no_consent_means_no_check_in(x):
    pid, _ = make_patient(x, consent=False, status="scheduled")
    r = desk(x).post("/api/frontdesk/arrivals", json={"patient_id": pid})
    assert r.status_code == 409 and r.json()["detail"]["code"] == "consent_required" and r.json()["detail"]["patient_id"] == pid
    with x.factory() as s:
        assert s.scalar(select(Appointment)).status == "scheduled"


def test_a_deactivated_patient_cannot_arrive(x):
    pid, _ = make_patient(x, status="scheduled")
    with x.factory() as s:
        s.get(Patient, pid).is_active = False
        s.commit()
    assert desk(x).post("/api/frontdesk/arrivals", json={"patient_id": pid}).status_code == 404


# ------------------------------------------------------------------ search and consent overview
def test_search_shows_the_last_visit_date(x):
    pid, appt = make_patient(x, status="completed")
    row = desk(x).get("/api/patients", params={"q": "PAT-100001"}).json()[0]
    assert row["mrn"] == "PAT-100001" and row["last_visit"]
    fresh, _ = make_patient(x, mrn="PAT-100002", name="Noah", status="scheduled")
    assert next(r for r in desk(x).get("/api/patients", params={"q": "Noah"}).json())["last_visit"] is None


def test_consent_overview_lists_trouble_first_and_filters(x):
    make_patient(x)
    make_patient(x, consent=False, mrn="PAT-100002", name="Noah")
    c = desk(x)
    body = c.get("/api/frontdesk/consents").json()
    assert body["counts"]["valid"] == 1 and body["counts"]["missing"] == 1 and body["items"][0]["consent"]["status"] == "missing" and body["items"][0]["consent"]["recording_enabled"] is False
    assert [i["patient"]["mrn"] for i in c.get("/api/frontdesk/consents", params={"status": "valid"}).json()["items"]] == ["PAT-100001"]
    assert [i["patient"]["mrn"] for i in c.get("/api/frontdesk/consents", params={"q": "noah"}).json()["items"]] == ["PAT-100002"]
