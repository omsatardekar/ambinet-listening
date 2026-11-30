"""Doctor module: today's patients, the chart, visits (encounters), and review and signature of the SOAP note.

The recording, transcript, clinical summary and SOAP generation are the existing pipeline: it is not changed. This module only links what it
produces to a patient and a visit, keeps each visit's files in the patient's own storage folder (archive.py), and locks the note when it is signed.
Only doctors can use these routes; a doctor sees their own patients and visits.
"""
from __future__ import annotations

import hashlib
import json
import logging
import re
import time
from datetime import datetime, timedelta, timezone
from typing import Annotated, Any, Literal

from fastapi import APIRouter, BackgroundTasks, Depends, HTTPException, Request
from fastapi.responses import FileResponse, Response
from pydantic import BaseModel, Field
from sqlalchemy import or_, select
from sqlalchemy.orm import Session

from . import archive, permissions, runtime, suggest
from soap_generation import render as soap_render
from .auth import log_activity, log_once, require_role
from .db import get_engine, get_session
from .frontdesk import _consents_by_patient, age_of, appointments_view, briefs, consent_state, insurance_state, iso, problem, to_utc
from .models import Appointment, Encounter, Patient, PatientDoctorAccess, User, utcnow

logger = logging.getLogger("ambient_demo.webapp.doctor")
router = APIRouter(prefix="/api/doctor", tags=["doctor"])
Doctor = Annotated[User, Depends(require_role("doctor"))]
Db = Annotated[Session, Depends(get_session)]
OPEN = ("in_progress", "processing", "review")
JOB_DONE = ("completed", "completed_with_warnings")


def session_factory() -> Session:
    """A fresh session for background work (tests replace this)."""
    return Session(get_engine(), expire_on_commit=False)


# ---------------------------------------------------------------- input
class StartIn(BaseModel):
    appointment_id: str | None = None
    patient_id: str | None = None
    reason: str = Field(default="", max_length=200)


class RunIn(BaseModel):
    run_id: str = Field(min_length=8, max_length=40)
    source: Literal["ambient", "upload"]
    local_recording_id: str | None = Field(default=None, max_length=40, pattern=r"^\d{8}-\d{6}-[a-f0-9]{6}$")


class JobIn(BaseModel):
    job_id: str = Field(min_length=8, max_length=40)


class SignIn(BaseModel):
    confirm: bool
    comments: str = Field(default="", max_length=4000)


class Change(BaseModel):
    path: str = Field(min_length=3, max_length=120, pattern=r"^[a-z_]+(\.[A-Za-z_0-9]+)*$")
    value: str = Field(max_length=3000)


class NoteChangesIn(BaseModel):
    changes: list[Change] = Field(min_length=1, max_length=150)


class CommentsIn(BaseModel):
    comments: str = Field(default="", max_length=4000)


# ---------------------------------------------------------------- lookups and views
def _my_patient(db: Session, doc: User, patient_id: str) -> Patient:
    p = db.get(Patient, patient_id)
    if p is None or not p.is_active:
        raise HTTPException(404, "Patient not found.")
    if db.scalar(select(PatientDoctorAccess.id).where(PatientDoctorAccess.patient_id == p.id, PatientDoctorAccess.doctor_id == doc.id)) is None:
        problem(403, "no_access", "This patient is not on your list.")
    return p


def _encounter(db: Session, doc: User, encounter_id: str, *, write: bool = False) -> Encounter:
    enc = db.get(Encounter, encounter_id)
    if enc is None:
        raise HTTPException(404, "Visit not found.")
    if enc.doctor_id != doc.id:
        # another doctor of the same patient may read a signed note, never change anything
        readable = not write and enc.status == "signed" and db.scalar(select(PatientDoctorAccess.id).where(PatientDoctorAccess.patient_id == enc.patient_id, PatientDoctorAccess.doctor_id == doc.id)) is not None
        if not readable:
            raise HTTPException(404, "Visit not found.")
    elif write and enc.status == "signed":
        problem(409, "already_signed", "This note is signed and can no longer be changed.")
    elif write and enc.status == "cancelled":
        problem(409, "cancelled", "This visit was cancelled.")
    return enc


def _note(enc: Encounter) -> dict[str, Any] | None:
    return json.loads(enc.note_json) if enc.note_json else None


def _run_view(enc: Encounter) -> dict[str, Any] | None:
    if not enc.run_id or runtime.progress is None:
        return None
    s = runtime.progress.status(enc.run_id)
    if s is None:
        return {"status": "unknown", "percent": 0, "message": "", "stage": None}
    return {"status": s["status"], "percent": s.get("percent", 0), "message": s.get("operation") or s.get("message") or "", "stage": s.get("current_stage")}


def _audio_file(enc: Encounter):
    """The recording on this computer, or None (it may only exist in cloud storage)."""
    mirrored = archive.local_folder(enc) / "audio.wav" if (runtime.local_dir / enc.id).exists() else None
    if mirrored is not None and mirrored.exists():
        return mirrored
    clip = runtime.voice.audio_path(enc.local_recording_id) if (runtime.voice is not None and enc.local_recording_id) else None
    return clip if clip is not None and clip.exists() else None


def encounter_view(db: Session, enc: Encounter, *, full: bool = False) -> dict[str, Any]:
    p = db.get(Patient, enc.patient_id)
    d = db.get(User, enc.doctor_id)
    out = {
        "id": enc.id, "status": enc.status, "reason": enc.reason, "source": enc.source, "started_at": iso(enc.started_at), "signed_at": iso(enc.signed_at),
        "appointment_id": enc.appointment_id, "doctor": {"id": enc.doctor_id, "name": d.full_name if d else "Unknown"},
        "patient": {"id": p.id, "mrn": p.mrn, "name": f"{p.first_name} {p.last_name}", "age": age_of(p.dob), "sex": p.sex, "dob": p.dob.isoformat()} if p else None,
        "chief_complaint": enc.chief_complaint, "assessment_summary": enc.assessment_summary, "local_recording_id": enc.local_recording_id,
        "run_id": enc.run_id, "recording_no": enc.recording_no, "extraction_job_id": enc.extraction_job_id, "soap_job_id": enc.soap_job_id,
        "has_audio": _audio_file(enc) is not None or (enc.archive_status == "ok" and bool(enc.recording_no)), "has_note": bool(enc.note_json), "edited": bool(enc.note_edits), "duration_s": enc.duration_s, "has_summary": bool(enc.extraction_job_id), "has_transcript": bool(enc.recording_no), "archive": {"status": enc.archive_status, "note": enc.archive_note, "container": enc.archive_container, "folder": enc.archive_prefix},
    }
    if full:
        out["run"] = _run_view(enc)
        out["note"] = _note(enc)
        out["clinician_comments"] = enc.clinician_comments or ""
        out["edits"] = json.loads(enc.note_edits) if enc.note_edits else []
        out["note_sha256"] = enc.note_sha256
        out["signed_by"] = (db.get(User, enc.signed_by).full_name if enc.signed_by and db.get(User, enc.signed_by) else None)
    return out


def conversation_seconds(result: dict[str, Any] | None) -> int | None:
    """How long the recorded conversation was: the end of its last spoken line."""
    ends = [u.get("end_seconds") for u in (result or {}).get("utterances") or [] if isinstance(u, dict) and isinstance(u.get("end_seconds"), (int, float))]
    return int(max(ends)) if ends else None


def _sync_run(db: Session, enc: Encounter) -> None:
    """Pick up the pipeline's progress: remember the conversation number when the transcript is ready; free the visit again if the run failed."""
    if not enc.run_id or enc.status != "processing" or runtime.progress is None:
        return
    s = runtime.progress.status(enc.run_id)
    if s is None:
        return
    if s["status"] == "failed":
        enc.status, enc.run_id, enc.recording_no = "in_progress", None, None
        db.commit()
        log_activity(db, "RECORDING_FAILED", enc.doctor_id, target=enc.patient_id, detail=f"visit {enc.id[:8]} · the transcript could not be produced")
    elif s["status"] == "completed" and not enc.recording_no:
        result = runtime.progress.result(enc.run_id) or {}
        enc.recording_no = str(result.get("encounter_id") or "") or None
        enc.duration_s = conversation_seconds(result) or enc.duration_s
        db.commit()


_restore_tried: dict[str, float] = {}


def _restore_summary(db: Session, enc: Encounter) -> None:
    """A visit processed on ANOTHER computer has its clinical summary only in Azure Storage (the job files live in that computer's extraction_data folder, which is not shared).
    Rebuild the job here from the saved document so the summary opens everywhere. Read only towards storage; tried again at most once a minute."""
    job_id = enc.extraction_job_id
    if not job_id or runtime.extraction is None or time.monotonic() - _restore_tried.get(enc.id, -1e9) < 60:
        return
    store = runtime.extraction.store
    if store.load(job_id) is not None:
        return
    _restore_tried[enc.id] = time.monotonic()
    p = db.get(Patient, enc.patient_id)
    doc = archive.clinical_summary(enc, p.mrn if p else "")
    if doc is None:
        return
    when = str(doc.get("saved_at") or iso(enc.updated_at) or "")
    job = {"job_id": job_id, "encounter_ref": enc.recording_no, "run_id": enc.run_id, "encounter_id": str(doc.get("encounter_id") or enc.recording_no or ""), "status": "completed_with_warnings" if doc.get("warnings") else "completed",
           "stage_message": "Restored from storage. Draft for clinician review.", "created_at": when, "started_at": when, "finished_at": when, "warnings": doc.get("warnings") or [], "error": None,
           "source": doc.get("source"), "saved_to": {"container": archive_container_for_summary(), "blob_name": "restored"},
           "events": [{"sequence": 1, "status": "completed", "message": "Restored from storage", "timestamp": when}]}
    try:
        store.save(job)
        store.write(job_id, "extraction_raw.json", doc["extraction"])
        store.write(job_id, "metadata.json", doc.get("metadata") or {})
        if isinstance(doc.get("evidence"), dict):
            store.write(job_id, "evidence.json", doc["evidence"])
    except Exception:                                                                   # noqa: BLE001  (the page then shows "not available" as before)
        logger.exception("Could not restore the clinical summary of a visit")
        _restore_tried[enc.id] = time.monotonic()


def archive_container_for_summary() -> str:
    from clinical_extraction import blob_sink
    return blob_sink.container_name()


def _background_archive(encounter_id: str, what: str) -> None:
    """Copy the visit's files into the patient's folder in storage. Runs after the response so the doctor never waits for it."""
    try:
        with session_factory() as db:
            enc = db.get(Encounter, encounter_id)
            if enc is None:
                return
            p, d = db.get(Patient, enc.patient_id), db.get(User, enc.doctor_id)
            if p is None:
                return
            arch = archive.Archive(enc, p.mrn)
            if what in ("transcript", "all") and enc.run_id and runtime.progress is not None:
                result = runtime.progress.result(enc.run_id)
                if result:
                    arch.put("final_transcript.json", result)
                arch.copy_audio()
            if what in ("extraction", "all") and enc.extraction_job_id and runtime.extraction is not None:
                store = runtime.extraction.store
                arch.put("clinical_summary.json", {"extraction": store.read(enc.extraction_job_id, "extraction_raw.json"), "metadata": store.read(enc.extraction_job_id, "metadata.json")})
            if what in ("note", "all") and enc.note_json:
                note = json.loads(enc.note_json)
                arch.put("soap_note.json", {"note": note.get("note"), "review": note.get("review")})
                arch.put("soap_note.md", note.get("markdown") or "")
                if enc.note_edits:
                    arch.put("note_edits.json", json.loads(enc.note_edits))
                    original = runtime.soap.store.read(enc.soap_job_id, "note.json") if (runtime.soap is not None and enc.soap_job_id) else None
                    if original:
                        arch.put("soap_note_ai.json", original)        # what the model wrote, kept next to the doctor's version
            if what in ("signed", "all") and enc.status == "signed":
                arch.put("signed_record.json", {"encounter_id": enc.id, "patient_mrn": p.mrn, "signed_by": d.full_name if d else None, "signed_at": iso(enc.signed_at),
                                                "note_sha256": enc.note_sha256, "clinician_comments": enc.clinician_comments or "", "edits": json.loads(enc.note_edits) if enc.note_edits else [], "note": json.loads(enc.note_json or "{}").get("note")})
            archive.save_manifest(arch, d.full_name if d else "")
            db.commit()
    except Exception:
        logger.exception("Could not archive the visit's files")


# ---------------------------------------------------------------- today
@router.get("/today")
def today(doc: Doctor, db: Db, start: str, end: str) -> dict[str, Any]:
    try:
        s, e = to_utc(datetime.fromisoformat(start.replace("Z", "+00:00"))), to_utc(datetime.fromisoformat(end.replace("Z", "+00:00")))
    except ValueError:
        problem(422, "bad_range", "The time range is not valid.")
    if e - s > timedelta(days=32) or e <= s:
        problem(422, "bad_range", "The time range is not valid.")
    appts = list(db.scalars(select(Appointment).where(Appointment.doctor_id == doc.id, Appointment.scheduled_at >= s, Appointment.scheduled_at < e,
                                                      Appointment.status.in_(("scheduled", "checked_in", "in_room", "completed"))).order_by(Appointment.scheduled_at)))
    views = appointments_view(db, appts)
    encs: dict[str, Encounter] = {}
    if appts:
        for en in db.scalars(select(Encounter).where(Encounter.appointment_id.in_([a.id for a in appts]), Encounter.status != "cancelled").order_by(Encounter.started_at)):
            encs[en.appointment_id or ""] = en
    for v in views:
        en = encs.get(v["id"])
        v["encounter"] = {"id": en.id, "status": en.status} if en else None
    to_sign = db.scalars(select(Encounter).where(Encounter.doctor_id == doc.id, Encounter.status == "review").order_by(Encounter.updated_at.desc()))
    notes = [encounter_view(db, en) for en in to_sign]
    return {"appointments": views, "notes_to_sign": notes,
            "stats": {"patients": len(views), "waiting": sum(v["status"] == "checked_in" for v in views), "in_room": sum(v["status"] == "in_room" for v in views), "notes_to_sign": len(notes)}}


@router.get("/notes-to-sign")
def notes_to_sign(doc: Doctor, db: Db) -> list[dict[str, Any]]:
    rows = db.scalars(select(Encounter).where(Encounter.doctor_id == doc.id, Encounter.status.in_(("review", "processing", "in_progress"))).order_by(Encounter.updated_at.desc()))
    return [encounter_view(db, en) for en in rows]


# ---------------------------------------------------------------- patients and the chart
@router.get("/patients")
def my_patients(doc: Doctor, db: Db, q: str = "", limit: int = 50) -> list[dict[str, Any]]:
    limit = max(1, min(limit, 100))
    stmt = select(Patient).join(PatientDoctorAccess, PatientDoctorAccess.patient_id == Patient.id).where(PatientDoctorAccess.doctor_id == doc.id, Patient.is_active.__eq__(True))
    for t in [t for t in re.split(r"[\s,]+", q.strip()) if t]:
        like = f"%{t}%"
        stmt = stmt.where(or_(Patient.first_name.ilike(like), Patient.last_name.ilike(like), Patient.mrn.ilike(like)))
    patients = list(db.scalars(stmt.order_by(Patient.last_name, Patient.first_name).limit(limit)))
    rows = briefs(db, patients)
    last: dict[str, Encounter] = {}
    if patients:
        for en in db.scalars(select(Encounter).where(Encounter.patient_id.in_([p.id for p in patients]), Encounter.status == "signed").order_by(Encounter.signed_at)):
            last[en.patient_id] = en
    for r in rows:
        en = last.get(r["id"])
        r["last_visit"] = {"signed_at": iso(en.signed_at), "chief_complaint": en.chief_complaint} if en else None
    return rows


@router.get("/patients/{patient_id}")
def chart(patient_id: str, request: Request, doc: Doctor, db: Db) -> dict[str, Any]:
    permissions.require(db, doc, "patients.view")
    p = _my_patient(db, doc, patient_id)
    access = db.scalar(select(PatientDoctorAccess).where(PatientDoctorAccess.patient_id == p.id, PatientDoctorAccess.doctor_id == doc.id))
    consents = _consents_by_patient(db, [p.id])[p.id]
    signed = list(db.scalars(select(Encounter).where(Encounter.patient_id == p.id, Encounter.status == "signed").order_by(Encounter.signed_at.desc())))
    limited = access is not None and access.access_type == "shared"
    mine = [e for e in signed if e.doctor_id == doc.id]
    history = signed if not limited else mine + [e for e in signed if e.doctor_id != doc.id][:2]    # a doctor with shared access sees their own visits and the last two others
    history.sort(key=lambda e: e.signed_at or utcnow(), reverse=True)
    open_enc = db.scalar(select(Encounter).where(Encounter.patient_id == p.id, Encounter.doctor_id == doc.id, Encounter.status.in_(OPEN)).order_by(Encounter.started_at.desc()))
    upcoming = list(db.scalars(select(Appointment).where(Appointment.patient_id == p.id, Appointment.doctor_id == doc.id, Appointment.status.in_(("scheduled", "checked_in", "in_room")),
                                                         Appointment.scheduled_at >= utcnow() - timedelta(hours=12)).order_by(Appointment.scheduled_at)))
    log_activity(db, "CHART_VIEWED", doc.id, target=p.id, detail=p.mrn, request=request)
    primary = db.get(User, p.primary_doctor_id) if p.primary_doctor_id else None
    return {
        "id": p.id, "mrn": p.mrn, "name": f"{p.first_name} {p.last_name}", "first_name": p.first_name, "last_name": p.last_name, "dob": p.dob.isoformat(), "age": age_of(p.dob), "sex": p.sex,
        "phone": p.phone, "email": p.email, "address_line": p.address_line, "zip_code": p.zip_code, "emergency_name": p.emergency_name, "emergency_phone": p.emergency_phone,
        "city": p.city, "state": p.state, "insurance_provider": p.insurance_provider, "insurance": insurance_state(p), "consent": consent_state(consents),
        "primary_doctor": primary.full_name if primary else None, "access_type": access.access_type if access else None, "is_demo": p.is_demo,
        "open_encounter": encounter_view(db, open_enc) if open_enc else None, "upcoming": appointments_view(db, upcoming),
        "history": [{**encounter_view(db, e), "mine": e.doctor_id == doc.id} for e in history], "history_limited": limited,
    }


# ---------------------------------------------------------------- visits
@router.post("/encounters", status_code=201)
def start_encounter(body: StartIn, request: Request, doc: Doctor, db: Db) -> dict[str, Any]:
    permissions.require(db, doc, "encounters.create")
    appt: Appointment | None = None
    if body.appointment_id:
        appt = db.get(Appointment, body.appointment_id)
        if appt is None or appt.doctor_id != doc.id:
            raise HTTPException(404, "Appointment not found.")
        patient_id = appt.patient_id
    elif body.patient_id:
        patient_id = body.patient_id
    else:
        problem(422, "missing_target", "Choose an appointment or a patient.")
    p = _my_patient(db, doc, patient_id)
    existing = db.scalar(select(Encounter).where(Encounter.patient_id == p.id, Encounter.doctor_id == doc.id, Encounter.status.in_(OPEN)).order_by(Encounter.started_at.desc()))
    if existing is not None:
        return encounter_view(db, existing)            # opening the same patient again continues the same visit
    if appt is not None and appt.status in ("completed", "cancelled", "no_show"):
        problem(409, "appointment_closed", "That appointment is already closed.")
    if appt is not None and appt.status == "scheduled":
        problem(409, "not_checked_in", "The patient has not been checked in at the front desk yet.")
    state = consent_state(_consents_by_patient(db, [p.id])[p.id])
    if state["status"] != "valid":
        log_activity(db, "RECORDING_BLOCKED_NO_CONSENT", doc.id, target=p.id, detail=f"{p.mrn} · consent {state['status']}", request=request)
        problem(409, "consent_required", "This patient has no valid recording consent. Ask the front desk to collect it before recording.", consent=state["status"])
    enc = Encounter(patient_id=p.id, doctor_id=doc.id, appointment_id=appt.id if appt else None, reason=(body.reason or (appt.reason if appt else "")).strip())
    db.add(enc)
    if appt is not None:
        appt.status = "in_room"
    db.commit()
    log_activity(db, "ENCOUNTER_STARTED", doc.id, target=p.id, detail=f"{p.mrn} · visit {enc.id[:8]}", request=request)
    return encounter_view(db, enc)


@router.get("/encounters/{encounter_id}")
def get_encounter(encounter_id: str, request: Request, doc: Doctor, db: Db) -> dict[str, Any]:
    enc = _encounter(db, doc, encounter_id)
    _sync_run(db, enc)
    _restore_summary(db, enc)
    if enc.note_json and enc.status in ("review", "signed"):
        p = db.get(Patient, enc.patient_id)
        log_once(db, "NOTE_VIEWED", doc.id, enc.patient_id, f"{p.mrn if p else ''} · visit {enc.id[:8]} · SOAP note", request)
    return encounter_view(db, enc, full=True)


@router.get("/encounters/{encounter_id}/transcript")
def get_transcript(encounter_id: str, request: Request, doc: Doctor, db: Db) -> dict[str, Any]:
    enc = _encounter(db, doc, encounter_id)
    result = runtime.progress.result(enc.run_id) if (enc.run_id and runtime.progress is not None) else None
    if result is None:
        local = runtime.local_dir / enc.id / "final_transcript.json"
        if local.exists():
            result = json.loads(local.read_text(encoding="utf-8"))
    p = db.get(Patient, enc.patient_id)
    if result is None and enc.recording_no:                       # processed on another computer: read it back from Azure Storage and keep a local copy
        result = archive.final_transcript(enc, p.mrn if p else "")
        if result is not None:
            try:
                archive.local_folder(enc).joinpath("final_transcript.json").write_text(json.dumps(result, ensure_ascii=False), encoding="utf-8")
            except OSError:
                logger.warning("Could not keep a local copy of a transcript read from storage")
    if result is None:
        problem(404, "no_transcript", "There is no transcript for this visit yet.")
    log_once(db, "TRANSCRIPT_VIEWED", doc.id, enc.patient_id, f"{p.mrn if p else ''} · visit {enc.id[:8]} · transcript", request)
    return result


@router.get("/encounters/{encounter_id}/audio")
def get_audio(encounter_id: str, request: Request, doc: Doctor, db: Db):
    """Play the recording of a visit (when the role is allowed to and the file is on this computer)."""
    permissions.require(db, doc, "audio.view")
    enc = _encounter(db, doc, encounter_id)
    p = db.get(Patient, enc.patient_id)
    f = _audio_file(enc) or (archive.fetch_audio(enc, p.mrn if p else "") if enc.recording_no else None)       # processed on another computer: download it from storage once
    if f is None:
        problem(404, "no_audio", "The recording is not available on this computer.")
    log_once(db, "AUDIO_PLAYED", doc.id, enc.patient_id, f"{p.mrn if p else ''} · visit {enc.id[:8]} · recording", request)
    return FileResponse(f, media_type="audio/wav")


@router.get("/encounters/{encounter_id}/export")
def export_note(encounter_id: str, request: Request, doc: Doctor, db: Db):
    """Download the note as a Markdown file."""
    permissions.require(db, doc, "notes.export")
    enc = _encounter(db, doc, encounter_id)
    if not enc.note_json:
        problem(404, "no_note", "There is no note to export yet.")
    p = db.get(Patient, enc.patient_id)
    body = json.loads(enc.note_json).get("markdown") or ""
    if enc.clinician_comments:
        body += f"\n\n## Clinician comments\n\n{enc.clinician_comments}\n"
    signer = db.get(User, enc.signed_by) if enc.signed_by else None
    footer = f"\n\n---\nSigned by {signer.full_name} on {iso(enc.signed_at)} · fingerprint {enc.note_sha256}\n" if enc.status == "signed" and signer else "\n\n---\nDRAFT: not signed yet.\n"
    log_activity(db, "NOTE_EXPORTED", doc.id, target=enc.patient_id, detail=f"{p.mrn if p else ''} · visit {enc.id[:8]}", request=request)
    name = f"{p.mrn if p else 'note'}-{enc.started_at:%Y-%m-%d}.md"
    return Response(body + footer, media_type="text/markdown; charset=utf-8", headers={"Content-Disposition": f'attachment; filename="{name}"'})


@router.post("/encounters/{encounter_id}/run")
def attach_run(encounter_id: str, body: RunIn, request: Request, doc: Doctor, db: Db) -> dict[str, Any]:
    """The recording was sent for processing (by the existing pipeline); remember which run belongs to this visit."""
    enc = _encounter(db, doc, encounter_id, write=True)
    if runtime.progress is None or runtime.progress.status(body.run_id) is None:
        problem(404, "unknown_run", "That processing run was not found.")
    if enc.run_id and enc.run_id != body.run_id and enc.status in ("processing", "review"):
        problem(409, "already_processing", "This visit already has a recording. Start a new visit to process another one.")
    if db.scalar(select(Encounter.id).where(Encounter.run_id == body.run_id, Encounter.id != enc.id)) is not None:
        problem(409, "run_in_use", "That recording already belongs to another visit.")
    enc.run_id, enc.source, enc.local_recording_id, enc.status = body.run_id, body.source, body.local_recording_id, "processing"
    enc.recording_no = enc.extraction_job_id = enc.soap_job_id = enc.note_json = enc.chief_complaint = enc.assessment_summary = None
    db.commit()
    log_activity(db, "RECORDING_PROCESSED", doc.id, target=enc.patient_id, detail=f"visit {enc.id[:8]} · {body.source}", request=request)
    return encounter_view(db, enc, full=True)


@router.post("/encounters/{encounter_id}/transcript-ready")
def transcript_ready(encounter_id: str, bg: BackgroundTasks, doc: Doctor, db: Db) -> dict[str, Any]:
    """The browser saw the transcript finish: save it (and the recording) into the patient's folder."""
    enc = _encounter(db, doc, encounter_id, write=True)
    _sync_run(db, enc)
    if not enc.recording_no:
        problem(409, "not_ready", "The transcript is not ready yet.")
    bg.add_task(_background_archive, enc.id, "transcript")
    return encounter_view(db, enc, full=True)


def _job_for(service: Any, job_id: str, enc: Encounter, what: str) -> dict[str, Any]:
    job = service.store.load(job_id) if service is not None else None
    if job is None:
        raise HTTPException(404, f"The {what} was not found.")
    if not (enc.run_id and job.get("run_id") == enc.run_id) and not (enc.recording_no and str(job.get("encounter_ref")) == enc.recording_no):
        problem(409, "wrong_visit", f"That {what} belongs to a different recording.")
    if job.get("status") not in JOB_DONE:
        problem(409, "not_finished", f"The {what} is not finished.")
    return job


@router.post("/encounters/{encounter_id}/extraction")
def attach_extraction(encounter_id: str, body: JobIn, bg: BackgroundTasks, doc: Doctor, db: Db) -> dict[str, Any]:
    enc = _encounter(db, doc, encounter_id, write=True)
    _job_for(runtime.extraction, body.job_id, enc, "clinical summary")
    enc.extraction_job_id = body.job_id
    db.commit()
    bg.add_task(_background_archive, enc.id, "extraction")
    return encounter_view(db, enc, full=True)


@router.post("/encounters/{encounter_id}/soap")
def attach_soap(encounter_id: str, body: JobIn, bg: BackgroundTasks, request: Request, doc: Doctor, db: Db) -> dict[str, Any]:
    enc = _encounter(db, doc, encounter_id, write=True)
    _job_for(runtime.soap, body.job_id, enc, "SOAP note")
    store = runtime.soap.store
    note, review = store.read(body.job_id, "note.json"), store.read(body.job_id, "review.json") or {}
    md_path = store.dir(body.job_id) / "note.md"
    if not note:
        problem(409, "not_finished", "The SOAP note is not finished.")
    enc.note_json = json.dumps({"note": note, "review": {"data_quality_flags": [], "system_checks": review.get("system_checks", [])}, "markdown": md_path.read_text(encoding="utf-8") if md_path.exists() else ""}, ensure_ascii=False)
    enc.soap_job_id = body.job_id
    enc.note_edits = None                      # a newly written note starts without the old corrections
    enc.suggestions = None
    enc.chief_complaint = ((note.get("subjective") or {}).get("chief_complaint") or "")[:300] or None
    enc.assessment_summary = (note.get("assessment") or {}).get("summary") or None
    enc.status = "review"
    db.commit()
    log_activity(db, "NOTE_DRAFT_READY", doc.id, target=enc.patient_id, detail=f"visit {enc.id[:8]}", request=request)
    bg.add_task(_background_archive, enc.id, "note")
    bg.add_task(_background_suggest, enc.id)
    return encounter_view(db, enc, full=True)


_suggesting: set[str] = set()
_retried: set[str] = set()      # a result that came without the model is tried once more per server start


def _foundry_chat(system: str, user: str) -> str:
    """The workspace's own model deployment (the one the pipeline already needs): FOUNDRY_API_KEY, FOUNDRY_MODEL_DEPLOYMENT_NAME and the project's host."""
    import os
    import urllib.request
    from urllib.parse import urlparse
    host = urlparse(os.environ["FOUNDRY_PROJECT_ENDPOINT"]).netloc
    version = os.getenv("FOUNDRY_API_VERSION", "").strip() or "2024-10-21"
    url = f"https://{host}/openai/deployments/{os.environ['FOUNDRY_MODEL_DEPLOYMENT_NAME']}/chat/completions?api-version={version}"
    body = json.dumps({"messages": [{"role": "system", "content": system}, {"role": "user", "content": user}], "max_completion_tokens": 6000}).encode("utf-8")
    req = urllib.request.Request(url, data=body, method="POST", headers={"api-key": os.environ["FOUNDRY_API_KEY"], "Content-Type": "application/json"})
    with urllib.request.urlopen(req, timeout=120) as resp:
        data = json.loads(resp.read().decode("utf-8"))
    return data["choices"][0]["message"]["content"]


def _call_model(system: str, user: str) -> str:
    """Ask the note-writing model. Tries, in order: the SOAP model settings, the workspace's model deployment, then the SOAP agent."""
    import os
    from soap_generation import config as soap_config, llm
    if soap_config.model_configured():
        return llm.call_model(system, user)
    if all(os.getenv(n, "").strip() for n in ("FOUNDRY_API_KEY", "FOUNDRY_MODEL_DEPLOYMENT_NAME", "FOUNDRY_PROJECT_ENDPOINT")):
        try:
            return _foundry_chat(system, user)
        except Exception as exc:                                    # noqa: BLE001  (type only: never log patient text)
            logger.warning("The workspace model did not answer (%s)", type(exc).__name__)
    if soap_config.agent_ready():
        return llm.call_agent(json.dumps({"task": system, "input": json.loads(user)}, ensure_ascii=False))
    raise RuntimeError("no model available")


def _background_suggest(encounter_id: str) -> None:
    """Ask the note-writing model for exact corrections to the flagged points, while the doctor reads the note."""
    if encounter_id in _suggesting:
        return
    _suggesting.add(encounter_id)
    try:
        with session_factory() as db:
            enc = db.get(Encounter, encounter_id)
            if enc is None or not enc.note_json or enc.status != "review":
                return
            transcript = runtime.progress.result(enc.run_id) if (enc.run_id and runtime.progress is not None) else None
            if transcript is None and (runtime.local_dir / enc.id / "final_transcript.json").exists():
                transcript = json.loads((runtime.local_dir / enc.id / "final_transcript.json").read_text(encoding="utf-8"))
            result = suggest.build(json.loads(enc.note_json)["note"], transcript, _call_model)
            db.refresh(enc)
            if enc.status == "review" and enc.suggestions is None:
                enc.suggestions = json.dumps(result, ensure_ascii=False)
                db.commit()
    except Exception:
        logger.exception("Could not prepare suggested corrections")
    finally:
        _suggesting.discard(encounter_id)


@router.get("/encounters/{encounter_id}/suggestions")
def get_suggestions(encounter_id: str, bg: BackgroundTasks, doc: Doctor, db: Db) -> dict[str, Any]:
    enc = _encounter(db, doc, encounter_id)
    if enc.status != "review" or not enc.note_json:
        return {"status": "none", "items": []}
    if enc.suggestions:
        cached = json.loads(enc.suggestions)
        if cached.get("model") or enc.id in _retried:
            return cached
        _retried.add(enc.id)
        enc.suggestions = None
        db.commit()
    bg.add_task(_background_suggest, enc.id)
    return {"status": "pending", "items": []}


@router.post("/encounters/{encounter_id}/suggestions/refresh")
def refresh_suggestions(encounter_id: str, bg: BackgroundTasks, doc: Doctor, db: Db) -> dict[str, Any]:
    enc = _encounter(db, doc, encounter_id, write=True)
    enc.suggestions = None
    db.commit()
    bg.add_task(_background_suggest, enc.id)
    return {"status": "pending", "items": []}


PROTECTED_PARTS = ("encounter", "clinician_review")


def _walk(root: Any, path: str) -> tuple[Any, str | int]:
    """The container and key of a text value inside the note, from a path such as ``assessment.problems.0.problem``."""
    parts = path.split(".")
    if parts[0] in PROTECTED_PARTS:
        problem(422, "protected", "That part of the note cannot be edited.")
    node: Any = root
    for part in parts[:-1]:
        try:
            node = node[int(part)] if isinstance(node, list) else node[part]
        except (KeyError, IndexError, ValueError, TypeError):
            problem(422, "bad_path", "That part of the note does not exist.")
    last: str | int = parts[-1]
    if isinstance(node, list):
        try:
            last = int(last)
            node[last]
        except (ValueError, IndexError):
            problem(422, "bad_path", "That part of the note does not exist.")
    elif not isinstance(node, dict) or last not in node:
        problem(422, "bad_path", "That part of the note does not exist.")
    if not isinstance(node[last], str):
        problem(422, "not_text", "Only text can be edited.")
    return node, last


@router.put("/encounters/{encounter_id}/note")
def edit_note(encounter_id: str, body: NoteChangesIn, bg: BackgroundTasks, request: Request, doc: Doctor, db: Db) -> dict[str, Any]:
    """Apply the doctor's corrections to single words or lines of the draft. The change is written straight into the note and kept in a change log; the model's own version stays as it was."""
    enc = _encounter(db, doc, encounter_id, write=True)
    if enc.status != "review" or not enc.note_json:
        problem(409, "no_note", "There is no draft note to edit.")
    result = json.loads(enc.note_json)
    log = json.loads(enc.note_edits) if enc.note_edits else []
    now = iso(utcnow())
    changed = 0
    for c in body.changes:
        node, key = _walk(result["note"], c.path)
        if node[key] == c.value:
            continue
        log.append({"at": now, "by": doc.full_name, "path": c.path, "old": node[key], "new": c.value})
        node[key] = c.value
        changed += 1
    if changed:
        result["markdown"] = soap_render.render(result["note"], None)
        enc.note_json = json.dumps(result, ensure_ascii=False)
        enc.note_edits = json.dumps(log, ensure_ascii=False)
        if enc.suggestions:                           # a corrected field no longer needs its suggestion
            kept = json.loads(enc.suggestions)
            done = {c.path for c in body.changes}
            kept["items"] = [i for i in kept.get("items", []) if i.get("path") not in done]
            enc.suggestions = json.dumps(kept, ensure_ascii=False)
        enc.chief_complaint = ((result["note"].get("subjective") or {}).get("chief_complaint") or "")[:300] or None
        enc.assessment_summary = (result["note"].get("assessment") or {}).get("summary") or None
        db.commit()
        log_activity(db, "NOTE_EDITED", doc.id, target=enc.patient_id, detail=f"visit {enc.id[:8]} · {changed} change(s)", request=request)
        bg.add_task(_background_archive, enc.id, "note")
    return encounter_view(db, enc, full=True)


@router.put("/encounters/{encounter_id}/comments")
def save_comments(encounter_id: str, body: CommentsIn, doc: Doctor, db: Db) -> dict[str, Any]:
    enc = _encounter(db, doc, encounter_id, write=True)
    enc.clinician_comments = body.comments.strip() or None
    db.commit()
    return {"saved": True}


@router.post("/encounters/{encounter_id}/sign")
def sign(encounter_id: str, body: SignIn, bg: BackgroundTasks, request: Request, doc: Doctor, db: Db) -> dict[str, Any]:
    enc = _encounter(db, doc, encounter_id, write=True)
    if enc.status != "review" or not enc.note_json:
        problem(409, "no_note", "There is no note ready to sign.")
    if not body.confirm:
        problem(422, "confirm_required", "Confirm that you reviewed the note before signing.")
    now = utcnow()
    comments = body.comments.strip() or enc.clinician_comments or ""
    p = db.get(Patient, enc.patient_id)
    fingerprint = hashlib.sha256(json.dumps({"encounter": enc.id, "patient": p.mrn if p else "", "doctor": doc.id, "note": json.loads(enc.note_json).get("note"), "comments": comments, "signed_at": now.isoformat()},
                                            sort_keys=True, ensure_ascii=False).encode("utf-8")).hexdigest()
    enc.clinician_comments, enc.signed_at, enc.signed_by, enc.note_sha256, enc.status = comments or None, now, doc.id, fingerprint, "signed"
    if enc.appointment_id and (appt := db.get(Appointment, enc.appointment_id)) is not None and appt.status in ("in_room", "checked_in"):
        appt.status = "completed"
    db.commit()
    log_activity(db, "NOTE_SIGNED", doc.id, target=enc.patient_id, detail=f"{p.mrn if p else ''} · visit {enc.id[:8]}", request=request)
    bg.add_task(_background_archive, enc.id, "signed")
    return encounter_view(db, enc, full=True)


@router.post("/encounters/{encounter_id}/cancel")
def cancel(encounter_id: str, request: Request, doc: Doctor, db: Db) -> dict[str, Any]:
    """Discard a visit that was opened by mistake or whose draft is not wanted. A signed note cannot be discarded."""
    enc = _encounter(db, doc, encounter_id, write=True)
    enc.status = "cancelled"
    if enc.appointment_id and (appt := db.get(Appointment, enc.appointment_id)) is not None and appt.status == "in_room":
        appt.status = "checked_in"
    db.commit()
    log_activity(db, "ENCOUNTER_CANCELLED", doc.id, target=enc.patient_id, detail=f"visit {enc.id[:8]}", request=request)
    return encounter_view(db, enc)


@router.post("/encounters/{encounter_id}/archive")
def retry_archive(encounter_id: str, bg: BackgroundTasks, doc: Doctor, db: Db) -> dict[str, Any]:
    """Try the cloud copy again (for example after the connection was down)."""
    enc = _encounter(db, doc, encounter_id)
    if enc.doctor_id != doc.id:
        raise HTTPException(404, "Visit not found.")
    bg.add_task(_background_archive, enc.id, "all")
    return encounter_view(db, enc, full=True)


# ---------------------------------------------------------------- voice: the patients the assistant can recognise by name
@router.post("/voice/directory")
def voice_directory(doc: Doctor, db: Db) -> dict[str, int]:
    """Tell the voice assistant which patients this doctor may name ("show summary of Raman"). Today's and tomorrow's patients come first, then recent ones."""
    if runtime.voice is None:
        return {"patients": 0}
    now = utcnow()
    soon = {a.patient_id: a.scheduled_at for a in db.scalars(select(Appointment).where(Appointment.doctor_id == doc.id, Appointment.status.in_(("scheduled", "checked_in", "in_room")),
                                                                                    Appointment.scheduled_at >= now - timedelta(hours=12), Appointment.scheduled_at < now + timedelta(days=3)))}
    patients = list(db.scalars(select(Patient).join(PatientDoctorAccess, PatientDoctorAccess.patient_id == Patient.id).where(PatientDoctorAccess.doctor_id == doc.id, Patient.is_active.__eq__(True))))
    patients.sort(key=lambda p: (p.id not in soon, soon.get(p.id) or now, p.last_name))
    visits = _visit_days(db, doc, patients[:60])
    entries = [{"id": p.id, "name": f"{p.first_name} {p.last_name}", "first": p.first_name, "last": p.last_name, "mrn": p.mrn, "detail": f"{age_of(p.dob)} {SEX_SHORT.get(p.sex, '')}".strip(),
                "visits": visits.get(p.id, [])} for p in patients]
    runtime.voice.set_directory(entries)
    return {"patients": min(len(entries), 60)}


SEX_SHORT = {"female": "F", "male": "M"}


def _visit_days(db: Session, doc: User, patients: list[Patient]) -> dict[str, list[dict[str, str]]]:
    """The three newest visits of each patient that this doctor may open, with the local day each took place ("show encounter of Raman on 30 November").
    Same reach as the chart: the doctor's own visits, and other doctors' signed visits (all for the main doctor, the last two for shared access)."""
    if not patients:
        return {}
    ids = [p.id for p in patients]
    access = {a.patient_id: a.access_type for a in db.scalars(select(PatientDoctorAccess).where(PatientDoctorAccess.doctor_id == doc.id, PatientDoctorAccess.patient_id.in_(ids)))}
    rows = db.scalars(select(Encounter).where(Encounter.patient_id.in_(ids), Encounter.status.in_(("signed", "review")), Encounter.doctor_id.is_not(None)).order_by(Encounter.started_at.desc()))
    by_patient: dict[str, list[Encounter]] = {}
    for e in rows:
        by_patient.setdefault(e.patient_id, []).append(e)
    out: dict[str, list[dict[str, str]]] = {}
    for pid, encs in by_patient.items():
        mine = [e for e in encs if e.doctor_id == doc.id]
        others = [e for e in encs if e.doctor_id != doc.id and e.status == "signed"]
        reach = sorted(mine + (others if access.get(pid) == "primary" else others[:2]), key=lambda e: e.started_at, reverse=True)[:3]
        out[pid] = [{"id": e.id, "date": e.started_at.replace(tzinfo=timezone.utc).astimezone().date().isoformat()} for e in reach]
    return out
