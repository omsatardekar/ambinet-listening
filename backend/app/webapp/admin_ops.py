"""Administrator workspace: dashboard, role permissions, patient records (duplicates, merging, corrections), referral approvals and consent records.

An administrator manages the practice but never reads clinical content: nothing here returns a note, a transcript or a recording. Every change is
written to the activity log by the server.
"""
from __future__ import annotations

import difflib
import re
from collections import Counter
from datetime import date, datetime, timedelta
from typing import Annotated, Any, Literal

from fastapi import APIRouter, Depends, HTTPException, Request
from pydantic import BaseModel, Field, ValidationError
from fastapi.exceptions import RequestValidationError
from sqlalchemy import func, or_, select
from sqlalchemy.orm import Session

from . import permissions
from .auth import log_activity, require_role
from .consent_text import CONSENT_VERSIONS, CURRENT_VERSION
from .db import get_session
from .frontdesk import PatientIn, UpdatePatient, _apply, _blank_to_none, _consents_by_patient, age_of, consent_state, ensure_access, iso, problem, to_utc
from .models import ActivityLog, Appointment, Consent, DoctorTask, Encounter, Patient, PatientDoctorAccess, Referral, RolePermission, User, utcnow

router = APIRouter(prefix="/api/admin", tags=["admin workspace"])
Admin = Annotated[User, Depends(require_role("admin"))]
Db = Annotated[Session, Depends(get_session)]
OPEN_VISIT = ("in_progress", "processing", "review")
EXPIRING_DAYS = 30


# ---------------------------------------------------------------- shared helpers
def window(start: str | None, end: str | None, days: int = 1) -> tuple[datetime, datetime]:
    """A period from the browser's ISO timestamps (its own idea of 'today'); the last ``days`` days when none are given."""
    try:
        if start and end:
            return to_utc(datetime.fromisoformat(start.replace("Z", "+00:00"))), to_utc(datetime.fromisoformat(end.replace("Z", "+00:00")))
    except ValueError:
        raise HTTPException(422, "Bad time window.")
    now = utcnow()
    return now - timedelta(days=days), now + timedelta(minutes=1)


def staff_ref(u: User | None) -> dict[str, Any] | None:
    return {"id": u.id, "name": u.full_name, "staff_code": u.staff_code, "role": u.role, "specialty": u.specialty} if u else None


def consent_row(c: dict[str, Any], now: datetime | None = None) -> dict[str, Any]:
    """Adds the days left and the 'expiring soon' flag to a consent_state."""
    now = now or utcnow()
    until = datetime.fromisoformat(c["valid_until"].rstrip("Z")) if c.get("valid_until") else None
    days_left = (until - now).days if until else None
    status = c["status"]
    if status == "valid" and days_left is not None and days_left <= EXPIRING_DAYS:
        status = "expiring"
    return {**c, "status": status, "days_left": days_left, "recording_enabled": c["status"] == "valid"}


def _patient(db: Session, patient_id: str) -> Patient:
    p = db.get(Patient, patient_id)
    if p is None:
        raise HTTPException(404, "Patient not found.")
    return p


def _doctor(db: Session, doctor_id: str) -> User:
    d = db.get(User, doctor_id)
    if d is None or d.role != "doctor" or not d.is_active:
        problem(400, "bad_doctor", "Choose an active doctor.")
    return d


def _open_visits(db: Session, patient_id: str) -> int:
    return db.scalar(select(func.count()).select_from(Encounter).where(Encounter.patient_id == patient_id, Encounter.status.in_(OPEN_VISIT))) or 0


def attention_counts(db: Session) -> dict[str, int]:
    """What needs an administrator: referrals waiting, patients booked soon without valid consent, locked accounts."""
    now = utcnow()
    pending = db.scalar(select(func.count()).select_from(Referral).where(Referral.status == "pending")) or 0
    soon = db.scalars(select(Appointment.patient_id).where(Appointment.status.in_(("scheduled", "checked_in", "in_room")), Appointment.scheduled_at >= now - timedelta(hours=2),
                                                           Appointment.scheduled_at <= now + timedelta(hours=36)).distinct()).all()
    consents = _consents_by_patient(db, list(soon))
    no_consent = sum(1 for pid in soon if consent_state(consents[pid])["status"] != "valid")
    locked = db.scalar(select(func.count()).select_from(User).where(User.locked_until.is_not(None), User.locked_until > now)) or 0
    return {"pending_referrals": pending, "consent_issues": no_consent, "locked_accounts": locked, "total": pending + no_consent + locked}


# ---------------------------------------------------------------- dashboard
@router.get("/attention")
def attention(_: Admin, db: Db) -> dict[str, int]:
    return attention_counts(db)


@router.get("/dashboard")
def dashboard(_: Admin, db: Db, start: str, end: str, tz: int = 0) -> dict[str, Any]:
    s, e = window(start, end)
    now = utcnow()
    users = list(db.scalars(select(User)))
    active_users = [u for u in users if u.is_active]
    patients = list(db.scalars(select(Patient).where(Patient.is_active.__eq__(True))))
    consents = _consents_by_patient(db, [p.id for p in patients])
    states = Counter(consent_row(consent_state(consents[p.id]), now)["status"] for p in patients)
    encounters = db.scalar(select(func.count()).select_from(Encounter).where(Encounter.status != "cancelled")) or 0
    soap = db.scalar(select(func.count()).select_from(Encounter).where(Encounter.note_json.is_not(None))) or 0
    active_refs = db.scalar(select(func.count()).select_from(Referral).where(Referral.status.in_(("pending", "approved")))) or 0
    pending_refs = db.scalar(select(func.count()).select_from(Referral).where(Referral.status == "pending")) or 0

    def count(model: Any, col: Any, *extra: Any) -> int:
        return db.scalar(select(func.count()).select_from(model).where(col >= s, col < e, *extra)) or 0

    new_logins_failed = db.scalar(select(func.count()).select_from(ActivityLog).where(ActivityLog.at >= s, ActivityLog.at < e, ActivityLog.action.in_(("LOGIN_FAILED", "LOGIN_BLOCKED_LOCKED")))) or 0
    blocked = db.scalar(select(func.count()).select_from(ActivityLog).where(ActivityLog.at >= s, ActivityLog.at < e, ActivityLog.action == "RECORDING_BLOCKED_NO_CONSENT")) or 0
    today = {
        "new_patients": count(Patient, Patient.created_at), "new_encounters": count(Encounter, Encounter.started_at, Encounter.status != "cancelled"),
        "notes_signed": count(Encounter, Encounter.signed_at, Encounter.status == "signed"), "appointments": count(Appointment, Appointment.scheduled_at, Appointment.status != "cancelled"),
        "new_referrals": count(Referral, Referral.created_at), "pending_approvals": pending_refs, "recordings_blocked": blocked, "failed_sign_ins": new_logins_failed,
        "consents_collected": count(Consent, Consent.signed_at),
    }
    # what needs attention, in plain words
    todo: list[dict[str, Any]] = []
    c = attention_counts(db)
    if c["pending_referrals"]:
        todo.append({"kind": "referrals", "level": "warn", "text": f"{c['pending_referrals']} referral{'s' if c['pending_referrals'] != 1 else ''} waiting for approval", "link": "/admin/referrals"})
    if c["consent_issues"]:
        todo.append({"kind": "consent", "level": "bad", "text": f"{c['consent_issues']} patient{'s' if c['consent_issues'] != 1 else ''} booked soon without a valid recording consent", "link": "/admin/consents"})
    if states.get("expiring"):
        todo.append({"kind": "consent", "level": "warn", "text": f"{states['expiring']} consent{'s' if states['expiring'] != 1 else ''} expire within {EXPIRING_DAYS} days", "link": "/admin/consents"})
    if c["locked_accounts"]:
        todo.append({"kind": "users", "level": "warn", "text": f"{c['locked_accounts']} account{'s' if c['locked_accounts'] != 1 else ''} locked after failed sign-ins", "link": "/admin/users"})
    stuck = db.scalar(select(func.count()).select_from(Encounter).where(Encounter.status == "processing", Encounter.updated_at < now - timedelta(minutes=25))) or 0
    if stuck:
        todo.append({"kind": "ai", "level": "bad", "text": f"{stuck} visit{'s' if stuck != 1 else ''} stuck in processing for over 25 minutes", "link": "/admin/ai"})
    cloud = db.scalar(select(func.count()).select_from(Encounter).where(Encounter.archive_status == "failed")) or 0
    if cloud:
        todo.append({"kind": "ai", "level": "warn", "text": f"{cloud} visit{'s' if cloud != 1 else ''} whose cloud copy failed", "link": "/admin/ai"})
    invited = sum(1 for u in active_users if u.must_change_password and u.last_login_at is None and u.created_at < now - timedelta(days=3))
    if invited:
        todo.append({"kind": "users", "level": "neutral", "text": f"{invited} invited user{'s have' if invited != 1 else ' has'} not signed in yet", "link": "/admin/users"})
    # the last two weeks, in the administrator's own days
    offset = timedelta(minutes=max(-840, min(840, tz)))
    first = (e + offset - timedelta(seconds=1)).date() - timedelta(days=13)
    visits = Counter((r + offset).date() for r in db.scalars(select(Encounter.started_at).where(Encounter.started_at >= datetime.combine(first, datetime.min.time()) - offset, Encounter.status != "cancelled")))
    joined = Counter((r + offset).date() for r in db.scalars(select(Patient.created_at).where(Patient.created_at >= datetime.combine(first, datetime.min.time()) - offset)))
    series = [{"date": (first + timedelta(days=i)).isoformat(), "visits": visits.get(first + timedelta(days=i), 0), "patients": joined.get(first + timedelta(days=i), 0)} for i in range(14)]
    return {
        "kpis": {"doctors": sum(1 for u in active_users if u.role == "doctor"), "receptionists": sum(1 for u in active_users if u.role == "receptionist"), "admins": sum(1 for u in active_users if u.role == "admin"),
                 "patients": len(patients), "encounters": encounters, "soap_generated": soap, "consent_signed": states.get("valid", 0) + states.get("expiring", 0), "active_referrals": active_refs},
        "consent": {"valid": states.get("valid", 0), "expiring": states.get("expiring", 0), "expired": states.get("expired", 0) + states.get("outdated", 0), "withdrawn": states.get("withdrawn", 0), "missing": states.get("missing", 0)},
        "today": today, "attention": todo, "series": series, "recent": audit_rows(db, db.scalars(select(ActivityLog).order_by(ActivityLog.at.desc()).limit(8)).all()),
    }


# ---------------------------------------------------------------- audit rows (shared with admin_audit.py)
def audit_rows(db: Session, rows: list[ActivityLog]) -> list[dict[str, Any]]:
    from .admin_audit import category_of

    ids = {r.user_id for r in rows if r.user_id} | {r.target for r in rows if r.target and len(r.target) == 32}
    users = {u.id: u for u in db.scalars(select(User).where(User.id.in_(ids)))} if ids else {}
    pats = {p.id: p for p in db.scalars(select(Patient).where(Patient.id.in_(ids)))} if ids else {}
    out = []
    for r in rows:
        actor, pat, subject = users.get(r.user_id or ""), pats.get(r.target or ""), users.get(r.target or "")
        out.append({"id": r.id, "at": iso(r.at), "action": r.action, "category": category_of(r.action), "actor": staff_ref(actor), "ip": r.ip, "detail": r.detail,
                    "patient": {"id": pat.id, "mrn": pat.mrn, "name": f"{pat.first_name} {pat.last_name}", "merged": bool(pat.merged_into_id)} if pat else None, "subject": staff_ref(subject)})
    return out


# ---------------------------------------------------------------- permissions
class PermissionIn(BaseModel):
    role: Literal["doctor", "receptionist"]
    permission: str
    allowed: bool


@router.get("/permissions")
def get_permissions(_: Admin, db: Db) -> dict[str, Any]:
    values = permissions.table(db)
    return {"roles": list(permissions.EDITABLE_ROLES),
            "items": [{"key": k, "label": label, "help": hint, "roles": list(roles), "values": values[k]} for k, (label, hint, roles) in permissions.CATALOG.items()]}


@router.put("/permissions")
def set_permission(body: PermissionIn, admin: Admin, db: Db, request: Request) -> dict[str, Any]:
    spec = permissions.CATALOG.get(body.permission)
    if spec is None or body.role not in spec[2]:
        problem(422, "bad_permission", "That permission does not apply to this role.")
    row = db.scalar(select(RolePermission).where(RolePermission.role == body.role, RolePermission.permission == body.permission))
    if row is None:
        row = RolePermission(role=body.role, permission=body.permission)
        db.add(row)
    changed = row.allowed is None or row.allowed != body.allowed
    row.allowed, row.updated_by, row.updated_at = body.allowed, admin.id, utcnow()
    db.commit()
    if changed:
        log_activity(db, "PERMISSION_CHANGED", admin.id, detail=f"{body.role}: {spec[0]} → {'allowed' if body.allowed else 'not allowed'}", request=request)
    return get_permissions(admin, db)


# ---------------------------------------------------------------- patients
def _doctor_links(db: Session, ids: list[str]) -> dict[str, list[dict[str, Any]]]:
    out: dict[str, list[dict[str, Any]]] = {i: [] for i in ids}
    if not ids:
        return out
    rows = list(db.scalars(select(PatientDoctorAccess).where(PatientDoctorAccess.patient_id.in_(ids)).order_by(PatientDoctorAccess.created_at)))
    docs = {u.id: u for u in db.scalars(select(User).where(User.id.in_({r.doctor_id for r in rows})))} if rows else {}
    for r in rows:
        d = docs.get(r.doctor_id)
        if d:
            out[r.patient_id].append({**staff_ref(d), "access_type": r.access_type, "since": iso(r.created_at)})
    return out


def patient_row(p: Patient, consents: list[Consent], links: list[dict[str, Any]], visits: int, last_visit: datetime | None) -> dict[str, Any]:
    return {"id": p.id, "mrn": p.mrn, "name": f"{p.first_name} {p.last_name}", "first_name": p.first_name, "last_name": p.last_name, "dob": p.dob.isoformat(), "age": age_of(p.dob), "sex": p.sex,
            "phone": p.phone, "city": p.city, "state": p.state, "is_active": p.is_active, "merged_into_id": p.merged_into_id, "is_demo": p.is_demo,
            "consent": consent_row(consent_state(consents)), "doctors": links, "visits": visits, "last_visit": iso(last_visit), "created_at": iso(p.created_at)}


@router.get("/patients")
def list_patients(_: Admin, db: Db, q: str = "", status: Literal["active", "inactive", "all"] = "active", consent: str = "", doctor_id: str = "", limit: int = 50, offset: int = 0) -> dict[str, Any]:
    stmt = select(Patient)
    if status != "all":
        stmt = stmt.where(Patient.is_active.__eq__(status == "active"))
    term = q.strip()
    if term:
        digits = re.sub(r"\D", "", term)
        like = f"%{term.lower()}%"
        clauses = [func.lower(Patient.first_name + " " + Patient.last_name).like(like), func.lower(Patient.mrn).like(like)]
        if len(digits) >= 3:
            clauses += [Patient.phone_digits.like(f"%{digits}%"), Patient.mrn.like(f"%{digits}")]
        stmt = stmt.where(or_(*clauses))
    if doctor_id:
        stmt = stmt.where(Patient.id.in_(select(PatientDoctorAccess.patient_id).where(PatientDoctorAccess.doctor_id == doctor_id)))
    patients = list(db.scalars(stmt.order_by(Patient.last_name, Patient.first_name)))
    ids = [p.id for p in patients]
    cons = _consents_by_patient(db, ids)
    rows_all = [(p, consent_row(consent_state(cons[p.id]))) for p in patients]
    if consent:
        rows_all = [(p, c) for p, c in rows_all if c["status"] == consent]
    total = len(rows_all)
    page = rows_all[max(0, offset): max(0, offset) + max(1, min(limit, 200))]
    pids = [p.id for p, _ in page]
    links = _doctor_links(db, pids)
    stats = {pid: (n, last) for pid, n, last in db.execute(select(Encounter.patient_id, func.count(), func.max(Encounter.started_at)).where(Encounter.patient_id.in_(pids), Encounter.status != "cancelled").group_by(Encounter.patient_id))} if pids else {}
    return {"total": total, "items": [patient_row(p, cons[p.id], links[p.id], stats.get(p.id, (0, None))[0], stats.get(p.id, (0, None))[1]) for p, _ in page]}


def _similar(a: Patient, b: Patient) -> str | None:
    """Why two records may be the same person, or None."""
    if a.phone_digits and a.phone_digits == b.phone_digits and a.dob == b.dob:
        return "Same date of birth and phone number"
    la, lb = a.last_name.lower(), b.last_name.lower()
    fa, fb = a.first_name.lower(), b.first_name.lower()
    if a.dob == b.dob and difflib.SequenceMatcher(None, la, lb).ratio() >= 0.85 and (fa == fb or fa.startswith(fb) or fb.startswith(fa) or difflib.SequenceMatcher(None, fa, fb).ratio() >= 0.8):
        return "Same date of birth and a very similar name"
    if fa == fb and la == lb:
        return "Same name"
    return None


@router.get("/patients/duplicates")
def duplicates(_: Admin, db: Db) -> list[dict[str, Any]]:
    patients = list(db.scalars(select(Patient).where(Patient.is_active.__eq__(True)).order_by(Patient.mrn)))
    by_dob: dict[date, list[Patient]] = {}
    for p in patients:
        by_dob.setdefault(p.dob, []).append(p)
    by_name: dict[tuple[str, str], list[Patient]] = {}
    for p in patients:
        by_name.setdefault((p.first_name.lower(), p.last_name.lower()), []).append(p)
    pairs: dict[tuple[str, str], tuple[Patient, Patient, str]] = {}
    for group in list(by_dob.values()) + list(by_name.values()):
        for i, a in enumerate(group):
            for b in group[i + 1:]:
                key = tuple(sorted((a.id, b.id)))
                if key in pairs:
                    continue
                why = _similar(a, b)
                if why:
                    pairs[key] = (a, b, why)
    ids = [p.id for a, b, _ in pairs.values() for p in (a, b)]
    cons, links = _consents_by_patient(db, ids), _doctor_links(db, ids)
    stats = {pid: (n, last) for pid, n, last in db.execute(select(Encounter.patient_id, func.count(), func.max(Encounter.started_at)).where(Encounter.patient_id.in_(ids), Encounter.status != "cancelled").group_by(Encounter.patient_id))} if ids else {}
    row = lambda p: patient_row(p, cons[p.id], links[p.id], stats.get(p.id, (0, None))[0], stats.get(p.id, (0, None))[1])      # noqa: E731
    return [{"reason": why, "a": row(a), "b": row(b)} for a, b, why in list(pairs.values())[:40]]


def patient_detail(db: Session, p: Patient) -> dict[str, Any]:
    cons = sorted(db.scalars(select(Consent).where(Consent.patient_id == p.id)), key=lambda c: c.signed_at, reverse=True)
    links = _doctor_links(db, [p.id])[p.id]
    visits = db.execute(select(func.count(), func.max(Encounter.started_at)).where(Encounter.patient_id == p.id, Encounter.status != "cancelled")).one()
    signed = db.scalar(select(func.count()).select_from(Encounter).where(Encounter.patient_id == p.id, Encounter.status == "signed")) or 0
    refs = list(db.scalars(select(Referral).where(Referral.patient_id == p.id).order_by(Referral.created_at.desc()).limit(10)))
    users = {u.id: u for u in db.scalars(select(User).where(User.id.in_({r.from_doctor_id for r in refs} | {r.to_doctor_id for r in refs if r.to_doctor_id})))} if refs else {}
    docs = {u.id: u for u in db.scalars(select(User))}
    appts = list(db.scalars(select(Appointment).where(Appointment.patient_id == p.id).order_by(Appointment.scheduled_at.desc()).limit(8)))
    merged = list(db.scalars(select(Patient).where(Patient.merged_into_id == p.id)))
    base = patient_row(p, cons, links, visits[0], visits[1])
    return {**base, "email": p.email, "address_line": p.address_line, "zip_code": p.zip_code, "emergency_name": p.emergency_name, "emergency_phone": p.emergency_phone,
            "insurance_provider": p.insurance_provider, "insurance_member_id": p.insurance_member_id, "insurance_group": p.insurance_group, "signed_notes": signed, "open_visits": _open_visits(db, p.id),
            "consents": [{"id": c.id, "version": c.version, "status": c.status, "signed_at": iso(c.signed_at), "expires_at": iso(c.expires_at), "signed_by": c.signed_by, "signer_name": c.signer_name,
                          "relationship": c.relationship, "source": c.source or "front_desk", "note": c.note, "withdrawn_at": iso(c.withdrawn_at), "withdrawn_reason": c.withdrawn_reason} for c in cons],
            "referrals": [{"id": r.id, "from": staff_ref(users.get(r.from_doctor_id)), "to": staff_ref(users.get(r.to_doctor_id or "")), "specialty": r.to_specialty, "status": r.status, "urgency": r.urgency, "created_at": iso(r.created_at)} for r in refs],
            "appointments": [{"id": a.id, "at": iso(a.scheduled_at), "status": a.status, "reason": a.reason, "doctor": staff_ref(docs.get(a.doctor_id))} for a in appts],
            "merged_from": [{"id": m.id, "mrn": m.mrn, "name": f"{m.first_name} {m.last_name}"} for m in merged],
            "merged_into": ({"id": mi.id, "mrn": mi.mrn, "name": f"{mi.first_name} {mi.last_name}"} if (mi := db.get(Patient, p.merged_into_id)) else None) if p.merged_into_id else None}


@router.get("/patients/{patient_id}")
def get_patient(patient_id: str, admin: Admin, db: Db, request: Request) -> dict[str, Any]:
    p = _patient(db, patient_id)
    from .auth import log_once
    log_once(db, "PATIENT_VIEWED", admin.id, p.id, p.mrn, request)
    return patient_detail(db, p)


@router.patch("/patients/{patient_id}")
def correct_patient(patient_id: str, body: UpdatePatient, admin: Admin, db: Db, request: Request) -> dict[str, Any]:
    """Fix wrong details (same rules as registration). The primary doctor is changed under 'Doctors', not here."""
    p = _patient(db, patient_id)
    if p.merged_into_id:
        problem(409, "merged", "This record was merged into another one and can no longer be edited.")
    sent = body.model_dump(exclude_unset=True)
    sent.pop("primary_doctor_id", None)
    merged = {c: getattr(p, c) for c in PatientIn.model_fields if c != "primary_doctor_id" and hasattr(p, c)} | {"primary_doctor_id": p.primary_doctor_id}
    merged.update({k: _blank_to_none(v) for k, v in sent.items()})
    try:
        checked = PatientIn.model_validate(merged).model_dump()
    except ValidationError as ex:
        raise RequestValidationError([{**err, "loc": ("body", *err["loc"])} for err in ex.errors(include_url=False, include_context=False)])
    checked.pop("primary_doctor_id", None)
    changed = {k: v for k, v in checked.items() if getattr(p, k) != v}
    if {"insurance_provider", "insurance_member_id", "insurance_group"} & changed.keys():
        p.insurance_verified_at = p.insurance_verified_by = None
    _apply(p, changed)
    db.commit()
    if changed:
        log_activity(db, "PATIENT_CORRECTED", admin.id, target=p.id, detail=f"{p.mrn}: {', '.join(sorted(changed))}", request=request)
    return patient_detail(db, p)


class ReasonIn(BaseModel):
    reason: str = Field(default="", max_length=300)


@router.post("/patients/{patient_id}/deactivate")
def deactivate_patient(patient_id: str, body: ReasonIn, admin: Admin, db: Db, request: Request) -> dict[str, Any]:
    p = _patient(db, patient_id)
    if not p.is_active:
        problem(409, "already_inactive", "This patient is already deactivated.")
    if _open_visits(db, p.id):
        problem(409, "open_visit", "This patient has a visit in progress. Finish or cancel it first.")
    p.is_active = False
    freed = 0
    for a in db.scalars(select(Appointment).where(Appointment.patient_id == p.id, Appointment.status.in_(("scheduled", "checked_in")), Appointment.scheduled_at >= utcnow() - timedelta(hours=1))):
        a.status, a.cancel_reason = "cancelled", "Patient record deactivated"
        freed += 1
    db.commit()
    log_activity(db, "PATIENT_DEACTIVATED", admin.id, target=p.id, detail=f"{p.mrn}{' · ' + body.reason.strip() if body.reason.strip() else ''}{f' · {freed} appointment(s) cancelled' if freed else ''}", request=request)
    return patient_detail(db, p)


@router.post("/patients/{patient_id}/activate")
def activate_patient(patient_id: str, admin: Admin, db: Db, request: Request) -> dict[str, Any]:
    p = _patient(db, patient_id)
    if p.merged_into_id:
        problem(409, "merged", "This record was merged into another one. Use the main record instead.")
    p.is_active = True
    db.commit()
    log_activity(db, "PATIENT_ACTIVATED", admin.id, target=p.id, detail=p.mrn, request=request)
    return patient_detail(db, p)


class MergeIn(BaseModel):
    keep_id: str
    merge_id: str


@router.post("/patients/merge")
def merge_patients(body: MergeIn, admin: Admin, db: Db, request: Request) -> dict[str, Any]:
    """Fold a duplicate record into the main one: visits, referrals, appointments, tasks, consents and doctor access move over; the duplicate is closed, never deleted."""
    if body.keep_id == body.merge_id:
        problem(422, "same_patient", "Choose two different records.")
    keep, dup = _patient(db, body.keep_id), _patient(db, body.merge_id)
    if keep.merged_into_id or dup.merged_into_id:
        problem(409, "already_merged", "One of these records was already merged into another.")
    if not keep.is_active:
        problem(409, "keep_inactive", "The record you keep must be active.")
    if _open_visits(db, keep.id) or _open_visits(db, dup.id):
        problem(409, "open_visit", "One of these patients has a visit in progress. Finish or cancel it first.")
    moved = {"visits": 0, "appointments": 0, "referrals": 0, "consents": 0, "tasks": 0}
    for key, model in (("visits", Encounter), ("appointments", Appointment), ("referrals", Referral), ("consents", Consent), ("tasks", DoctorTask)):
        for row in db.scalars(select(model).where(model.patient_id == dup.id)):
            row.patient_id = keep.id
            moved[key] += 1
    have = {r.doctor_id: r for r in db.scalars(select(PatientDoctorAccess).where(PatientDoctorAccess.patient_id == keep.id))}
    for r in list(db.scalars(select(PatientDoctorAccess).where(PatientDoctorAccess.patient_id == dup.id))):
        if r.doctor_id in have:
            db.delete(r)
        else:
            r.patient_id, r.access_type = keep.id, "shared" if keep.primary_doctor_id else r.access_type
            if not keep.primary_doctor_id:
                keep.primary_doctor_id = r.doctor_id
    for field in ("email", "address_line", "city", "state", "zip_code", "emergency_name", "emergency_phone", "insurance_provider", "insurance_member_id", "insurance_group"):
        if not getattr(keep, field) and getattr(dup, field):
            setattr(keep, field, getattr(dup, field))
    dup.is_active, dup.merged_into_id = False, keep.id
    db.commit()
    log_activity(db, "PATIENT_MERGED", admin.id, target=keep.id, detail=f"{dup.mrn} → {keep.mrn} · {moved['visits']} visit(s), {moved['consents']} consent(s), {moved['referrals']} referral(s) moved", request=request)
    log_activity(db, "PATIENT_MERGED_AWAY", admin.id, target=dup.id, detail=f"{dup.mrn} merged into {keep.mrn}", request=request)
    return {"kept": patient_detail(db, keep), "moved": moved}


class MapDoctorIn(BaseModel):
    doctor_id: str
    make_primary: bool = False


@router.post("/patients/{patient_id}/doctors")
def map_doctor(patient_id: str, body: MapDoctorIn, admin: Admin, db: Db, request: Request) -> dict[str, Any]:
    """Let a doctor see this patient (read access to signed notes). A referral approval does this automatically; this is for everything else."""
    p = _patient(db, patient_id)
    d = _doctor(db, body.doctor_id)
    ensure_access(db, p, d.id, admin)
    if body.make_primary and p.primary_doctor_id != d.id:
        p.primary_doctor_id = d.id
        for r in db.scalars(select(PatientDoctorAccess).where(PatientDoctorAccess.patient_id == p.id)):
            r.access_type = "primary" if r.doctor_id == d.id else "shared"
    db.commit()
    log_activity(db, "DOCTOR_MAPPED", admin.id, target=p.id, detail=f"{p.mrn} ↔ {d.staff_code or d.full_name}{' (primary)' if body.make_primary else ''}", request=request)
    return patient_detail(db, p)


@router.delete("/patients/{patient_id}/doctors/{doctor_id}")
def unmap_doctor(patient_id: str, doctor_id: str, admin: Admin, db: Db, request: Request) -> dict[str, Any]:
    p = _patient(db, patient_id)
    row = db.scalar(select(PatientDoctorAccess).where(PatientDoctorAccess.patient_id == p.id, PatientDoctorAccess.doctor_id == doctor_id))
    if row is None:
        raise HTTPException(404, "That doctor is not linked to this patient.")
    if p.primary_doctor_id == doctor_id:
        problem(409, "is_primary", "This is the main doctor. Make another doctor the main one first.")
    if db.scalar(select(Encounter.id).where(Encounter.patient_id == p.id, Encounter.doctor_id == doctor_id, Encounter.status.in_(OPEN_VISIT)).limit(1)):
        problem(409, "open_visit", "This doctor has a visit with the patient in progress.")
    d = db.get(User, doctor_id)
    db.delete(row)
    db.commit()
    log_activity(db, "DOCTOR_UNMAPPED", admin.id, target=p.id, detail=f"{p.mrn} ↔ {d.staff_code if d and d.staff_code else doctor_id}", request=request)
    return patient_detail(db, p)


# ---------------------------------------------------------------- consents
class ConsentEntryIn(BaseModel):
    version: str
    signed_on: date
    expires_on: date
    signed_by: Literal["patient", "representative"] = "patient"
    signer_name: str = Field(min_length=2, max_length=120)
    relationship: str | None = Field(default=None, max_length=60)
    note: str | None = Field(default=None, max_length=300)


class ConsentFixIn(BaseModel):
    model_config = {"extra": "forbid"}
    version: str | None = None
    signed_on: date | None = None
    expires_on: date | None = None
    note: str | None = Field(default=None, max_length=300)


def _check_dates(signed: date, expires: date) -> None:
    if signed > utcnow().date():
        problem(422, "future_date", "The signed date cannot be in the future.")
    if expires <= signed:
        problem(422, "bad_expiry", "The expiry date must be after the signed date.")
    if expires > signed + timedelta(days=366 * 3):
        problem(422, "long_expiry", "A consent cannot last longer than three years.")


@router.get("/consents/versions")
def consent_versions(_: Admin) -> dict[str, Any]:
    return {"current": CURRENT_VERSION, "versions": [{"version": v, "title": c["title"]} for v, c in CONSENT_VERSIONS.items()]}


@router.get("/consents")
def list_consents(_: Admin, db: Db, q: str = "", status: str = "", limit: int = 60, offset: int = 0) -> dict[str, Any]:
    stmt = select(Patient).where(Patient.is_active.__eq__(True))
    if q.strip():
        like = f"%{q.strip().lower()}%"
        stmt = stmt.where(or_(func.lower(Patient.first_name + " " + Patient.last_name).like(like), func.lower(Patient.mrn).like(like)))
    patients = list(db.scalars(stmt.order_by(Patient.last_name, Patient.first_name)))
    cons = _consents_by_patient(db, [p.id for p in patients])
    rows = [(p, consent_row(consent_state(cons[p.id]))) for p in patients]
    counts = Counter(c["status"] for _, c in rows)
    order = {"missing": 0, "expired": 1, "outdated": 1, "withdrawn": 2, "expiring": 3, "valid": 4}
    if status:
        rows = [(p, c) for p, c in rows if c["status"] == status]
    rows.sort(key=lambda pc: (order.get(pc[1]["status"], 9), pc[1]["days_left"] if pc[1]["days_left"] is not None else 99999, pc[0].last_name))
    page = rows[max(0, offset): max(0, offset) + max(1, min(limit, 200))]
    return {"total": len(rows), "counts": {k: counts.get(k, 0) for k in ("valid", "expiring", "expired", "outdated", "withdrawn", "missing")},
            "items": [{"patient": {"id": p.id, "mrn": p.mrn, "name": f"{p.first_name} {p.last_name}", "dob": p.dob.isoformat()}, "consent": c} for p, c in page]}


@router.post("/patients/{patient_id}/consents", status_code=201)
def record_consent(patient_id: str, body: ConsentEntryIn, admin: Admin, db: Db, request: Request) -> dict[str, Any]:
    """Record a consent that was signed outside the screen (for example on paper), with its version and dates."""
    p = _patient(db, patient_id)
    if not p.is_active:
        problem(409, "inactive", "This patient is deactivated.")
    if body.version not in CONSENT_VERSIONS:
        problem(422, "bad_version", "Choose a consent version from the list.")
    if body.signed_by == "representative" and not (body.relationship or "").strip():
        problem(422, "relationship", "Say how the signer is related to the patient.")
    _check_dates(body.signed_on, body.expires_on)
    db.add(Consent(patient_id=p.id, version=body.version, signed_by=body.signed_by, signer_name=body.signer_name.strip(), relationship=(body.relationship or "").strip() or None,
                   signature_png=None, signed_at=datetime.combine(body.signed_on, datetime.min.time()) + timedelta(hours=12), expires_at=datetime.combine(body.expires_on, datetime.min.time()),
                   collected_by=admin.id, source="admin_entry", note=(body.note or "").strip() or None))
    db.commit()
    log_activity(db, "CONSENT_RECORDED", admin.id, target=p.id, detail=f"{p.mrn} v{body.version} · {body.signed_on.isoformat()} to {body.expires_on.isoformat()}", request=request)
    return patient_detail(db, p)


@router.patch("/consents/{consent_id}")
def fix_consent(consent_id: str, body: ConsentFixIn, admin: Admin, db: Db, request: Request) -> dict[str, Any]:
    c = db.get(Consent, consent_id)
    if c is None:
        raise HTTPException(404, "Consent not found.")
    if c.status == "withdrawn":
        problem(409, "withdrawn", "A withdrawn consent cannot be changed. Record a new one instead.")
    p = _patient(db, c.patient_id)
    sent = body.model_dump(exclude_unset=True)
    if "version" in sent and sent["version"] not in CONSENT_VERSIONS:
        problem(422, "bad_version", "Choose a consent version from the list.")
    signed = sent.get("signed_on") or c.signed_at.date()
    expires = sent.get("expires_on") or c.expires_at.date()
    _check_dates(signed, expires)
    changed = []
    if sent.get("version") and sent["version"] != c.version:
        c.version = sent["version"]
        changed.append("version")
    if "signed_on" in sent and sent["signed_on"] and sent["signed_on"] != c.signed_at.date():
        c.signed_at = datetime.combine(sent["signed_on"], datetime.min.time()) + timedelta(hours=12)
        changed.append("signed date")
    if "expires_on" in sent and sent["expires_on"] and sent["expires_on"] != c.expires_at.date():
        c.expires_at = datetime.combine(sent["expires_on"], datetime.min.time())
        changed.append("expiry date")
    if "note" in sent:
        c.note = (sent["note"] or "").strip() or None
        changed.append("note")
    db.commit()
    if changed:
        log_activity(db, "CONSENT_UPDATED", admin.id, target=p.id, detail=f"{p.mrn}: {', '.join(changed)}", request=request)
    return patient_detail(db, p)


@router.post("/consents/{consent_id}/withdraw")
def withdraw(consent_id: str, body: ReasonIn, admin: Admin, db: Db, request: Request) -> dict[str, Any]:
    c = db.get(Consent, consent_id)
    if c is None:
        raise HTTPException(404, "Consent not found.")
    if c.status == "withdrawn":
        problem(409, "already_withdrawn", "This consent was already withdrawn.")
    p = _patient(db, c.patient_id)
    c.status, c.withdrawn_at, c.withdrawn_by, c.withdrawn_reason = "withdrawn", utcnow(), admin.id, body.reason.strip() or None
    db.commit()
    log_activity(db, "CONSENT_WITHDRAWN", admin.id, target=p.id, detail=f"{p.mrn} · recording is now switched off for this patient", request=request)
    return patient_detail(db, p)


# ---------------------------------------------------------------- referrals
class DecideIn(BaseModel):
    decision: Literal["approve", "reject"]
    note: str = Field(default="", max_length=300)
    to_doctor_id: str | None = None


class ReassignIn(BaseModel):
    to_doctor_id: str
    note: str = Field(default="", max_length=300)


def _referral_row(r: Referral, p: Patient | None, users: dict[str, User]) -> dict[str, Any]:
    return {"id": r.id, "patient": {"id": p.id, "mrn": p.mrn, "name": f"{p.first_name} {p.last_name}"} if p else None, "from": staff_ref(users.get(r.from_doctor_id)),
            "to": staff_ref(users.get(r.to_doctor_id or "")), "to_specialty": r.to_specialty, "urgency": r.urgency, "reason": r.reason, "notes": r.notes, "status": r.status,
            "decision_note": r.decision_note, "decided_by": staff_ref(users.get(r.decided_by or "")), "created_at": iso(r.created_at), "decided_at": iso(r.decided_at), "completed_at": iso(r.completed_at)}


@router.get("/referrals")
def list_referrals(_: Admin, db: Db, status: str = "", q: str = "") -> dict[str, Any]:
    rows = list(db.scalars(select(Referral).order_by(Referral.created_at.desc()).limit(500)))
    counts = Counter(r.status for r in rows)
    users = {u.id: u for u in db.scalars(select(User))}
    pats = {p.id: p for p in db.scalars(select(Patient).where(Patient.id.in_({r.patient_id for r in rows})))} if rows else {}
    items = [_referral_row(r, pats.get(r.patient_id), users) for r in rows if (not status or r.status == status)]
    if q.strip():
        t = q.strip().lower()
        items = [i for i in items if t in " ".join(filter(None, [i["patient"] and i["patient"]["name"], i["patient"] and i["patient"]["mrn"], i["from"] and i["from"]["name"], i["to"] and i["to"]["name"], i["to_specialty"], i["reason"]])).lower()]
    pend = [i for i in items if i["status"] == "pending"]
    rest = sorted((i for i in items if i["status"] != "pending"), key=lambda i: i["created_at"] or "", reverse=True)
    pend.sort(key=lambda i: (i["urgency"] != "urgent", i["created_at"] or ""))
    doctors = [staff_ref(u) for u in users.values() if u.role == "doctor" and u.is_active]
    return {"counts": {k: counts.get(k, 0) for k in ("pending", "approved", "completed", "rejected", "cancelled")}, "items": pend + rest, "doctors": sorted(doctors, key=lambda d: d["name"])}


def _grant(db: Session, patient_id: str, doctor_id: str, admin: User) -> bool:
    if db.scalar(select(PatientDoctorAccess.id).where(PatientDoctorAccess.patient_id == patient_id, PatientDoctorAccess.doctor_id == doctor_id)) is not None:
        return False
    db.add(PatientDoctorAccess(patient_id=patient_id, doctor_id=doctor_id, access_type="shared", created_by=admin.id))
    return True


def _pending_referral(db: Session, rid: str) -> Referral:
    r = db.get(Referral, rid)
    if r is None:
        raise HTTPException(404, "Referral not found.")
    if r.status != "pending":
        problem(409, "already_decided", "This referral was already answered.")
    return r


@router.post("/referrals/{rid}/decide")
def decide(rid: str, body: DecideIn, admin: Admin, db: Db, request: Request) -> dict[str, Any]:
    r = _pending_referral(db, rid)
    p = db.get(Patient, r.patient_id)
    granted = None
    if body.decision == "approve":
        target_id = body.to_doctor_id or r.to_doctor_id
        if not target_id:
            problem(422, "choose_doctor", "Choose which doctor receives this referral before approving it.")
        target = _doctor(db, target_id)
        if target.id == r.from_doctor_id:
            problem(422, "same_doctor", "A referral cannot go back to the doctor who sent it.")
        r.to_doctor_id = target.id
        if _grant(db, r.patient_id, target.id, admin):
            granted = target
        r.status = "approved"
    else:
        r.status = "rejected"
    r.decision_note, r.decided_by, r.decided_at = body.note.strip() or None, admin.id, utcnow()
    db.commit()
    tgt = db.get(User, r.to_doctor_id) if r.to_doctor_id else None
    detail = f"{p.mrn if p else ''} · {r.to_specialty}" + (f" → {tgt.staff_code or tgt.full_name}" if tgt else "") + (" · read access granted" if granted else "")
    log_activity(db, "REFERRAL_APPROVED" if r.status == "approved" else "REFERRAL_REJECTED", admin.id, target=r.patient_id, detail=detail, request=request)
    return _one(db, r)


@router.post("/referrals/{rid}/reassign")
def reassign(rid: str, body: ReassignIn, admin: Admin, db: Db, request: Request) -> dict[str, Any]:
    r = _pending_referral(db, rid)
    target = _doctor(db, body.to_doctor_id)
    if target.id == r.from_doctor_id:
        problem(422, "same_doctor", "A referral cannot go to the doctor who sent it.")
    p = db.get(Patient, r.patient_id)
    r.to_doctor_id = target.id
    if target.specialty:
        r.to_specialty = target.specialty
    if body.note.strip():
        r.decision_note = body.note.strip()
    db.commit()
    log_activity(db, "REFERRAL_REASSIGNED", admin.id, target=r.patient_id, detail=f"{p.mrn if p else ''} → {target.staff_code or target.full_name}", request=request)
    return _one(db, r)


def _one(db: Session, r: Referral) -> dict[str, Any]:
    users = {u.id: u for u in db.scalars(select(User))}
    return _referral_row(r, db.get(Patient, r.patient_id), users)
