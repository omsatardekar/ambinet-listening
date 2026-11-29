"""Front desk: patient registration and search, insurance check, recording consent, doctors' schedule.

The receptionist sees registration data only. Nothing clinical (notes, recordings) is reachable from here, and administrators and doctors
cannot use these routes (a doctor's own view of patients comes with the doctor module).
"""
from __future__ import annotations

import re
from datetime import date, datetime, timedelta, timezone
from typing import Annotated, Any, Literal, NoReturn

from fastapi import APIRouter, Depends, HTTPException, Request
from fastapi.exceptions import RequestValidationError
from pydantic import BaseModel, EmailStr, Field, ValidationError, field_validator, model_validator
from sqlalchemy import and_, func, or_, select
from sqlalchemy.exc import IntegrityError
from sqlalchemy.orm import Session

from . import permissions
from .auth import log_activity, require_role
from .consent_text import CONSENT_VERSIONS, CURRENT_VERSION, VALID_DAYS
from .db import get_session
from .models import Appointment, Consent, Encounter, Patient, PatientDoctorAccess, User, utcnow

router = APIRouter(prefix="/api", tags=["front desk"])
Reception = Annotated[User, Depends(require_role("receptionist"))]
Db = Annotated[Session, Depends(get_session)]

US_STATES = ("AL AK AZ AR CA CO CT DE DC FL GA HI ID IL IN IA KS KY LA ME MD MA MI MN MS MO MT NE NV NH NJ NM NY NC ND OH OK OR PA RI SC SD TN TX UT VT VA WA WV WI WY").split()
INSURERS = ("Aetna", "Anthem Blue Cross Blue Shield", "Cigna", "UnitedHealthcare", "Humana", "Kaiser Permanente", "Medicare", "Medicaid", "Tricare", "Self-pay")
OPEN_STATUSES = ("scheduled", "checked_in", "in_room")


def problem(status: int, code: str, message: str, **extra: Any) -> NoReturn:
    raise HTTPException(status, {"code": code, "message": message, **extra})


def iso(value: datetime | None) -> str | None:
    return value.isoformat() + "Z" if value else None


def to_utc(value: datetime) -> datetime:
    """Any ISO timestamp (with or without a zone) as naive UTC. A value without a zone is taken as UTC."""
    return value.astimezone(timezone.utc).replace(tzinfo=None) if value.tzinfo else value


def age_of(dob: date, today: date | None = None) -> int:
    today = today or utcnow().date()
    return today.year - dob.year - ((today.month, today.day) < (dob.month, dob.day))


def normalize_phone(value: str) -> str:
    digits = re.sub(r"\D", "", value)
    if len(digits) == 11 and digits[0] == "1":
        digits = digits[1:]
    if len(digits) != 10:
        raise ValueError("Enter a 10-digit US phone number.")
    return f"({digits[:3]}) {digits[3:6]}-{digits[6:]}"


def _blank_to_none(value: Any) -> Any:
    return None if isinstance(value, str) and not value.strip() else (value.strip() if isinstance(value, str) else value)


# ---------------------------------------------------------------- input models
class PatientIn(BaseModel):
    first_name: str = Field(min_length=1, max_length=60)
    last_name: str = Field(min_length=1, max_length=60)
    dob: date
    sex: Literal["female", "male", "other", "unknown"]
    phone: str
    email: EmailStr | None = None
    address_line: str | None = Field(default=None, max_length=120)
    city: str | None = Field(default=None, max_length=60)
    state: str | None = None
    zip_code: str | None = None
    emergency_name: str | None = Field(default=None, max_length=120)
    emergency_phone: str | None = None
    insurance_provider: str | None = Field(default=None, max_length=80)
    insurance_member_id: str | None = Field(default=None, max_length=40)
    insurance_group: str | None = Field(default=None, max_length=40)
    primary_doctor_id: str | None = None

    @field_validator("*", mode="before")
    @classmethod
    def _strip(cls, v: Any) -> Any:
        return _blank_to_none(v)

    @field_validator("first_name", "last_name")
    @classmethod
    def _name(cls, v: str) -> str:
        if not re.search(r"[A-Za-z]", v):
            raise ValueError("Enter a name.")
        return " ".join(v.split())

    @field_validator("dob")
    @classmethod
    def _dob(cls, v: date) -> date:
        if v > utcnow().date():
            raise ValueError("The date of birth cannot be in the future.")
        if v.year < 1900:
            raise ValueError("Check the date of birth.")
        return v

    @field_validator("phone")
    @classmethod
    def _phone(cls, v: str) -> str:
        return normalize_phone(v)

    @field_validator("emergency_phone")
    @classmethod
    def _ephone(cls, v: str | None) -> str | None:
        return normalize_phone(v) if v else None

    @field_validator("state")
    @classmethod
    def _state(cls, v: str | None) -> str | None:
        if v is None:
            return None
        if v.upper() not in US_STATES:
            raise ValueError("Choose a US state.")
        return v.upper()

    @field_validator("zip_code")
    @classmethod
    def _zip(cls, v: str | None) -> str | None:
        if v and not re.fullmatch(r"\d{5}(-\d{4})?", v):
            raise ValueError("Enter a 5-digit ZIP code.")
        return v

    @model_validator(mode="after")
    def _insurance(self) -> "PatientIn":
        if self.insurance_provider and self.insurance_provider != "Self-pay" and not self.insurance_member_id:
            raise ValueError("Enter the member ID from the insurance card, or choose Self-pay.")
        if self.insurance_provider == "Self-pay":
            self.insurance_member_id = self.insurance_group = None
        return self


class CreatePatient(PatientIn):
    confirm_duplicate: bool = False


class UpdatePatient(BaseModel):
    """Every field optional; only what is sent is changed."""

    model_config = {"extra": "forbid"}
    first_name: str | None = None
    last_name: str | None = None
    dob: date | None = None
    sex: Literal["female", "male", "other", "unknown"] | None = None
    phone: str | None = None
    email: str | None = None
    address_line: str | None = None
    city: str | None = None
    state: str | None = None
    zip_code: str | None = None
    emergency_name: str | None = None
    emergency_phone: str | None = None
    insurance_provider: str | None = None
    insurance_member_id: str | None = None
    insurance_group: str | None = None
    primary_doctor_id: str | None = None


class ConsentIn(BaseModel):
    signed_by: Literal["patient", "representative"] = "patient"
    signer_name: str = Field(min_length=2, max_length=120)
    relationship: str | None = Field(default=None, max_length=60)
    signature_png: str = Field(min_length=20, max_length=160_000)
    agree: bool

    @field_validator("signature_png")
    @classmethod
    def _png(cls, v: str) -> str:
        if not re.fullmatch(r"data:image/png;base64,[A-Za-z0-9+/=]+", v):
            raise ValueError("The signature could not be read. Please sign again.")
        return v

    @model_validator(mode="after")
    def _check(self) -> "ConsentIn":
        if not self.agree:
            raise ValueError("The patient must agree before the consent can be saved.")
        if self.signed_by == "representative" and not (self.relationship or "").strip():
            raise ValueError("Say how the signer is related to the patient.")
        return self


class WithdrawIn(BaseModel):
    reason: str = Field(default="", max_length=300)


class AppointmentIn(BaseModel):
    patient_id: str
    doctor_id: str
    scheduled_at: datetime
    duration_min: int = Field(default=30, ge=10, le=120)
    reason: str = Field(default="", max_length=200)


class RescheduleIn(BaseModel):
    scheduled_at: datetime | None = None
    doctor_id: str | None = None
    duration_min: int | None = Field(default=None, ge=10, le=120)
    reason: str | None = Field(default=None, max_length=200)


class StatusIn(BaseModel):
    action: Literal["check_in", "undo_check_in", "cancel", "no_show"]
    reason: str | None = Field(default=None, max_length=200)


# ---------------------------------------------------------------- consent state
def consent_state(consents: list[Consent], now: datetime | None = None) -> dict[str, Any]:
    """valid | expired | outdated (old wording) | withdrawn | missing, judged on the patient's latest consent."""
    now = now or utcnow()
    if not consents:
        return {"status": "missing", "id": None, "version": None, "signed_at": None, "valid_until": None, "signed_by": None, "signer_name": None}
    latest = max(consents, key=lambda c: c.signed_at)
    if latest.status == "withdrawn":
        status = "withdrawn"
    elif latest.version != CURRENT_VERSION:
        status = "outdated"
    elif latest.expires_at <= now:
        status = "expired"
    else:
        status = "valid"
    return {"status": status, "id": latest.id, "version": latest.version, "signed_at": iso(latest.signed_at), "valid_until": iso(latest.expires_at),
            "signed_by": latest.signed_by, "signer_name": latest.signer_name}


def insurance_state(p: Patient) -> str:
    if not p.insurance_provider:
        return "none"
    if p.insurance_provider == "Self-pay":
        return "self_pay"
    return "verified" if p.insurance_verified_at else "unverified"


def _consents_by_patient(db: Session, ids: list[str]) -> dict[str, list[Consent]]:
    out: dict[str, list[Consent]] = {i: [] for i in ids}
    if ids:
        for c in db.scalars(select(Consent).where(Consent.patient_id.in_(ids))):
            out[c.patient_id].append(c)
    return out


def patient_brief(p: Patient, consents: list[Consent], next_appt: Appointment | None = None, doctors: dict[str, User] | None = None) -> dict[str, Any]:
    nxt = None
    if next_appt:
        doc = (doctors or {}).get(next_appt.doctor_id)
        nxt = {"id": next_appt.id, "scheduled_at": iso(next_appt.scheduled_at), "doctor": doc.full_name if doc else None, "status": next_appt.status}
    return {"id": p.id, "mrn": p.mrn, "first_name": p.first_name, "last_name": p.last_name, "name": f"{p.first_name} {p.last_name}", "dob": p.dob.isoformat(), "age": age_of(p.dob),
            "sex": p.sex, "phone": p.phone, "insurance_provider": p.insurance_provider, "insurance": insurance_state(p), "consent": consent_state(consents), "next_appointment": nxt,
            "is_demo": p.is_demo}


def _doctors_map(db: Session) -> dict[str, User]:
    return {u.id: u for u in db.scalars(select(User).where(User.role == "doctor"))}


def _next_appointments(db: Session, ids: list[str]) -> dict[str, Appointment]:
    out: dict[str, Appointment] = {}
    if not ids:
        return out
    floor = utcnow() - timedelta(hours=1)
    rows = db.scalars(select(Appointment).where(Appointment.patient_id.in_(ids), Appointment.status.in_(("scheduled", "checked_in", "in_room")), Appointment.scheduled_at >= floor)
                      .order_by(Appointment.scheduled_at))
    for a in rows:
        out.setdefault(a.patient_id, a)
    return out


def briefs(db: Session, patients: list[Patient]) -> list[dict[str, Any]]:
    ids = [p.id for p in patients]
    consents, nxt, docs = _consents_by_patient(db, ids), _next_appointments(db, ids), _doctors_map(db)
    return [patient_brief(p, consents[p.id], nxt.get(p.id), docs) for p in patients]


def _appointment_view(a: Appointment, p: Patient, doc: User | None, consents: list[Consent]) -> dict[str, Any]:
    return {"id": a.id, "scheduled_at": iso(a.scheduled_at), "duration_min": a.duration_min, "reason": a.reason, "status": a.status, "checked_in_at": iso(a.checked_in_at),
            "patient": {"id": p.id, "mrn": p.mrn, "name": f"{p.first_name} {p.last_name}", "dob": p.dob.isoformat(), "age": age_of(p.dob), "phone": p.phone, "sex": p.sex},
            "doctor": {"id": a.doctor_id, "name": doc.full_name if doc else "Unknown", "specialty": doc.specialty if doc else None},
            "consent": consent_state(consents)["status"], "insurance": insurance_state(p)}


def appointments_view(db: Session, appts: list[Appointment]) -> list[dict[str, Any]]:
    if not appts:
        return []
    pats = {p.id: p for p in db.scalars(select(Patient).where(Patient.id.in_({a.patient_id for a in appts})))}
    docs, cons = _doctors_map(db), _consents_by_patient(db, list(pats))
    return [_appointment_view(a, pats[a.patient_id], docs.get(a.doctor_id), cons[a.patient_id]) for a in appts if a.patient_id in pats]


def _get_patient(db: Session, patient_id: str) -> Patient:
    p = db.get(Patient, patient_id)
    if p is None or not p.is_active:
        raise HTTPException(404, "Patient not found.")
    return p


def _get_doctor(db: Session, doctor_id: str) -> User:
    d = db.get(User, doctor_id)
    if d is None or d.role != "doctor" or not d.is_active:
        problem(400, "bad_doctor", "Choose an active doctor.")
    return d


def ensure_access(db: Session, patient: Patient, doctor_id: str, actor: User) -> None:
    """The doctor may open this patient. The first doctor becomes the primary one; later doctors get shared access. Never duplicated."""
    row = db.scalar(select(PatientDoctorAccess).where(PatientDoctorAccess.patient_id == patient.id, PatientDoctorAccess.doctor_id == doctor_id))
    if row is not None:
        return
    has_primary = patient.primary_doctor_id is not None
    db.add(PatientDoctorAccess(patient_id=patient.id, doctor_id=doctor_id, access_type="shared" if has_primary else "primary", created_by=actor.id))
    if not has_primary:
        patient.primary_doctor_id = doctor_id


# ---------------------------------------------------------------- reference data
@router.get("/doctors")
def doctors(_: Reception, db: Db) -> list[dict[str, Any]]:
    rows = db.scalars(select(User).where(User.role == "doctor", User.is_active.__eq__(True)).order_by(User.full_name))
    return [{"id": d.id, "name": d.full_name, "specialty": d.specialty} for d in rows]


@router.get("/frontdesk/options")
def options(_: Reception) -> dict[str, Any]:
    return {"states": US_STATES, "insurers": INSURERS, "consent": {"version": CURRENT_VERSION, "valid_days": VALID_DAYS, **CONSENT_VERSIONS[CURRENT_VERSION]}}


# ---------------------------------------------------------------- patients
def _parse_dob(token: str) -> date | None:
    for fmt in ("%Y-%m-%d", "%m/%d/%Y", "%m/%d/%y", "%m-%d-%Y"):
        try:
            return datetime.strptime(token, fmt).date()
        except ValueError:
            continue
    return None


@router.get("/patients")
def search_patients(_: Reception, db: Db, q: str = "", limit: int = 25) -> list[dict[str, Any]]:
    limit = max(1, min(limit, 100))
    stmt = select(Patient).where(Patient.is_active.__eq__(True))
    tokens = [t for t in re.split(r"[\s,]+", q.strip()) if t]
    for tok in tokens:
        low, digits = tok.lower(), re.sub(r"\D", "", tok)
        parts = [func.lower(Patient.first_name).like(low + "%"), func.lower(Patient.last_name).like(low + "%"), func.lower(Patient.mrn).like("%" + low + "%")]
        dob = _parse_dob(tok)
        if dob:
            parts.append(Patient.dob == dob)
        if len(digits) >= 4:
            parts.append(Patient.phone_digits.like("%" + digits + "%"))
        stmt = stmt.where(or_(*parts))
    rows = list(db.scalars(stmt.order_by(Patient.last_name, Patient.first_name) if tokens else stmt.order_by(Patient.created_at.desc()).limit(limit)))[:limit]
    out = briefs(db, rows)
    ids = [r["id"] for r in out]
    last: dict[str, datetime] = {}
    if ids:                                                         # the date of the last completed visit, for "returning patient" checks at the desk
        for pid, when in db.execute(select(Appointment.patient_id, func.max(Appointment.scheduled_at)).where(Appointment.patient_id.in_(ids), Appointment.status == "completed").group_by(Appointment.patient_id)):
            last[pid] = when
        for pid, when in db.execute(select(Encounter.patient_id, func.max(Encounter.started_at)).where(Encounter.patient_id.in_(ids), Encounter.status != "cancelled").group_by(Encounter.patient_id)):
            last[pid] = max(when, last[pid]) if pid in last else when
    for r in out:
        r["last_visit"] = iso(last.get(r["id"]))
    return out


def _next_mrn(db: Session) -> str:
    last = db.scalar(select(func.max(Patient.mrn)))
    return f"PAT-{int(last.split('-')[1]) + 1}" if last else "PAT-100001"


def _apply(p: Patient, data: dict[str, Any]) -> None:
    for k, v in data.items():
        setattr(p, k, v)
    p.phone_digits = re.sub(r"\D", "", p.phone or "")


@router.post("/patients", status_code=201)
def create_patient(body: CreatePatient, user: Reception, db: Db, request: Request) -> dict[str, Any]:
    permissions.require(db, user, "patients.register")
    data = body.model_dump(exclude={"confirm_duplicate"})
    twin = db.scalar(select(Patient).where(func.lower(Patient.first_name) == data["first_name"].lower(), func.lower(Patient.last_name) == data["last_name"].lower(), Patient.dob == data["dob"]))
    if twin is not None and not body.confirm_duplicate:
        problem(409, "possible_duplicate", "A patient with the same name and date of birth is already registered.", patient=briefs(db, [twin])[0])
    if data["primary_doctor_id"]:
        _get_doctor(db, data["primary_doctor_id"])
    patient = None
    for _attempt in range(4):
        patient = Patient(mrn=_next_mrn(db), created_by=user.id)
        _apply(patient, data)
        db.add(patient)
        try:
            db.commit()
            break
        except IntegrityError:                                         # two registrations at the same moment took the same number: try the next one
            db.rollback()
            patient = None
    if patient is None:
        problem(503, "busy", "Could not assign a record number. Please try again.")
    if patient.primary_doctor_id:
        db.add(PatientDoctorAccess(patient_id=patient.id, doctor_id=patient.primary_doctor_id, access_type="primary", created_by=user.id))
        db.commit()
    log_activity(db, "PATIENT_REGISTERED", user.id, target=patient.id, detail=patient.mrn, request=request)
    return patient_detail(db, patient)


def patient_detail(db: Session, p: Patient) -> dict[str, Any]:
    cons = sorted(db.scalars(select(Consent).where(Consent.patient_id == p.id)), key=lambda c: c.signed_at, reverse=True)
    docs = _doctors_map(db)
    appts = list(db.scalars(select(Appointment).where(Appointment.patient_id == p.id).order_by(Appointment.scheduled_at.desc()).limit(40)))
    now = utcnow() - timedelta(hours=1)
    brief = patient_brief(p, cons, next((a for a in sorted(appts, key=lambda a: a.scheduled_at) if a.scheduled_at >= now and a.status in OPEN_STATUSES), None), docs)
    state = consent_state(cons)
    return {**brief, "email": p.email, "address_line": p.address_line, "city": p.city, "state": p.state, "zip_code": p.zip_code, "emergency_name": p.emergency_name, "emergency_phone": p.emergency_phone,
            "insurance_member_id": p.insurance_member_id, "insurance_group": p.insurance_group, "insurance_verified_at": iso(p.insurance_verified_at),
            "primary_doctor": {"id": p.primary_doctor_id, "name": docs[p.primary_doctor_id].full_name} if p.primary_doctor_id in docs else None,
            "created_at": iso(p.created_at), "consent": {**state, "signature_png": next((c.signature_png for c in cons if c.id == state["id"]), None)},
            "consents": [{"id": c.id, "version": c.version, "status": c.status, "signed_at": iso(c.signed_at), "expires_at": iso(c.expires_at), "signed_by": c.signed_by, "signer_name": c.signer_name,
                          "relationship": c.relationship, "withdrawn_at": iso(c.withdrawn_at), "withdrawn_reason": c.withdrawn_reason} for c in cons],
            "appointments": appointments_view(db, appts)}


@router.get("/patients/{patient_id}")
def get_patient(patient_id: str, user: Reception, db: Db, request: Request) -> dict[str, Any]:
    permissions.require(db, user, "patients.view")
    patient = _get_patient(db, patient_id)
    log_activity(db, "PATIENT_VIEWED", user.id, target=patient.id, detail=patient.mrn, request=request)
    return patient_detail(db, patient)


@router.patch("/patients/{patient_id}")
def update_patient(patient_id: str, body: UpdatePatient, user: Reception, db: Db, request: Request) -> dict[str, Any]:
    patient = _get_patient(db, patient_id)
    sent = body.model_dump(exclude_unset=True)
    merged = {c: getattr(patient, c) for c in PatientIn.model_fields if c != "primary_doctor_id" and hasattr(patient, c)} | {"primary_doctor_id": patient.primary_doctor_id}
    merged.update({k: _blank_to_none(v) for k, v in sent.items()})
    try:
        checked = PatientIn.model_validate(merged).model_dump()                # same rules as registration
    except ValidationError as ex:
        raise RequestValidationError([{**e, "loc": ("body", *e["loc"])} for e in ex.errors(include_url=False, include_context=False)])
    changed = {k: v for k, v in checked.items() if getattr(patient, k) != v}       # includes values the rules normalised (e.g. Self-pay clears the card number)
    if "primary_doctor_id" in changed and changed["primary_doctor_id"]:
        _get_doctor(db, changed["primary_doctor_id"])
    insurance_fields = {"insurance_provider", "insurance_member_id", "insurance_group"}
    if insurance_fields & changed.keys():
        patient.insurance_verified_at = patient.insurance_verified_by = None     # a changed card has to be checked again
    _apply(patient, changed)
    if changed.get("primary_doctor_id"):
        ensure_access(db, patient, changed["primary_doctor_id"], user)
    db.commit()
    if changed:
        log_activity(db, "PATIENT_UPDATED", user.id, target=patient.id, detail=f"{patient.mrn}: {', '.join(sorted(changed))}", request=request)
    return patient_detail(db, patient)


@router.post("/patients/{patient_id}/insurance/verify")
def verify_insurance(patient_id: str, user: Reception, db: Db, request: Request) -> dict[str, Any]:
    patient = _get_patient(db, patient_id)
    if insurance_state(patient) in ("none", "self_pay"):
        problem(400, "no_insurance", "There is no insurance on file to verify.")
    patient.insurance_verified_at, patient.insurance_verified_by = utcnow(), user.id
    db.commit()
    log_activity(db, "INSURANCE_VERIFIED", user.id, target=patient.id, detail=patient.mrn, request=request)
    return patient_detail(db, patient)


# ---------------------------------------------------------------- consent
@router.post("/patients/{patient_id}/consents", status_code=201)
def collect_consent(patient_id: str, body: ConsentIn, user: Reception, db: Db, request: Request) -> dict[str, Any]:
    permissions.require(db, user, "consent.collect")
    patient = _get_patient(db, patient_id)
    now = utcnow()
    db.add(Consent(patient_id=patient.id, version=CURRENT_VERSION, signed_by=body.signed_by, signer_name=body.signer_name.strip(), relationship=(body.relationship or "").strip() or None,
                   signature_png=body.signature_png, signed_at=now, expires_at=now + timedelta(days=VALID_DAYS), collected_by=user.id))
    db.commit()
    log_activity(db, "CONSENT_COLLECTED", user.id, target=patient.id, detail=f"{patient.mrn} v{CURRENT_VERSION}", request=request)
    return patient_detail(db, patient)


@router.post("/consents/{consent_id}/withdraw")
def withdraw_consent(consent_id: str, body: WithdrawIn, user: Reception, db: Db, request: Request) -> dict[str, Any]:
    consent = db.get(Consent, consent_id)
    if consent is None:
        raise HTTPException(404, "Consent not found.")
    if consent.status == "withdrawn":
        problem(400, "already_withdrawn", "This consent was already withdrawn.")
    consent.status, consent.withdrawn_at, consent.withdrawn_by, consent.withdrawn_reason = "withdrawn", utcnow(), user.id, body.reason.strip() or None
    db.commit()
    patient = _get_patient(db, consent.patient_id)
    log_activity(db, "CONSENT_WITHDRAWN", user.id, target=patient.id, detail=patient.mrn, request=request)
    return patient_detail(db, patient)


# ---------------------------------------------------------------- appointments
def _check_slot(db: Session, doctor_id: str, patient_id: str, start: datetime, minutes: int, ignore: str | None = None) -> None:
    end = start + timedelta(minutes=minutes)
    day = db.scalars(select(Appointment).where(Appointment.status.in_(OPEN_STATUSES), Appointment.scheduled_at < end, Appointment.scheduled_at > start - timedelta(hours=3),
                                                or_(Appointment.doctor_id == doctor_id, Appointment.patient_id == patient_id)))
    for other in day:
        if other.id == ignore or other.scheduled_at + timedelta(minutes=other.duration_min) <= start:
            continue
        if other.doctor_id == doctor_id:
            problem(409, "doctor_busy", "That doctor already has an appointment at this time. Choose another time or doctor.")
        problem(409, "patient_busy", "This patient already has an appointment at this time.")


def _check_time(start: datetime) -> None:
    now = utcnow()
    if start < now - timedelta(minutes=30):
        problem(400, "in_the_past", "That time has already passed.")
    if start > now + timedelta(days=366):
        problem(400, "too_far", "Appointments can be booked up to one year ahead.")


@router.get("/appointments")
def list_appointments(_: Reception, db: Db, start: datetime, end: datetime, doctor_id: str | None = None, include_closed: bool = False) -> list[dict[str, Any]]:
    s, e = to_utc(start), to_utc(end)
    if e <= s or e - s > timedelta(days=62):
        raise HTTPException(400, "Choose a valid date range.")
    stmt = select(Appointment).where(Appointment.scheduled_at >= s, Appointment.scheduled_at < e)
    if doctor_id:
        stmt = stmt.where(Appointment.doctor_id == doctor_id)
    if not include_closed:
        stmt = stmt.where(Appointment.status.notin_(("cancelled", "no_show")))
    return appointments_view(db, list(db.scalars(stmt.order_by(Appointment.scheduled_at))))


@router.post("/appointments", status_code=201)
def schedule(body: AppointmentIn, user: Reception, db: Db, request: Request) -> dict[str, Any]:
    patient, doctor, start = _get_patient(db, body.patient_id), _get_doctor(db, body.doctor_id), to_utc(body.scheduled_at)
    _check_time(start)
    _check_slot(db, doctor.id, patient.id, start, body.duration_min)
    appt = Appointment(patient_id=patient.id, doctor_id=doctor.id, scheduled_at=start, duration_min=body.duration_min, reason=body.reason.strip(), created_by=user.id)
    db.add(appt)
    ensure_access(db, patient, doctor.id, user)
    db.commit()
    log_activity(db, "APPOINTMENT_SCHEDULED", user.id, target=patient.id, detail=f"{patient.mrn} with {doctor.full_name}", request=request)
    return appointments_view(db, [appt])[0]


@router.patch("/appointments/{appointment_id}")
def reschedule(appointment_id: str, body: RescheduleIn, user: Reception, db: Db, request: Request) -> dict[str, Any]:
    appt = db.get(Appointment, appointment_id)
    if appt is None:
        raise HTTPException(404, "Appointment not found.")
    if appt.status != "scheduled":
        problem(400, "not_editable", "Only appointments that have not started can be changed.")
    start = to_utc(body.scheduled_at) if body.scheduled_at else appt.scheduled_at
    doctor_id = body.doctor_id or appt.doctor_id
    minutes = body.duration_min or appt.duration_min
    doctor = _get_doctor(db, doctor_id)
    if body.scheduled_at:
        _check_time(start)
    _check_slot(db, doctor_id, appt.patient_id, start, minutes, ignore=appt.id)
    appt.scheduled_at, appt.doctor_id, appt.duration_min = start, doctor_id, minutes
    if body.reason is not None:
        appt.reason = body.reason.strip()
    ensure_access(db, _get_patient(db, appt.patient_id), doctor_id, user)
    db.commit()
    log_activity(db, "APPOINTMENT_RESCHEDULED", user.id, target=appt.patient_id, detail=f"with {doctor.full_name}", request=request)
    return appointments_view(db, [appt])[0]


_TRANSITIONS = {"check_in": ("scheduled", "checked_in"), "undo_check_in": ("checked_in", "scheduled"), "cancel": (("scheduled", "checked_in"), "cancelled"), "no_show": ("scheduled", "no_show")}


@router.post("/appointments/{appointment_id}/status")
def change_status(appointment_id: str, body: StatusIn, user: Reception, db: Db, request: Request) -> dict[str, Any]:
    appt = db.get(Appointment, appointment_id)
    if appt is None:
        raise HTTPException(404, "Appointment not found.")
    allowed_from, new = _TRANSITIONS[body.action]
    allowed = (allowed_from,) if isinstance(allowed_from, str) else allowed_from
    if appt.status not in allowed:
        problem(400, "bad_status", f"This appointment is {appt.status.replace('_', ' ')}, so that is not possible.")
    patient = _get_patient(db, appt.patient_id)
    if body.action == "check_in":
        state = consent_state(list(db.scalars(select(Consent).where(Consent.patient_id == patient.id))))
        if state["status"] != "valid":
            problem(409, "consent_required", "Recording consent is needed before this patient can be checked in.", consent_status=state["status"], patient_id=patient.id)
        appt.checked_in_at = utcnow()
    if body.action == "undo_check_in":
        appt.checked_in_at = None
    if body.action == "cancel":
        appt.cancel_reason = (body.reason or "").strip() or None
    appt.status = new
    db.commit()
    log_activity(db, f"APPOINTMENT_{body.action.upper()}", user.id, target=patient.id, detail=patient.mrn, request=request)
    return appointments_view(db, [appt])[0]


@router.get("/frontdesk/summary")
def summary(_: Reception, db: Db, start: datetime, end: datetime) -> dict[str, Any]:
    s, e = to_utc(start), to_utc(end)
    appts = list(db.scalars(select(Appointment).where(Appointment.scheduled_at >= s, Appointment.scheduled_at < e, Appointment.status.notin_(("cancelled", "no_show"))).order_by(Appointment.scheduled_at)))
    views = appointments_view(db, appts)
    attention = []
    for v in views:
        if v["status"] not in ("scheduled", "checked_in"):
            continue
        issues = []
        if v["consent"] != "valid":
            issues.append({"kind": "consent", "label": {"missing": "Consent not signed", "expired": "Consent expired", "withdrawn": "Consent withdrawn", "outdated": "New consent wording to sign"}.get(v["consent"], "Consent needed")})
        if v["insurance"] == "unverified":
            issues.append({"kind": "insurance", "label": "Insurance not verified"})
        if v["insurance"] == "none":
            issues.append({"kind": "insurance", "label": "No insurance on file"})
        if issues:
            attention.append({"appointment_id": v["id"], "patient": v["patient"], "time": v["scheduled_at"], "issues": issues})
    return {"booked": len(views), "arrived": sum(v["status"] in ("checked_in", "in_room", "completed") for v in views), "waiting": sum(v["status"] == "checked_in" for v in views),
            "attention": attention}
