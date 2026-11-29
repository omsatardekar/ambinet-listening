"""The demo-data command: creates 10 flagged synthetic patients, can be repeated, and can be removed without touching real patients."""
from __future__ import annotations

import pytest
from sqlalchemy import create_engine, func, select
from sqlalchemy.orm import Session
from sqlalchemy.pool import StaticPool

from backend.app.webapp import security
from backend.app.webapp.db import Base
from backend.app.webapp.frontdesk import consent_state
from backend.app.webapp.models import Appointment, Consent, Patient, User
from backend.app.webapp.seed import DEMO, remove_demo, seed, signature_png


@pytest.fixture()
def db():
    engine = create_engine("sqlite://", connect_args={"check_same_thread": False}, poolclass=StaticPool)
    Base.metadata.create_all(engine)
    with Session(engine) as s:
        for n, name in enumerate(["Dr. Maya Patel", "Dr. Linh Nguyen"]):
            s.add(User(email=f"d{n}@clinic.org", full_name=name, role="doctor", password_hash=security.hash_password("Clinic-Pass-2026"), must_change_password=False))
        s.add(Patient(mrn="PAT-100001", first_name="Real", last_name="Person", dob=__import__("datetime").date(1990, 1, 1), sex="other", phone="(617) 555-9999", phone_digits="6175559999"))
        s.commit()
        yield s


def test_seed_creates_flagged_patients_and_continues_the_record_numbers(db):
    seed(db)
    demo = list(db.scalars(select(Patient).where(Patient.is_demo.is_(True))))
    assert len(demo) == len(DEMO) + 1 == 11                        # ten patients and one deliberate duplicate registration
    assert min(p.mrn for p in demo) == "PAT-100002"                         # after the real patient's number
    states = {c.patient_id: consent_state([c]) ["status"] for c in db.scalars(select(Consent))}
    assert sorted(set(states.values())) == ["expired", "valid", "withdrawn"] and len(states) == 10      # one patient has no consent at all


def test_seed_is_repeatable_and_removal_keeps_real_patients(db):
    seed(db)
    seed(db)
    assert db.scalar(select(func.count()).select_from(Patient).where(Patient.is_demo.is_(True))) == 11
    assert db.scalar(select(func.count()).select_from(Appointment)) == 10
    assert remove_demo(db) == 11
    assert db.scalar(select(func.count()).select_from(Patient)) == 1 and db.scalar(select(func.count()).select_from(Appointment)) == 0


def test_signature_is_a_png_data_url():
    s = signature_png("Priya Raman")
    assert s.startswith("data:image/png;base64,") and len(s) > 200
