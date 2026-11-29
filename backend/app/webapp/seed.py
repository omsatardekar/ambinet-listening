"""Demo data for showing the front desk: 10 SYNTHETIC patients (made-up names, 555 phone numbers) with a realistic day of appointments.

    python -m backend.app.webapp.seed            create or refresh the demo day (replaces earlier demo data, never touches real patients)
    python -m backend.app.webapp.seed --remove   delete all demo patients, their consents and appointments

Appointments are placed relative to the current time, so "today" always looks like a working day. At least one active doctor must exist
(create doctors in the Admin screen first). Demo patients are flagged is_demo in the database.
"""
from __future__ import annotations

import argparse
import json
import struct
import sys
import zlib
from datetime import date, datetime, timedelta
from pathlib import Path

from dotenv import load_dotenv
from sqlalchemy import delete, select
from sqlalchemy.orm import Session

PROJECT_ROOT = Path(__file__).resolve().parents[3]
load_dotenv(PROJECT_ROOT / ".env")

from soap_generation import render as soap_render  # noqa: E402
from .consent_text import CURRENT_VERSION, VALID_DAYS  # noqa: E402
from .db import get_engine, init_db  # noqa: E402
from .models import Appointment, Consent, DoctorTask, Encounter, Patient, PatientDoctorAccess, Referral, User, utcnow  # noqa: E402


def signature_png(seed: str) -> str:
    """A small hand-drawn-looking signature as a PNG data URL (pure Python, no image library)."""
    import base64
    import math

    w, h = 300, 90
    pixels = [[255] * w for _ in range(h)]
    phase = sum(map(ord, seed)) % 7
    prev = None
    for x in range(12, w - 12):
        t = (x - 12) / (w - 24)
        y = int(h / 2 + math.sin(t * (9 + phase) + phase) * 16 * (1 - 0.5 * t) + math.sin(t * 31) * 5)
        if prev is not None:
            for yy in range(min(prev, y), max(prev, y) + 1):
                for dx in (0, 1):
                    for dy in (0, 1):
                        if 0 <= yy + dy < h:
                            pixels[yy + dy][x + dx] = 25
        prev = y
    raw = b"".join(b"\x00" + bytes(row) for row in pixels)

    def chunk(tag: bytes, data: bytes) -> bytes:
        return struct.pack(">I", len(data)) + tag + data + struct.pack(">I", zlib.crc32(tag + data) & 0xFFFFFFFF)

    png = b"\x89PNG\r\n\x1a\n" + chunk(b"IHDR", struct.pack(">IIBBBBB", w, h, 8, 0, 0, 0, 0)) + chunk(b"IDAT", zlib.compress(raw, 9)) + chunk(b"IEND", b"")
    return "data:image/png;base64," + base64.b64encode(png).decode()


# first, last, dob, sex, phone, insurer, member id, insurance verified, consent state, address, appointment offset (minutes from now) + status + reason
DEMO = [
    ("Eleanor", "Whitfield", date(1958, 9, 3), "female", "6175550101", "Medicare", "1EG4-TE5-MK72", True, "valid", ("14 Beacon Street", "Boston", "MA", "02108"), -240, "completed", "Diabetes follow-up"),
    ("Marcus", "Delgado", date(1980, 5, 21), "male", "6175550102", "Cigna", "U7781204", True, "valid", ("88 Harbor Way", "Cambridge", "MA", "02139"), -200, "completed", "Knee pain after a fall"),
    ("Priya", "Raman", date(1992, 3, 14), "female", "6175550103", "Aetna", "W123456789", True, "valid", ("5 Maple Court", "Somerville", "MA", "02143"), -90, "in_room", "Cough for two weeks"),
    ("Tom", "Okafor", date(1966, 7, 2), "male", "6175550104", "UnitedHealthcare", "919283746", True, "valid", ("301 Elm Avenue", "Brookline", "MA", "02446"), -30, "checked_in", "Blood pressure review"),
    ("Sofia", "Marchetti", date(1996, 11, 30), "female", "6175550105", "Anthem Blue Cross Blue Shield", "XYZ889900", False, "missing", ("72 Pine Road", "Newton", "MA", "02458"), 30, "scheduled", "New patient: tiredness"),
    ("Walter", "Kim", date(1951, 1, 18), "male", "6175550106", "Medicare", "3AB7-CD2-EF45", False, "expiring", ("19 Oak Lane", "Quincy", "MA", "02169"), 60, "scheduled", "Medication review"),
    ("Aisha", "Bello", date(1988, 4, 9), "female", "6175550107", "Self-pay", None, False, "valid", ("260 River Street", "Boston", "MA", "02126"), 90, "scheduled", "Sore throat"),
    ("Grace", "Liu", date(1975, 12, 24), "female", "6175550108", "Humana", "H55120993", True, "expired", ("41 Cedar Place", "Medford", "MA", "02155"), 120, "scheduled", "Annual physical"),
    ("Daniel", "Moore", date(1984, 8, 15), "male", "6175550109", "Kaiser Permanente", "K20194477", True, "valid", ("9 Willow Terrace", "Malden", "MA", "02148"), 180, "scheduled", "Back pain"),
    ("Hannah", "Berg", date(2001, 2, 6), "female", "6175550110", "Cigna", "U4410388", True, "withdrawn", ("63 Lake Drive", "Arlington", "MA", "02474"), 24 * 60 + 60, "scheduled", "Rash, one week"),
]


# Earlier signed visits (days ago, reason, assessment) so a chart has a history to show. Summary lines only; real notes come from real recordings.
HISTORY = {
    "Eleanor": [(35, "Diabetes follow-up", "Type 2 diabetes, improving on current treatment. Blood pressure well controlled."), (150, "Annual physical", "Healthy overall. Routine screening ordered.")],
    "Marcus": [(120, "Shoulder strain", "Mild rotator cuff strain. Physiotherapy advised.")],
    "Priya": [(75, "Seasonal allergies", "Allergic rhinitis. Antihistamine as needed."), (210, "Annual physical", "Healthy. Vaccinations up to date.")],
    "Tom": [(60, "Blood pressure check", "Hypertension, borderline control. Home readings requested.")],
    "Walter": [(45, "Medication review", "Medicines reviewed. No changes needed."), (12, "Dizziness on standing", "Likely low blood pressure after a dose change. Advice given.")],
}
# a few recent visits too, so the history filters and the analytics page have something to show
for _name, _days, _reason, _summary in [("Eleanor", 3, "Medication check", "Stable. Dose unchanged."), ("Marcus", 5, "Knee follow-up", "Healing well. Physiotherapy continues."), ("Tom", 9, "Home blood pressure review", "Readings slightly high. Plan agreed."),
                                          ("Priya", 1, "Cough follow-up", "Improving. No treatment change."), ("Aisha", 4, "Sore throat", "Viral. Rest and fluids."), ("Daniel", 6, "Back pain review", "Improving with exercises."),
                                          ("Grace", 8, "Blood test results", "Results normal."), ("Hannah", 10, "Rash review", "Settling. Moisturiser continued.")]:
    HISTORY.setdefault(_name, []).append((_days, _reason, _summary))


def age_years(dob: date) -> int:
    today = utcnow().date()
    return today.year - dob.year - ((today.month, today.day) < (dob.month, dob.day))


def demo_note(reason: str, summary: str, when: datetime, age: int, sex: str) -> dict:
    """A small, complete SOAP note for a demo patient's earlier visit (synthetic text), in the same shape the note service produces."""
    return {
        "note_type": "Progress note (SOAP)",
        "encounter": {"encounter_id": "demo", "date_of_service": when.strftime("%b %d, %Y"), "patient_age_sex": f"{age} {sex}", "visit_type": "Office visit", "participants": ["Patient", "Physician"], "informants": ["Patient"]},
        "subjective": {"chief_complaint": reason, "hpi": f"{reason}. This is a synthetic demo entry written for the product demonstration; it is not a real record.", "hpi_elements": {},
                       "review_of_systems": {"positive": [], "negative": [], "not_reviewed": "Not reviewed in this demo entry."}, "past_medical_history": [], "past_surgical_history": [], "family_history": [],
                       "social_history": [], "medications": [], "allergies": {"status": "none_reported", "items": [], "comment": ""}},
        "objective": {"vital_signs": [], "physical_exam": [], "diagnostics": [], "comment": ""},
        "assessment": {"summary": summary, "problems": [{"number": 1, "problem": reason, "status": "stable", "clinician_impression": summary, "reasoning": "", "icd10_suggestion": None}], "differential": []},
        "plan": {"by_problem": [{"problem_number": 1, "diagnostics": [], "treatment": [], "patient_education": [], "referrals": [], "follow_up": "As advised at the visit."}], "return_precautions": [], "follow_up": "", "care_coordination": []},
        "clinician_review": {"items_to_verify": [], "documentation_gaps": [], "attestation": "Synthetic demo entry."},
    }


def remove_demo(db: Session) -> int:
    ids = [p.id for p in db.scalars(select(Patient).where(Patient.is_demo.__eq__(True)))]
    if ids:
        for model in (Appointment, Consent, PatientDoctorAccess, Encounter, Referral, DoctorTask):
            db.execute(delete(model).where(model.patient_id.in_(ids)))
        db.execute(delete(Patient).where(Patient.id.in_(ids)))
        db.commit()
    return len(ids)


def seed(db: Session) -> None:
    doctors = list(db.scalars(select(User).where(User.role == "doctor", User.is_active.__eq__(True)).order_by(User.full_name)))
    if not doctors:
        sys.exit("No active doctor exists yet. Create at least one doctor in the Admin screen (Users, Add user), then run this again.")
    removed = remove_demo(db)
    last = db.scalar(select(Patient.mrn).order_by(Patient.mrn.desc()))
    number = int(last.split("-")[1]) + 1 if last else 100001
    base = utcnow().replace(second=0, microsecond=0)
    base -= timedelta(minutes=base.minute % 15)
    now = utcnow()
    for i, (first, last_name, dob, sex, phone, insurer, member, verified, consent, addr, offset, status, reason) in enumerate(DEMO):
        doctor = doctors[i % len(doctors)]
        formatted = f"({phone[:3]}) {phone[3:6]}-{phone[6:]}"
        patient = Patient(mrn=f"PAT-{number + i}", first_name=first, last_name=last_name, dob=dob, sex=sex, phone=formatted, phone_digits=phone, address_line=addr[0], city=addr[1], state=addr[2],
                          zip_code=addr[3], emergency_name="Alex " + last_name, emergency_phone=formatted, insurance_provider=insurer, insurance_member_id=member, is_demo=True,
                          insurance_verified_at=now - timedelta(days=2) if verified else None, primary_doctor_id=doctor.id)
        db.add(patient)
        db.flush()
        db.add(PatientDoctorAccess(patient_id=patient.id, doctor_id=doctor.id, access_type="primary"))
        if consent != "missing":
            signed = now - timedelta(days=400 if consent == "expired" else 345 if consent == "expiring" else 30)
            db.add(Consent(patient_id=patient.id, version=CURRENT_VERSION, signed_by="patient", signer_name=f"{first} {last_name}", signature_png=signature_png(first + last_name), signed_at=signed,
                           expires_at=signed + timedelta(days=VALID_DAYS), status="withdrawn" if consent == "withdrawn" else "active",
                           withdrawn_at=now - timedelta(days=3) if consent == "withdrawn" else None, withdrawn_reason="Patient asked to stop recordings" if consent == "withdrawn" else None))
        start = base + timedelta(minutes=offset)
        db.add(Appointment(patient_id=patient.id, doctor_id=doctor.id, scheduled_at=start, duration_min=30, reason=reason, status=status,
                           checked_in_at=start - timedelta(minutes=10) if status in ("checked_in", "in_room", "completed") else None))
        for days, reason_old, summary in HISTORY.get(first, []):
            when = now - timedelta(days=days)
            note = demo_note(reason_old, summary, when, age_years(dob), "Female" if sex == "female" else "Male")
            db.add(Encounter(patient_id=patient.id, doctor_id=doctor.id, status="signed", reason=reason_old, chief_complaint=reason_old, assessment_summary=summary, started_at=when, signed_at=when + timedelta(minutes=40),
                             signed_by=doctor.id, archive_status="local_only", archive_note="Demo history", duration_s=420 + (days * 37) % 780, note_json=json.dumps({"note": note, "review": {"data_quality_flags": [], "system_checks": []}, "markdown": soap_render.render(note, None)})))
    # the same person registered twice (a very common front-desk slip), so the administrator's duplicate check and merge have something to show
    original = next(p for p in db.scalars(select(Patient).where(Patient.is_demo.__eq__(True))) if p.first_name == "Priya")
    twin_doctor = next((d for d in doctors if d.id != original.primary_doctor_id), doctors[0])
    twin = Patient(mrn=f"PAT-{number + len(DEMO)}", first_name="Priyaa", last_name="Raman", dob=original.dob, sex=original.sex, phone=original.phone, phone_digits=original.phone_digits, address_line=original.address_line,
                   city=original.city, state=original.state, zip_code=original.zip_code, is_demo=True, primary_doctor_id=twin_doctor.id)
    db.add(twin)
    db.flush()
    db.add(PatientDoctorAccess(patient_id=twin.id, doctor_id=twin_doctor.id, access_type="primary"))
    db.add(Consent(patient_id=twin.id, version=CURRENT_VERSION, signed_by="patient", signer_name="Priyaa Raman", signature_png=signature_png("Priyaa"), signed_at=now - timedelta(days=20), expires_at=now - timedelta(days=20) + timedelta(days=VALID_DAYS)))
    db.flush()
    # a few referrals and to-dos so those screens have something to show
    people = {p.first_name: p for p in db.scalars(select(Patient).where(Patient.is_demo.__eq__(True)))}
    owner = lambda name: next(d for d in doctors if d.id == people[name].primary_doctor_id)       # noqa: E731
    other = lambda doc: next((d for d in doctors if d.id != doc.id), None)                         # noqa: E731
    for name, specialty, urgency, reason, status in [("Tom", "Cardiology", "urgent", "Borderline blood pressure with palpitations", "pending"), ("Priya", "Pulmonology", "routine", "Persistent night cough, ?asthma", "approved"),
                                                      ("Eleanor", "Endocrinology", "routine", "Diabetes review with the specialist", "completed"), ("Walter", "Cardiology", "routine", "Medication review", "rejected")]:
        doc = owner(name)
        target = other(doc)
        db.add(Referral(patient_id=people[name].id, from_doctor_id=doc.id, to_doctor_id=target.id if target else None, to_specialty=specialty, urgency=urgency, reason=reason, status=status,
                        decided_by=target.id if target and status != "pending" else None, decided_at=now - timedelta(days=1) if status != "pending" else None,
                        decision_note="Capacity is full this month" if status == "rejected" else None, completed_at=now - timedelta(hours=5) if status == "completed" else None, created_at=now - timedelta(days=2)))
    db.add(DoctorTask(doctor_id=owner("Tom").id, title="Call Tom back with his blood test result", kind="callback", patient_id=people["Tom"].id, due_at=now + timedelta(hours=3)))
    db.add(DoctorTask(doctor_id=owner("Marcus").id, title="Check the knee X-ray report", kind="followup", patient_id=people["Marcus"].id, due_at=now - timedelta(hours=2)))
    db.commit()
    print(f"Demo data ready: {len(DEMO) + 1} synthetic patients (one is a deliberate duplicate to try the merge) with appointments for {len(doctors)} doctor(s). Replaced {removed} earlier demo patient(s).")


def main() -> None:
    parser = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    parser.add_argument("--remove", action="store_true", help="delete all demo data")
    args = parser.parse_args()
    init_db()
    with Session(get_engine()) as db:
        if args.remove:
            print(f"Removed {remove_demo(db)} demo patient(s) with their consents and appointments.")
        else:
            seed(db)


if __name__ == "__main__":
    main()
