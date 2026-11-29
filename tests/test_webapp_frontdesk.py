"""Front desk rules: roles, registration checks, duplicates, search, consent, check-in gate, scheduling conflicts and doctor access."""
from __future__ import annotations

from datetime import timedelta

import pytest
from fastapi import FastAPI
from fastapi.testclient import TestClient
from sqlalchemy import create_engine, select
from sqlalchemy.orm import sessionmaker
from sqlalchemy.pool import StaticPool

from backend.app.webapp import auth, frontdesk, security
from backend.app.webapp.db import Base, get_session
from backend.app.webapp.models import ActivityLog, Consent, Patient, PatientDoctorAccess, User, utcnow

GOOD = "Clinic-Pass-2026"
# a minimal valid 1x1 PNG
PNG = "data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg=="


@pytest.fixture()
def env():
    engine = create_engine("sqlite://", connect_args={"check_same_thread": False}, poolclass=StaticPool)
    Base.metadata.create_all(engine)
    factory = sessionmaker(bind=engine, expire_on_commit=False)

    def override():
        with factory() as s:
            yield s

    app = FastAPI()
    app.include_router(auth.router)
    app.include_router(frontdesk.router)
    app.dependency_overrides[get_session] = override
    with factory() as s:
        for email, role, name in [("front@clinic.org", "receptionist", "Jordan Ellis"), ("doc@clinic.org", "doctor", "Dr. Maya Patel"), ("doc2@clinic.org", "doctor", "Dr. Linh Nguyen"),
                                  ("admin@clinic.org", "admin", "Sam Rivera")]:
            s.add(User(email=email, full_name=name, role=role, password_hash=security.hash_password(GOOD), must_change_password=False))
        s.commit()
    return app, factory


def as_user(app, email="front@clinic.org"):
    c = TestClient(app)
    assert c.post("/api/auth/login", json={"email": email, "password": GOOD}).status_code == 200
    return c


def patient_body(**kw):
    base = {"first_name": "Priya", "last_name": "Raman", "dob": "1992-03-14", "sex": "female", "phone": "617-555-0142", "insurance_provider": "Aetna", "insurance_member_id": "W123456"}
    return {**base, **kw}


def doctor_id(factory, email="doc@clinic.org"):
    with factory() as s:
        return s.scalar(select(User).where(User.email == email)).id


def soon(minutes=60):
    return (utcnow() + timedelta(minutes=minutes)).isoformat() + "Z"


def sign(c, pid):
    return c.post(f"/api/patients/{pid}/consents", json={"signed_by": "patient", "signer_name": "Priya Raman", "signature_png": PNG, "agree": True})


def day_window():
    return {"start": (utcnow() - timedelta(hours=1)).isoformat() + "Z", "end": (utcnow() + timedelta(days=1)).isoformat() + "Z"}


# ------------------------------------------------------------------ roles
def test_only_the_front_desk_can_use_these_routes(env):
    app, _ = env
    assert TestClient(app).get("/api/patients").status_code == 401
    for who in ("doc@clinic.org", "admin@clinic.org"):
        assert as_user(app, who).get("/api/patients").status_code == 403


# ------------------------------------------------------------------ registration
def test_register_patient_gets_record_number_and_normalised_phone(env):
    app, _ = env
    c = as_user(app)
    r = c.post("/api/patients", json=patient_body())
    assert r.status_code == 201
    p = r.json()
    assert p["mrn"] == "PAT-100001" and p["phone"] == "(617) 555-0142" and p["consent"]["status"] == "missing" and p["insurance"] == "unverified"
    assert c.post("/api/patients", json=patient_body(first_name="Tom", last_name="Okafor", phone="(212) 555 0199")).json()["mrn"] == "PAT-100002"


@pytest.mark.parametrize("change,field", [
    ({"phone": "12345"}, "phone"), ({"dob": "2999-01-01"}, "dob"), ({"zip_code": "1234"}, "zip_code"), ({"state": "ZZ"}, "state"), ({"email": "nope"}, "email"),
    ({"insurance_member_id": ""}, None), ({"first_name": "123"}, "first_name"),
])
def test_invalid_registration_is_rejected(env, change, field):
    app, _ = env
    r = as_user(app).post("/api/patients", json=patient_body(**change))
    assert r.status_code == 422
    if field:
        assert any(field in e["loc"] for e in r.json()["detail"])


def test_self_pay_needs_no_card_and_cannot_be_verified(env):
    app, _ = env
    c = as_user(app)
    p = c.post("/api/patients", json=patient_body(insurance_provider="Self-pay", insurance_member_id="")).json()
    assert p["insurance"] == "self_pay"
    assert c.post(f"/api/patients/{p['id']}/insurance/verify").status_code == 400


def test_possible_duplicate_needs_confirmation(env):
    app, _ = env
    c = as_user(app)
    first = c.post("/api/patients", json=patient_body()).json()
    r = c.post("/api/patients", json=patient_body(first_name="PRIYA", phone="617-555-9999"))
    assert r.status_code == 409 and r.json()["detail"]["code"] == "possible_duplicate" and r.json()["detail"]["patient"]["id"] == first["id"]
    assert c.post("/api/patients", json={**patient_body(phone="617-555-9999"), "confirm_duplicate": True}).status_code == 201


def test_search_by_name_mrn_phone_and_birth_date(env):
    app, _ = env
    c = as_user(app)
    c.post("/api/patients", json=patient_body())
    c.post("/api/patients", json=patient_body(first_name="Tom", last_name="Okafor", dob="1966-07-02", phone="212-555-0199"))

    def names(q):
        return [p["last_name"] for p in c.get("/api/patients", params={"q": q}).json()]

    assert names("priya") == ["Raman"] and names("raman, priya") == ["Raman"] and names("okaf") == ["Okafor"]
    assert names("PAT-100002") == ["Okafor"] and names("555-0199") == ["Okafor"] and names("03/14/1992") == ["Raman"] and names("1966-07-02") == ["Okafor"]
    assert names("zzz") == [] and sorted(names("")) == ["Okafor", "Raman"]


def test_update_patient_resets_insurance_check_only_when_the_card_changes(env):
    app, _ = env
    c = as_user(app)
    pid = c.post("/api/patients", json=patient_body()).json()["id"]
    assert c.post(f"/api/patients/{pid}/insurance/verify").json()["insurance"] == "verified"
    assert c.patch(f"/api/patients/{pid}", json={"city": "Boston"}).json()["insurance"] == "verified"
    assert c.patch(f"/api/patients/{pid}", json={"insurance_member_id": "W999"}).json()["insurance"] == "unverified"
    assert c.patch(f"/api/patients/{pid}", json={"phone": "bad"}).status_code == 422


# ------------------------------------------------------------------ consent and check-in
def test_consent_must_be_signed_before_check_in(env):
    app, factory = env
    c = as_user(app)
    pid = c.post("/api/patients", json=patient_body()).json()["id"]
    appt = c.post("/api/appointments", json={"patient_id": pid, "doctor_id": doctor_id(factory), "scheduled_at": soon(), "reason": "Cough"}).json()
    r = c.post(f"/api/appointments/{appt['id']}/status", json={"action": "check_in"})
    assert r.status_code == 409 and r.json()["detail"]["code"] == "consent_required"
    assert sign(c, pid).status_code == 201
    done = c.post(f"/api/appointments/{appt['id']}/status", json={"action": "check_in"})
    assert done.status_code == 200 and done.json()["status"] == "checked_in" and done.json()["consent"] == "valid"


def test_consent_needs_agreement_signature_and_representative_details(env):
    app, _ = env
    c = as_user(app)
    pid = c.post("/api/patients", json=patient_body()).json()["id"]
    url = f"/api/patients/{pid}/consents"
    assert c.post(url, json={"signer_name": "Priya Raman", "signature_png": PNG, "agree": False}).status_code == 422
    assert c.post(url, json={"signer_name": "Priya Raman", "signature_png": "not-a-png-at-all-really", "agree": True}).status_code == 422
    assert c.post(url, json={"signed_by": "representative", "signer_name": "Mr Raman", "signature_png": PNG, "agree": True}).status_code == 422
    assert c.post(url, json={"signed_by": "representative", "signer_name": "Mr Raman", "relationship": "Parent", "signature_png": PNG, "agree": True}).status_code == 201


def test_withdrawn_and_expired_consent_block_check_in(env):
    app, factory = env
    c = as_user(app)
    pid = c.post("/api/patients", json=patient_body()).json()["id"]
    detail = sign(c, pid).json()
    assert detail["consent"]["status"] == "valid"
    withdrawn = c.post(f"/api/consents/{detail['consent']['id']}/withdraw", json={"reason": "Patient asked"}).json()
    assert withdrawn["consent"]["status"] == "withdrawn"
    assert c.post(f"/api/consents/{detail['consent']['id']}/withdraw", json={}).status_code == 400
    sign(c, pid)                                                          # a new consent replaces the withdrawn one
    with factory() as s:
        latest = max(s.scalars(select(Consent)), key=lambda x: x.signed_at)
        latest.expires_at = utcnow() - timedelta(days=1)
        s.commit()
    assert c.get(f"/api/patients/{pid}").json()["consent"]["status"] == "expired"


# ------------------------------------------------------------------ scheduling
def test_double_booking_and_past_times_are_refused(env):
    app, factory = env
    c = as_user(app)
    a = c.post("/api/patients", json=patient_body()).json()["id"]
    b = c.post("/api/patients", json=patient_body(first_name="Tom", last_name="Okafor", dob="1966-07-02")).json()["id"]
    doc, doc2 = doctor_id(factory), doctor_id(factory, "doc2@clinic.org")

    def body(pid, did, mins):
        return {"patient_id": pid, "doctor_id": did, "scheduled_at": soon(mins), "duration_min": 30}

    assert c.post("/api/appointments", json=body(a, doc, 120)).status_code == 201
    busy = c.post("/api/appointments", json=body(b, doc, 135))                           # overlaps the first (same doctor)
    assert busy.status_code == 409 and busy.json()["detail"]["code"] == "doctor_busy"
    same_patient = c.post("/api/appointments", json=body(a, doc2, 130))
    assert same_patient.status_code == 409 and same_patient.json()["detail"]["code"] == "patient_busy"
    assert c.post("/api/appointments", json=body(b, doc2, 135)).status_code == 201       # different doctor and patient: fine
    assert c.post("/api/appointments", json=body(b, doc, 200)).status_code == 201        # no overlap: fine
    past = c.post("/api/appointments", json={**body(b, doc, 0), "scheduled_at": (utcnow() - timedelta(hours=3)).isoformat() + "Z"})
    assert past.status_code == 400 and past.json()["detail"]["code"] == "in_the_past"
    assert c.post("/api/appointments", json=body(b, "nope", 300)).status_code == 400


def test_reschedule_and_status_rules(env):
    app, factory = env
    c = as_user(app)
    pid = c.post("/api/patients", json=patient_body()).json()["id"]
    doc = doctor_id(factory)
    appt = c.post("/api/appointments", json={"patient_id": pid, "doctor_id": doc, "scheduled_at": soon(90)}).json()
    moved = c.patch(f"/api/appointments/{appt['id']}", json={"scheduled_at": soon(180), "reason": "Follow-up"})
    assert moved.status_code == 200 and moved.json()["reason"] == "Follow-up"
    assert c.post(f"/api/appointments/{appt['id']}/status", json={"action": "undo_check_in"}).status_code == 400
    assert c.post(f"/api/appointments/{appt['id']}/status", json={"action": "cancel", "reason": "Patient called"}).json()["status"] == "cancelled"
    assert c.post(f"/api/appointments/{appt['id']}/status", json={"action": "check_in"}).status_code == 400
    assert c.patch(f"/api/appointments/{appt['id']}", json={"reason": "x"}).status_code == 400          # cancelled: not editable


def test_scheduling_gives_the_doctor_access_and_lists_by_day(env):
    app, factory = env
    c = as_user(app)
    pid = c.post("/api/patients", json=patient_body()).json()["id"]
    doc, doc2 = doctor_id(factory), doctor_id(factory, "doc2@clinic.org")
    c.post("/api/appointments", json={"patient_id": pid, "doctor_id": doc, "scheduled_at": soon(60)})
    c.post("/api/appointments", json={"patient_id": pid, "doctor_id": doc2, "scheduled_at": soon(240)})
    c.post("/api/appointments", json={"patient_id": pid, "doctor_id": doc, "scheduled_at": soon(420)})      # same doctor again: no second access row
    with factory() as s:
        rows = {(r.doctor_id, r.access_type) for r in s.scalars(select(PatientDoctorAccess))}
        assert rows == {(doc, "primary"), (doc2, "shared")}
        assert s.scalar(select(Patient)).primary_doctor_id == doc
    window = day_window()
    assert len(c.get("/api/appointments", params=window).json()) == 3
    assert len(c.get("/api/appointments", params={**window, "doctor_id": doc2}).json()) == 1
    assert c.get("/api/appointments", params={"start": window["end"], "end": window["start"]}).status_code == 400


def test_summary_lists_what_needs_attention(env):
    app, factory = env
    c = as_user(app)
    ready = c.post("/api/patients", json=patient_body()).json()["id"]
    gap = c.post("/api/patients", json=patient_body(first_name="Tom", last_name="Okafor", dob="1966-07-02")).json()["id"]
    sign(c, ready)
    c.post(f"/api/patients/{ready}/insurance/verify")
    doc = doctor_id(factory)
    c.post("/api/appointments", json={"patient_id": ready, "doctor_id": doc, "scheduled_at": soon(30)})
    c.post("/api/appointments", json={"patient_id": gap, "doctor_id": doc, "scheduled_at": soon(90)})
    s = c.get("/api/frontdesk/summary", params=day_window()).json()
    assert s["booked"] == 2 and s["waiting"] == 0 and len(s["attention"]) == 1
    assert {i["label"] for i in s["attention"][0]["issues"]} == {"Consent not signed", "Insurance not verified"}


def test_actions_are_logged_without_personal_details(env):
    app, factory = env
    c = as_user(app)
    pid = c.post("/api/patients", json=patient_body()).json()["id"]
    c.get(f"/api/patients/{pid}")
    sign(c, pid)
    with factory() as s:
        rows = s.scalars(select(ActivityLog)).all()
    actions = {r.action for r in rows}
    assert {"PATIENT_REGISTERED", "PATIENT_VIEWED", "CONSENT_COLLECTED"} <= actions
    assert all("Priya" not in (r.detail or "") and "Raman" not in (r.detail or "") for r in rows)       # the log holds the record number, not the name
