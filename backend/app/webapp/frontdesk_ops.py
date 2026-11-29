"""Front desk workspace: today's dashboard with the waiting room and the doctors' availability, patient arrival (check-in with doctor assignment, also for walk-ins) and the consent overview.

Everything is read from and written to the same tables the doctors and administrators use, so a check-in shows up in the doctor's queue and in the administrator's numbers at once.
"""
from __future__ import annotations

from datetime import datetime, timedelta
from typing import Annotated, Any

from fastapi import APIRouter, Depends, HTTPException, Request
from pydantic import BaseModel, Field
from sqlalchemy import func, or_, select
from sqlalchemy.orm import Session

from .admin_ops import consent_row
from .auth import log_activity, require_role
from .db import get_session
from .frontdesk import (OPEN_STATUSES, _consents_by_patient, _get_doctor, _get_patient, appointments_view, consent_state, ensure_access, iso, problem, summary, to_utc)
from .models import Appointment, Encounter, Patient, User, utcnow

router = APIRouter(prefix="/api/frontdesk", tags=["front desk workspace"])
Reception = Annotated[User, Depends(require_role("receptionist"))]
Db = Annotated[Session, Depends(get_session)]


def _window(start: datetime, end: datetime) -> tuple[datetime, datetime]:
    s, e = to_utc(start), to_utc(end)
    if e <= s or e - s > timedelta(days=3):
        raise HTTPException(400, "Choose a valid day.")
    return s, e


def doctor_board(db: Session, s: datetime, e: datetime) -> list[dict[str, Any]]:
    """Each active doctor: busy or available, who they are with, who is waiting for them and what is next."""
    now = utcnow()
    docs = list(db.scalars(select(User).where(User.role == "doctor", User.is_active.__eq__(True)).order_by(User.full_name)))
    appts = list(db.scalars(select(Appointment).where(Appointment.scheduled_at >= s, Appointment.scheduled_at < e, Appointment.status.in_(("scheduled", "checked_in", "in_room", "completed")))))
    open_visits = list(db.scalars(select(Encounter).where(Encounter.status.in_(("in_progress", "processing")))))
    ids = {a.patient_id for a in appts} | {v.patient_id for v in open_visits}
    names = {p.id: p for p in db.scalars(select(Patient).where(Patient.id.in_(ids)))} if ids else {}
    nm = lambda pid: (f"{names[pid].first_name} {names[pid].last_name}" if pid in names else "a patient")      # noqa: E731
    out = []
    for d in docs:
        mine = [a for a in appts if a.doctor_id == d.id]
        waiting = sorted((a for a in mine if a.status == "checked_in"), key=lambda a: a.checked_in_at or a.scheduled_at)
        in_room = next((a for a in mine if a.status == "in_room"), None)
        recording = next((v for v in open_visits if v.doctor_id == d.id), None)
        current = nm(in_room.patient_id) if in_room else nm(recording.patient_id) if recording else None
        upcoming = sorted((a for a in mine if a.status == "scheduled" and a.scheduled_at >= now - timedelta(minutes=30)), key=lambda a: a.scheduled_at)
        out.append({"id": d.id, "name": d.full_name, "staff_code": d.staff_code, "specialty": d.specialty, "status": "busy" if (in_room or recording) else "available", "current_patient": current,
                    "waiting": len(waiting), "completed": sum(1 for a in mine if a.status == "completed"), "booked": sum(1 for a in mine if a.status in ("scheduled", "checked_in", "in_room")),
                    "next": {"at": iso(upcoming[0].scheduled_at), "patient": nm(upcoming[0].patient_id)} if upcoming else None})
    return out


@router.get("/dashboard")
def dashboard(user: Reception, db: Db, start: datetime, end: datetime) -> dict[str, Any]:
    s, e = _window(start, end)
    now = utcnow()
    appts = list(db.scalars(select(Appointment).where(Appointment.scheduled_at >= s, Appointment.scheduled_at < e).order_by(Appointment.scheduled_at)))
    live = [a for a in appts if a.status not in ("cancelled", "no_show")]
    count = lambda *st: sum(1 for a in live if a.status in st)                                   # noqa: E731
    views = {v["id"]: v for v in appointments_view(db, [a for a in live if a.status == "checked_in"])}
    waiting = sorted((a for a in live if a.status == "checked_in"), key=lambda a: a.checked_in_at or a.scheduled_at)
    queue = []
    for i, a in enumerate(waiting):
        v = views.get(a.id)
        if v is None:
            continue
        queue.append({"id": a.id, "position": i + 1, "patient": v["patient"], "doctor": v["doctor"], "reason": a.reason, "checked_in_at": iso(a.checked_in_at), "consent": v["consent"], "insurance": v["insurance"],
                      "wait_min": max(0, int((now - (a.checked_in_at or a.scheduled_at)).total_seconds() // 60))})
    return {"counts": {"patients": len(live), "arrived": count("checked_in", "in_room", "completed"), "waiting": count("checked_in"), "in_consultation": count("in_room"), "completed": count("completed"),
                       "expected": count("scheduled"), "cancelled": sum(1 for a in appts if a.status in ("cancelled", "no_show"))},
            "queue": queue, "doctors": doctor_board(db, s, e), "attention": summary(user, db, start, end)["attention"]}


@router.get("/doctors")
def doctors_now(_: Reception, db: Db, start: datetime, end: datetime) -> list[dict[str, Any]]:
    s, e = _window(start, end)
    return doctor_board(db, s, e)


# ---------------------------------------------------------------- arrival
class ArrivalIn(BaseModel):
    patient_id: str
    doctor_id: str | None = None
    reason: str = Field(default="", max_length=200)


@router.post("/arrivals", status_code=201)
def arrive(body: ArrivalIn, user: Reception, db: Db, request: Request) -> dict[str, Any]:
    """The patient is at the desk: check in their booked visit (changing the doctor if asked), or, with no booking, create a walk-in for the chosen doctor. Either way they now wait for the doctor."""
    patient = _get_patient(db, body.patient_id)
    now = utcnow()
    mine = list(db.scalars(select(Appointment).where(Appointment.patient_id == patient.id, Appointment.status.in_(("scheduled", "checked_in", "in_room")), Appointment.scheduled_at >= now - timedelta(hours=12),
                                                     Appointment.scheduled_at <= now + timedelta(hours=18)).order_by(Appointment.scheduled_at)))
    here = next((a for a in mine if a.status in ("checked_in", "in_room")), None)
    if here is not None:
        problem(409, "already_here", "This patient is already checked in." if here.status == "checked_in" else "This patient is already with the doctor.")
    state = consent_state(_consents_by_patient(db, [patient.id])[patient.id])
    if state["status"] != "valid":
        problem(409, "consent_required", "Recording consent is needed before this patient can be checked in.", consent_status=state["status"], patient_id=patient.id)
    booked = min(mine, key=lambda a: abs((a.scheduled_at - now).total_seconds())) if mine else None
    walk_in = booked is None
    if walk_in:
        if not body.doctor_id:
            problem(422, "choose_doctor", "Choose a doctor for this patient.")
        doctor = _get_doctor(db, body.doctor_id)
        appt = Appointment(patient_id=patient.id, doctor_id=doctor.id, scheduled_at=now.replace(second=0, microsecond=0), duration_min=30, reason=body.reason.strip() or "Walk-in", created_by=user.id)
        db.add(appt)
    else:
        appt = booked
        doctor = _get_doctor(db, body.doctor_id) if body.doctor_id and body.doctor_id != appt.doctor_id else db.get(User, appt.doctor_id)
        appt.doctor_id = doctor.id
        if body.reason.strip():
            appt.reason = body.reason.strip()
    appt.status, appt.checked_in_at = "checked_in", now
    ensure_access(db, patient, doctor.id, user)
    db.commit()
    ahead = db.scalar(select(func.count()).select_from(Appointment).where(Appointment.doctor_id == doctor.id, Appointment.status.in_(("checked_in", "in_room")), Appointment.id != appt.id,
                                                                         or_(Appointment.status == "in_room", Appointment.checked_in_at <= now))) or 0
    log_activity(db, "APPOINTMENT_CHECK_IN", user.id, target=patient.id, detail=f"{patient.mrn} · {'walk-in' if walk_in else 'booked'} · assigned to {doctor.staff_code or doctor.full_name}", request=request)
    return {"appointment": appointments_view(db, [appt])[0], "walk_in": walk_in, "ahead": ahead}


# ---------------------------------------------------------------- consents
@router.get("/consents")
def consents(_: Reception, db: Db, q: str = "", status: str = "", limit: int = 50, offset: int = 0) -> dict[str, Any]:
    stmt = select(Patient).where(Patient.is_active.__eq__(True))
    if q.strip():
        like = f"%{q.strip().lower()}%"
        stmt = stmt.where(or_(func.lower(Patient.first_name + " " + Patient.last_name).like(like), func.lower(Patient.mrn).like(like)))
    patients = list(db.scalars(stmt.order_by(Patient.last_name, Patient.first_name)))
    cons = _consents_by_patient(db, [p.id for p in patients])
    rows = [(p, consent_row(consent_state(cons[p.id]))) for p in patients]
    counts = {k: 0 for k in ("valid", "expiring", "expired", "outdated", "withdrawn", "missing")}
    for _, c in rows:
        counts[c["status"]] = counts.get(c["status"], 0) + 1
    order = {"missing": 0, "expired": 1, "outdated": 1, "withdrawn": 2, "expiring": 3, "valid": 4}
    if status:
        rows = [(p, c) for p, c in rows if c["status"] == status]
    rows.sort(key=lambda pc: (order.get(pc[1]["status"], 9), pc[1]["days_left"] if pc[1]["days_left"] is not None else 99999, pc[0].last_name))
    page = rows[max(0, offset): max(0, offset) + max(1, min(limit, 200))]
    return {"total": len(rows), "counts": counts, "items": [{"patient": {"id": p.id, "mrn": p.mrn, "name": f"{p.first_name} {p.last_name}", "dob": p.dob.isoformat()}, "consent": c} for p, c in page]}
