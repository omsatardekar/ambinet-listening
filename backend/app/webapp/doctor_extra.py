"""The rest of the doctor's workspace: dashboard and live queue, active visits, visit history, referrals, tasks and analytics.

Only reads and small writes of its own (referrals, tasks). Recording, transcription, the clinical summary and the SOAP note keep working through doctor.py exactly as before.
"""
from __future__ import annotations

import json
import re
from collections import Counter
from datetime import datetime, timedelta
from typing import Annotated, Any, Literal

from fastapi import APIRouter, Depends, HTTPException, Request
from pydantic import BaseModel, Field
from sqlalchemy import or_, select
from sqlalchemy.orm import Session

from . import permissions
from .auth import log_activity, require_role
from .db import get_session
from .doctor import OPEN, _my_patient, encounter_view
from .frontdesk import appointments_view, iso, problem, to_utc
from .models import Appointment, DoctorTask, Encounter, Patient, PatientDoctorAccess, Referral, User, utcnow

router = APIRouter(prefix="/api/doctor", tags=["doctor workspace"])
Doctor = Annotated[User, Depends(require_role("doctor"))]
Db = Annotated[Session, Depends(get_session)]

SPECIALTIES = ("Cardiology", "Dermatology", "Endocrinology", "ENT", "Gastroenterology", "General surgery", "Neurology", "Ophthalmology", "Orthopedics", "Physiotherapy", "Psychiatry",
               "Pulmonology", "Radiology", "Urology")
# Assumptions behind "time saved" (shown to the doctor on the analytics page, never hidden): writing a note by hand vs reading and signing a drafted one.
MANUAL_MINUTES_PER_NOTE = 12
REVIEW_MINUTES_PER_NOTE = 3
QUEUE_SIZE = 4


def _range(start: str, end: str) -> tuple[datetime, datetime]:
    try:
        s, e = to_utc(datetime.fromisoformat(start.replace("Z", "+00:00"))), to_utc(datetime.fromisoformat(end.replace("Z", "+00:00")))
    except ValueError:
        problem(422, "bad_range", "The time range is not valid.")
    if e <= s or e - s > timedelta(days=400):
        problem(422, "bad_range", "The time range is not valid.")
    return s, e


def _brief_patient(p: Patient | None) -> dict[str, Any] | None:
    return {"id": p.id, "mrn": p.mrn, "name": f"{p.first_name} {p.last_name}"} if p else None


# ---------------------------------------------------------------- referrals (defined first: the dashboard and tasks count them)
def _incoming(db: Session, doc: User):
    return select(Referral).where(Referral.from_doctor_id != doc.id, or_(Referral.to_doctor_id == doc.id,
                                                                         (Referral.to_doctor_id.is_(None)) & (Referral.to_specialty == (doc.specialty or "")) & (Referral.from_doctor_id != doc.id)))


def referral_view(db: Session, r: Referral, me: User) -> dict[str, Any]:
    p, a, b = db.get(Patient, r.patient_id), db.get(User, r.from_doctor_id), db.get(User, r.to_doctor_id) if r.to_doctor_id else None
    mine = r.from_doctor_id == me.id
    return {"id": r.id, "patient": _brief_patient(p), "from_doctor": {"id": r.from_doctor_id, "name": a.full_name if a else "Unknown", "specialty": a.specialty if a else None},
            "to_doctor": {"id": b.id, "name": b.full_name} if b else None, "to_specialty": r.to_specialty, "urgency": r.urgency, "reason": r.reason, "notes": r.notes, "status": r.status,
            "decision_note": r.decision_note, "created_at": iso(r.created_at), "decided_at": iso(r.decided_at), "completed_at": iso(r.completed_at), "direction": "sent" if mine else "received",
            "can_decide": (not mine) and r.status == "pending", "can_complete": r.status == "approved", "can_cancel": mine and r.status == "pending"}


class ReferralIn(BaseModel):
    patient_id: str
    to_specialty: str
    to_doctor_id: str | None = None
    urgency: Literal["routine", "urgent"] = "routine"
    reason: str = Field(min_length=3, max_length=300)
    notes: str | None = Field(default=None, max_length=2000)


class DecisionIn(BaseModel):
    decision: Literal["approve", "reject"]
    note: str = Field(default="", max_length=300)


@router.get("/referrals/options")
def referral_options(doc: Doctor, db: Db) -> dict[str, Any]:
    docs = db.scalars(select(User).where(User.role == "doctor", User.is_active.__eq__(True), User.id != doc.id).order_by(User.full_name))
    return {"specialties": SPECIALTIES, "doctors": [{"id": d.id, "name": d.full_name, "specialty": d.specialty} for d in docs]}


@router.get("/referrals")
def list_referrals(doc: Doctor, db: Db, box: Literal["sent", "received"] = "sent", status: str = "") -> list[dict[str, Any]]:
    stmt = select(Referral).where(Referral.from_doctor_id == doc.id) if box == "sent" else _incoming(db, doc)
    if status:
        stmt = stmt.where(Referral.status == status)
    rows = db.scalars(stmt.order_by(Referral.created_at.desc()).limit(200))
    return [referral_view(db, r, doc) for r in rows]


@router.post("/referrals", status_code=201)
def create_referral(body: ReferralIn, request: Request, doc: Doctor, db: Db) -> dict[str, Any]:
    permissions.require(db, doc, "referrals.create")
    p = _my_patient(db, doc, body.patient_id)
    if body.to_specialty not in SPECIALTIES:
        problem(422, "bad_specialty", "Choose a specialty from the list.")
    target = None
    if body.to_doctor_id:
        target = db.get(User, body.to_doctor_id)
        if target is None or target.role != "doctor" or not target.is_active or target.id == doc.id:
            problem(422, "bad_doctor", "Choose another active doctor.")
    r = Referral(patient_id=p.id, from_doctor_id=doc.id, to_doctor_id=target.id if target else None, to_specialty=body.to_specialty, urgency=body.urgency, reason=body.reason.strip(),
                 notes=(body.notes or "").strip() or None)
    db.add(r)
    db.commit()
    log_activity(db, "REFERRAL_CREATED", doc.id, target=p.id, detail=f"{p.mrn} · {body.to_specialty}", request=request)
    return referral_view(db, r, doc)


def _referral(db: Session, rid: str, doc: User) -> Referral:
    r = db.get(Referral, rid)
    visible = r is not None and (r.from_doctor_id == doc.id or r.to_doctor_id == doc.id or (r.to_doctor_id is None and r.to_specialty == (doc.specialty or "")))
    if not visible:
        raise HTTPException(404, "Referral not found.")
    return r


@router.post("/referrals/{rid}/decide")
def decide_referral(rid: str, body: DecisionIn, request: Request, doc: Doctor, db: Db) -> dict[str, Any]:
    r = _referral(db, rid, doc)
    if r.from_doctor_id == doc.id:
        problem(403, "own_referral", "A referral is answered by the doctor it was sent to.")
    if r.status != "pending":
        problem(409, "already_decided", "This referral was already answered.")
    r.status = "approved" if body.decision == "approve" else "rejected"
    r.decision_note, r.decided_by, r.decided_at = body.note.strip() or None, doc.id, utcnow()
    if r.status == "approved" and db.scalar(select(PatientDoctorAccess.id).where(PatientDoctorAccess.patient_id == r.patient_id, PatientDoctorAccess.doctor_id == doc.id)) is None:
        db.add(PatientDoctorAccess(patient_id=r.patient_id, doctor_id=doc.id, access_type="shared", created_by=doc.id))      # the receiving doctor can now open the patient (shared access)
    r.to_doctor_id = r.to_doctor_id or doc.id
    db.commit()
    log_activity(db, "REFERRAL_APPROVED" if r.status == "approved" else "REFERRAL_REJECTED", doc.id, target=r.patient_id, detail=r.to_specialty, request=request)
    return referral_view(db, r, doc)


@router.post("/referrals/{rid}/complete")
def complete_referral(rid: str, request: Request, doc: Doctor, db: Db) -> dict[str, Any]:
    r = _referral(db, rid, doc)
    if r.status != "approved":
        problem(409, "not_approved", "Only an approved referral can be completed.")
    r.status, r.completed_at = "completed", utcnow()
    db.commit()
    log_activity(db, "REFERRAL_COMPLETED", doc.id, target=r.patient_id, detail=r.to_specialty, request=request)
    return referral_view(db, r, doc)


@router.post("/referrals/{rid}/cancel")
def cancel_referral(rid: str, request: Request, doc: Doctor, db: Db) -> dict[str, Any]:
    r = _referral(db, rid, doc)
    if r.from_doctor_id != doc.id or r.status != "pending":
        problem(409, "cannot_cancel", "Only your own pending referral can be cancelled.")
    r.status = "cancelled"
    db.commit()
    log_activity(db, "REFERRAL_CANCELLED", doc.id, target=r.patient_id, detail=r.to_specialty, request=request)
    return referral_view(db, r, doc)


# ---------------------------------------------------------------- tasks
class TaskIn(BaseModel):
    title: str = Field(min_length=2, max_length=160)
    kind: Literal["callback", "followup", "custom"] = "custom"
    patient_id: str | None = None
    due_at: datetime | None = None


def _tasks(db: Session, doc: User) -> list[dict[str, Any]]:
    """Open to-dos: the ones worked out from visits and referrals first, then the ones the doctor wrote down."""
    out: list[dict[str, Any]] = []
    for e in db.scalars(select(Encounter).where(Encounter.doctor_id == doc.id, Encounter.status.in_(OPEN)).order_by(Encounter.updated_at.desc())):
        p = db.get(Patient, e.patient_id)
        if e.status == "review":
            out.append({"id": f"enc-{e.id}", "kind": "review_soap", "title": "Review and sign the SOAP note", "patient": _brief_patient(p), "link": f"/doctor/visit/{e.id}", "due_at": None, "priority": "high", "auto": True})
        else:
            out.append({"id": f"enc-{e.id}", "kind": "active_encounter", "title": "Finish the open visit", "patient": _brief_patient(p), "link": f"/doctor/visit/{e.id}", "due_at": None, "priority": "normal", "auto": True})
    for r in db.scalars(_incoming(db, doc).where(Referral.status == "pending")):
        out.append({"id": f"ref-{r.id}", "kind": "referral_reply", "title": f"Answer the {r.to_specialty.lower()} referral", "patient": _brief_patient(db.get(Patient, r.patient_id)), "link": "/doctor/referrals?box=received",
                    "due_at": None, "priority": "high" if r.urgency == "urgent" else "normal", "auto": True})
    for r in db.scalars(select(Referral).where(Referral.from_doctor_id == doc.id, Referral.status == "approved")):
        out.append({"id": f"fol-{r.id}", "kind": "referral_followup", "title": f"Follow up the {r.to_specialty.lower()} referral", "patient": _brief_patient(db.get(Patient, r.patient_id)), "link": "/doctor/referrals",
                    "due_at": None, "priority": "normal", "auto": True})
    mine = db.scalars(select(DoctorTask).where(DoctorTask.doctor_id == doc.id, DoctorTask.status == "open").order_by(DoctorTask.created_at))
    for t in sorted(mine, key=lambda t: (t.due_at is None, t.due_at or t.created_at, t.created_at)):      # soonest due first, undated last (sorted here: SQL Server cannot order by "IS NULL")
        out.append({"id": t.id, "kind": t.kind, "title": t.title, "patient": _brief_patient(db.get(Patient, t.patient_id)) if t.patient_id else None, "link": f"/doctor/patients/{t.patient_id}" if t.patient_id else None,
                    "due_at": iso(t.due_at), "priority": "high" if t.due_at and t.due_at < utcnow() else "normal", "auto": False})
    return out


@router.get("/tasks")
def list_tasks(doc: Doctor, db: Db) -> list[dict[str, Any]]:
    return _tasks(db, doc)


@router.post("/tasks", status_code=201)
def create_task(body: TaskIn, doc: Doctor, db: Db) -> dict[str, Any]:
    if body.patient_id:
        _my_patient(db, doc, body.patient_id)
    t = DoctorTask(doctor_id=doc.id, title=body.title.strip(), kind=body.kind, patient_id=body.patient_id, due_at=to_utc(body.due_at) if body.due_at else None)
    db.add(t)
    db.commit()
    return next(x for x in _tasks(db, doc) if x["id"] == t.id)


def _own_task(db: Session, tid: str, doc: User) -> DoctorTask:
    t = db.get(DoctorTask, tid)
    if t is None or t.doctor_id != doc.id:
        raise HTTPException(404, "Task not found.")
    return t


@router.post("/tasks/{tid}/done")
def finish_task(tid: str, doc: Doctor, db: Db) -> dict[str, bool]:
    t = _own_task(db, tid, doc)
    t.status, t.done_at = "done", utcnow()
    db.commit()
    return {"done": True}


@router.delete("/tasks/{tid}")
def delete_task(tid: str, doc: Doctor, db: Db) -> dict[str, bool]:
    db.delete(_own_task(db, tid, doc))
    db.commit()
    return {"deleted": True}


# ---------------------------------------------------------------- counts, active visits
@router.get("/counts")
def counts(doc: Doctor, db: Db) -> dict[str, int]:
    """Small numbers for the menu badges."""
    encs = list(db.scalars(select(Encounter.status).where(Encounter.doctor_id == doc.id, Encounter.status.in_(OPEN))))
    pending = len(list(db.scalars(_incoming(db, doc).where(Referral.status == "pending"))))
    return {"review": encs.count("review"), "active": len(encs) - encs.count("review"), "referrals": pending, "tasks": len(_tasks(db, doc))}


@router.get("/active")
def active(doc: Doctor, db: Db) -> list[dict[str, Any]]:
    rows = db.scalars(select(Encounter).where(Encounter.doctor_id == doc.id, Encounter.status.in_(OPEN)).order_by(Encounter.started_at.desc()))
    return [encounter_view(db, e) for e in rows]


# ---------------------------------------------------------------- dashboard
def _queue_order(a: Appointment) -> tuple[int, datetime]:
    if a.status == "in_room":
        return (0, a.checked_in_at or a.scheduled_at)
    if a.status == "checked_in":
        return (1, a.checked_in_at or a.scheduled_at)
    return (2, a.scheduled_at)


@router.get("/dashboard")
def dashboard(doc: Doctor, db: Db, start: str, end: str) -> dict[str, Any]:
    s, e = _range(start, end)
    day = list(db.scalars(select(Appointment).where(Appointment.doctor_id == doc.id, Appointment.scheduled_at >= s, Appointment.scheduled_at < e,
                                                    Appointment.status.in_(("scheduled", "checked_in", "in_room", "completed")))))
    waiting = [a for a in day if a.status == "checked_in"]
    queue_all = sorted([a for a in day if a.status != "completed"], key=_queue_order)
    queue = queue_all[:QUEUE_SIZE]               # whoever is done drops out and the rest move up on the next refresh
    views = appointments_view(db, queue)
    encs = {x.appointment_id: x for x in db.scalars(select(Encounter).where(Encounter.appointment_id.in_([a.id for a in queue]), Encounter.status != "cancelled"))} if queue else {}
    now = utcnow()
    for i, v in enumerate(views):
        a = next(x for x in queue if x.id == v["id"])
        en = encs.get(a.id)
        v["encounter"] = {"id": en.id, "status": en.status} if en else None
        v["position"] = i
        v["wait_min"] = int((now - a.checked_in_at).total_seconds() // 60) if a.status == "checked_in" and a.checked_in_at else None
    open_encs = list(db.scalars(select(Encounter.status).where(Encounter.doctor_id == doc.id, Encounter.status.in_(OPEN))))
    tasks = _tasks(db, doc)
    incoming = list(db.scalars(_incoming(db, doc).where(Referral.status == "pending")))
    sent_pending = len(list(db.scalars(select(Referral.id).where(Referral.from_doctor_id == doc.id, Referral.status == "pending"))))
    return {
        "kpis": {"appointments": len(day), "completed": sum(a.status == "completed" for a in day), "waiting": len(waiting), "active": len(open_encs) - open_encs.count("review"),
                 "pending_review": open_encs.count("review"), "referrals_incoming": len(incoming), "referrals_sent_pending": sent_pending, "tasks": len(tasks)},
        "queue": views, "queue_more": max(0, len(queue_all) - QUEUE_SIZE), "tasks": tasks[:5],
        "referrals": [referral_view(db, r, doc) for r in incoming[:3]],
    }


# ---------------------------------------------------------------- visit history
@router.get("/history")
def history(doc: Doctor, db: Db, start: str = "", end: str = "", q: str = "", status: str = "") -> list[dict[str, Any]]:
    stmt = select(Encounter).where(Encounter.doctor_id == doc.id, Encounter.status != "cancelled", Encounter.status != "in_progress")
    if start and end:
        s, e = _range(start, end)
        stmt = stmt.where(Encounter.started_at >= s, Encounter.started_at < e)
    if status in ("signed", "review", "processing"):
        stmt = stmt.where(Encounter.status == status)
    rows = list(db.scalars(stmt.order_by(Encounter.started_at.desc()).limit(300)))
    out = [encounter_view(db, e) for e in rows]
    tokens = [t.lower() for t in re.split(r"[\s,]+", q.strip()) if t]
    if tokens:
        out = [r for r in out if r["patient"] and all(t in f"{r['patient']['name']} {r['patient']['mrn']} {r['chief_complaint'] or ''} {r['reason']}".lower() for t in tokens)]
    return out


# ---------------------------------------------------------------- analytics
@router.get("/analytics")
def analytics(doc: Doctor, db: Db, start: str, end: str, tz: int = 0) -> dict[str, Any]:
    """Numbers for a period. ``tz`` is the browser's offset from UTC in minutes, so days are counted in the doctor's own time."""
    s, e = _range(start, end)
    rows = list(db.scalars(select(Encounter).where(Encounter.doctor_id == doc.id, Encounter.started_at >= s, Encounter.started_at < e, Encounter.status.in_(("signed", "review", "processing")))))
    signed = [r for r in rows if r.status == "signed"]
    notes = [r for r in rows if r.note_json]
    durations = [r.duration_s for r in rows if r.duration_s]
    offset = timedelta(minutes=max(-840, min(840, tz)))
    per_day: Counter[str] = Counter((r.started_at + offset).date().isoformat() for r in rows)
    days, d = [], (s + offset).date()
    while d <= (e + offset - timedelta(seconds=1)).date() and len(days) < 400:
        days.append({"date": d.isoformat(), "count": per_day.get(d.isoformat(), 0)})
        d += timedelta(days=1)
    appts = list(db.scalars(select(Appointment).where(Appointment.doctor_id == doc.id, Appointment.scheduled_at >= s, Appointment.scheduled_at < e)))
    saved_h = round(len(signed) * (MANUAL_MINUTES_PER_NOTE - REVIEW_MINUTES_PER_NOTE) / 60, 1)
    return {
        "patients_seen": len({r.patient_id for r in rows}), "encounters": len(rows), "notes_generated": len(notes), "notes_signed": len(signed), "notes_waiting": len([r for r in rows if r.status == "review"]),
        "avg_encounter_min": round(sum(durations) / len(durations) / 60, 1) if durations else None, "recorded_hours": round(sum(durations) / 3600, 1),
        "hours_saved": saved_h, "edited_notes": len([r for r in signed if r.note_edits]), "no_shows": len([a for a in appts if a.status == "no_show"]),
        "per_day": days, "assumption": {"manual_min": MANUAL_MINUTES_PER_NOTE, "review_min": REVIEW_MINUTES_PER_NOTE},
    }
