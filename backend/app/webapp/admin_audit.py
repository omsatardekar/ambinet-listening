"""Administrator: the audit trail (who did what to which patient, and when) and monitoring of the AI steps (recordings, transcripts, summaries, SOAP notes).

The audit trail is written by the server whenever something happens and cannot be changed or deleted from the application.
"""
from __future__ import annotations

import csv
import io
import json
import os
import time
from collections import Counter
from datetime import datetime, timedelta
from pathlib import Path
from typing import Annotated, Any

from fastapi import APIRouter, Depends, HTTPException
from fastapi.responses import Response
from sqlalchemy import func, or_, select
from sqlalchemy.orm import Session

from . import runtime
from .auth import require_role
from .db import get_session
from .admin_ops import OPEN_VISIT, audit_rows, window
from .frontdesk import iso, to_utc
from .models import ActivityLog, Encounter, Patient, User, utcnow

router = APIRouter(prefix="/api/admin", tags=["admin audit"])
Admin = Annotated[User, Depends(require_role("admin"))]
Db = Annotated[Session, Depends(get_session)]

CATEGORIES: dict[str, tuple[str, tuple[str, ...]]] = {
    "access": ("Sign-in and passwords", ("LOGIN", "LOGOUT", "PASSWORD")),
    "users": ("Users and permissions", ("USER_", "PERMISSION_")),
    "patients": ("Patient records", ("PATIENT_", "INSURANCE_", "DOCTOR_")),
    "clinical": ("Visits and notes", ("ENCOUNTER_", "RECORDING_", "NOTE_", "TRANSCRIPT_", "AUDIO_")),
    "consent": ("Recording consent", ("CONSENT_",)),
    "referrals": ("Referrals", ("REFERRAL_",)),
    "schedule": ("Appointments", ("APPOINTMENT_",)),
}


def category_of(action: str) -> str:
    for key, (_, prefixes) in CATEGORIES.items():
        if action.startswith(prefixes):
            return key
    return "other"


def _filtered(db: Session, *, q: str, actor_id: str, role: str, category: str, patient: str, action: str, start: str | None, end: str | None):
    stmt = select(ActivityLog)
    if start:
        stmt = stmt.where(ActivityLog.at >= window(start, end or start)[0])
    if end:
        stmt = stmt.where(ActivityLog.at < window(start or end, end)[1])
    if actor_id:
        stmt = stmt.where(ActivityLog.user_id == actor_id)
    if role:
        stmt = stmt.where(ActivityLog.user_id.in_(select(User.id).where(User.role == role)))
    if action:
        stmt = stmt.where(ActivityLog.action == action)
    if category and category in CATEGORIES:
        stmt = stmt.where(or_(*[ActivityLog.action.like(f"{p}%") for p in CATEGORIES[category][1]]))
    if patient.strip():
        like = f"%{patient.strip().lower()}%"
        ids = select(Patient.id).where(or_(func.lower(Patient.mrn).like(like), func.lower(Patient.first_name + " " + Patient.last_name).like(like)))
        stmt = stmt.where(ActivityLog.target.in_(ids))
    if q.strip():
        like = f"%{q.strip().lower()}%"
        users = select(User.id).where(or_(func.lower(User.full_name).like(like), func.lower(func.coalesce(User.staff_code, "")).like(like), func.lower(User.email).like(like)))
        pats = select(Patient.id).where(or_(func.lower(Patient.mrn).like(like), func.lower(Patient.first_name + " " + Patient.last_name).like(like)))
        stmt = stmt.where(or_(ActivityLog.user_id.in_(users), ActivityLog.target.in_(pats), ActivityLog.target.in_(users), func.lower(func.coalesce(ActivityLog.detail, "")).like(like),
                              func.lower(ActivityLog.action).like(like.replace(" ", "_")), func.coalesce(ActivityLog.ip, "").like(like)))
    return stmt


@router.get("/audit/options")
def audit_options(_: Admin, db: Db) -> dict[str, Any]:
    from .permissions import ensure_staff_codes
    ensure_staff_codes(db)
    people = db.scalars(select(User).order_by(User.role, User.staff_code))
    actions = sorted(db.scalars(select(ActivityLog.action).distinct()))
    return {"people": [{"id": u.id, "name": u.full_name, "staff_code": u.staff_code, "role": u.role} for u in people], "categories": [{"id": k, "label": v[0]} for k, v in CATEGORIES.items()], "actions": actions}


@router.get("/audit")
def audit(_: Admin, db: Db, q: str = "", actor_id: str = "", role: str = "", category: str = "", patient: str = "", action: str = "", start: str | None = None, end: str | None = None,
          limit: int = 50, offset: int = 0) -> dict[str, Any]:
    stmt = _filtered(db, q=q, actor_id=actor_id, role=role, category=category, patient=patient, action=action, start=start, end=end)
    total = db.scalar(select(func.count()).select_from(stmt.subquery())) or 0
    rows = db.scalars(stmt.order_by(ActivityLog.at.desc()).offset(max(0, offset)).limit(max(1, min(limit, 200)))).all()
    from .permissions import ensure_staff_codes
    ensure_staff_codes(db)
    return {"total": total, "items": audit_rows(db, list(rows))}


def _safe(value: Any) -> str:
    text = "" if value is None else str(value)
    return "'" + text if text[:1] in ("=", "+", "-", "@", "\t", "\r") else text      # a spreadsheet must never run a cell as a formula


@router.get("/audit/export")
def audit_export(admin: Admin, db: Db, q: str = "", actor_id: str = "", role: str = "", category: str = "", patient: str = "", action: str = "", start: str | None = None, end: str | None = None):
    from .auth import log_activity
    stmt = _filtered(db, q=q, actor_id=actor_id, role=role, category=category, patient=patient, action=action, start=start, end=end)
    rows = audit_rows(db, list(db.scalars(stmt.order_by(ActivityLog.at.desc()).limit(5000))))
    out = io.StringIO()
    w = csv.writer(out)
    w.writerow(["When (UTC)", "Staff ID", "Name", "Role", "Action", "Patient ID", "Patient", "Details", "From"])
    for r in rows:
        a, p = r["actor"] or {}, r["patient"] or {}
        w.writerow([_safe(r["at"]), _safe(a.get("staff_code")), _safe(a.get("name")), _safe(a.get("role")), _safe(r["action"]), _safe(p.get("mrn")), _safe(p.get("name")), _safe(r["detail"]), _safe(r["ip"])])
    log_activity(db, "AUDIT_EXPORTED", admin.id, detail=f"{len(rows)} entries")
    return Response(out.getvalue(), media_type="text/csv; charset=utf-8", headers={"Content-Disposition": f'attachment; filename="audit-{utcnow():%Y-%m-%d}.csv"'})


# ---------------------------------------------------------------- AI monitoring
def _parse(value: Any) -> datetime | None:
    try:
        return to_utc(datetime.fromisoformat(str(value))) if value else None
    except ValueError:
        return None


def _scan_jobs(service: Any, since: datetime, limit: int = 2500) -> list[dict[str, Any]]:
    """The jobs the extraction or SOAP service has run (each keeps its own job.json). Newest first, only those since ``since``."""
    jobs_dir = getattr(getattr(service, "store", None), "jobs_dir", None)
    if jobs_dir is None or not Path(jobs_dir).exists():
        return []
    cutoff = since.timestamp() - 86400
    found: list[tuple[float, Path]] = []
    for d in Path(jobs_dir).iterdir():
        f = d / "job.json"
        try:
            m = f.stat().st_mtime
        except OSError:
            continue
        if m >= cutoff:
            found.append((m, f))
    out = []
    for _, f in sorted(found, reverse=True)[:limit]:
        try:
            job = json.loads(f.read_text(encoding="utf-8"))
        except (OSError, ValueError):
            continue
        created = _parse(job.get("created_at"))
        if created and created >= since:
            started, finished = _parse(job.get("started_at")), _parse(job.get("finished_at"))
            err = job.get("error") or {}
            out.append({"id": str(job.get("job_id", ""))[:8], "run_id": job.get("run_id"), "status": job.get("status"), "created": created,
                        "seconds": (finished - (started or created)).total_seconds() if finished else None, "code": err.get("code") if isinstance(err, dict) else None,
                        "message": (err.get("message") if isinstance(err, dict) else str(err)) or job.get("stage_message")})
    return out


def _job_stats(jobs: list[dict[str, Any]]) -> dict[str, Any]:
    ok = [j for j in jobs if j["status"] in ("completed", "completed_with_warnings")]
    failed = [j for j in jobs if j["status"] == "failed"]
    times = [j["seconds"] for j in ok if j["seconds"] is not None]
    return {"total": len(jobs), "ok": len(ok), "warnings": sum(1 for j in jobs if j["status"] == "completed_with_warnings"), "failed": len(failed),
            "running": len(jobs) - len(ok) - len(failed), "avg_seconds": round(sum(times) / len(times)) if times else None}


def _configured(*names: str) -> bool:
    return all(os.getenv(n, "").strip() for n in names)


@router.get("/ai")
def ai_monitoring(_: Admin, db: Db, start: str, end: str, days: int = 14, tz: int = 0) -> dict[str, Any]:
    """Today's sessions and the AI steps over the last ``days`` days. Counts and timings only: no clinical content."""
    days = max(1, min(days, 90))
    t0, t1 = window(start, end)
    offset = timedelta(minutes=max(-840, min(840, tz)))
    first_day = (t1 + offset - timedelta(seconds=1)).date() - timedelta(days=days - 1)
    since = datetime.combine(first_day, datetime.min.time()) - offset
    now = utcnow()

    today_rows = list(db.scalars(select(Encounter).where(Encounter.started_at >= t0, Encounter.started_at < t1, Encounter.status != "cancelled")))
    live = db.scalar(select(func.count()).select_from(Encounter).where(Encounter.status == "in_progress")) or 0
    processing = db.scalar(select(func.count()).select_from(Encounter).where(Encounter.status == "processing")) or 0
    review = db.scalar(select(func.count()).select_from(Encounter).where(Encounter.status == "review")) or 0
    sessions = {"visits": len(today_rows), "ambient": sum(1 for e in today_rows if e.source == "ambient"), "uploaded": sum(1 for e in today_rows if e.source == "upload"),
                "recorded_minutes": round(sum(e.duration_s or 0 for e in today_rows) / 60), "recording_now": live, "processing": processing, "waiting_review": review,
                "signed_today": sum(1 for e in today_rows if e.status == "signed")}
    period = list(db.scalars(select(Encounter).where(Encounter.started_at >= since, Encounter.status != "cancelled")))
    transcripts = [e for e in period if e.recording_no]
    ext_jobs, soap_jobs = _scan_jobs(runtime.extraction, since), _scan_jobs(runtime.soap, since)
    ext, soap = _job_stats(ext_jobs), _job_stats(soap_jobs)
    rec_failed = list(db.scalars(select(ActivityLog).where(ActivityLog.action == "RECORDING_FAILED", ActivityLog.at >= since).order_by(ActivityLog.at.desc())))
    durations = [e.duration_s for e in transcripts if e.duration_s]
    signed = [e for e in period if e.status == "signed"]
    edited = sum(1 for e in signed if e.note_edits)
    # per day
    def day(dt: datetime) -> str:
        return (dt + offset).date().isoformat()
    per_t, per_s, per_f = Counter(day(e.started_at) for e in transcripts), Counter(day(j["created"]) for j in soap_jobs if j["status"] != "failed"), Counter()
    for j in ext_jobs + soap_jobs:
        if j["status"] == "failed":
            per_f[day(j["created"])] += 1
    for r in rec_failed:
        per_f[day(r.at)] += 1
    series = [{"date": (first_day + timedelta(days=i)).isoformat(), "transcripts": per_t.get((first_day + timedelta(days=i)).isoformat(), 0),
               "soap": per_s.get((first_day + timedelta(days=i)).isoformat(), 0), "failures": per_f.get((first_day + timedelta(days=i)).isoformat(), 0)} for i in range(days)]
    # failures, newest first, with the visit they belonged to when we can tell
    by_run = {e.run_id: e for e in period if e.run_id}
    pats = {p.id: p for p in db.scalars(select(Patient).where(Patient.id.in_({e.patient_id for e in period})))} if period else {}
    docs = {u.id: u for u in db.scalars(select(User).where(User.role == "doctor"))}

    def who(e: Encounter | None) -> dict[str, Any]:
        p = pats.get(e.patient_id) if e else None
        d = docs.get(e.doctor_id) if e else None
        return {"patient": {"mrn": p.mrn, "name": f"{p.first_name} {p.last_name}"} if p else None, "doctor": {"name": d.full_name, "staff_code": d.staff_code} if d else None}

    failures: list[dict[str, Any]] = []
    for kind, jobs in (("Clinical summary", ext_jobs), ("SOAP note", soap_jobs)):
        for j in jobs:
            if j["status"] == "failed":
                failures.append({"at": iso(j["created"]), "kind": kind, "code": j["code"], "message": j["message"], **who(by_run.get(j["run_id"]))})
    for r in rec_failed:
        e = next((x for x in period if r.detail and x.id[:8] in r.detail), None)
        failures.append({"at": iso(r.at), "kind": "Transcription", "code": "run_failed", "message": r.detail or "The transcript could not be produced.", **who(e)})
    for e in period:
        if e.archive_status == "failed":
            failures.append({"at": iso(e.updated_at), "kind": "Cloud storage", "code": "archive_failed", "message": e.archive_note or "The cloud copy failed.", **who(e)})
        if e.status == "processing" and e.updated_at < now - timedelta(minutes=25):
            failures.append({"at": iso(e.updated_at), "kind": "Processing", "code": "stuck", "message": "Still processing after more than 25 minutes.", **who(e)})
    failures.sort(key=lambda f: f["at"] or "", reverse=True)
    # a model that answered the corrections, or did not
    sugg = [json.loads(e.suggestions) for e in period if e.suggestions]
    health = [
        {"key": "database", "label": "Database", "ok": True, "detail": "Connected"},
        {"key": "storage", "label": "Patient folders (Azure Blob Storage)", "ok": _configured("AZURE_STORAGE_ACCOUNT_NAME", "AZURE_STORAGE_ACCOUNT_KEY"), "detail": "Configured" if _configured("AZURE_STORAGE_ACCOUNT_NAME", "AZURE_STORAGE_ACCOUNT_KEY") else "Not set up: files stay on this computer"},
        {"key": "speech", "label": "Speech to text", "ok": _configured("AZURE_SPEECH_KEY") or _configured("AZURE_FOUNDRY_SPEECH_KEY"), "detail": "Configured" if (_configured("AZURE_SPEECH_KEY") or _configured("AZURE_FOUNDRY_SPEECH_KEY")) else "Not set up"},
        {"key": "extraction", "label": "Clinical summary model", "ok": runtime.extraction is not None, "detail": "Ready" if runtime.extraction is not None else "Not loaded"},
        {"key": "soap", "label": "SOAP note model", "ok": runtime.soap is not None, "detail": "Ready" if runtime.soap is not None else "Not loaded"},
        {"key": "wake", "label": "Hey Asha voice assistant", "ok": runtime.voice is not None, "detail": "Listening service running" if runtime.voice is not None else "Not running"},
    ]
    return {
        "sessions": sessions,
        "usage": {"days": days, "transcripts": len(transcripts), "uploaded": sum(1 for e in transcripts if e.source == "upload"), "ambient": sum(1 for e in transcripts if e.source == "ambient"),
                  "avg_conversation_s": round(sum(durations) / len(durations)) if durations else None, "summaries": ext, "soap": soap, "recording_failures": len(rec_failed),
                  "notes_signed": len(signed), "edited_share": round(100 * edited / len(signed)) if signed else None,
                  "corrections_with_model": sum(1 for s in sugg if s.get("model")), "corrections_total": len(sugg)},
        "failures": failures[:25], "failure_count": len(failures), "series": series, "health": health,
    }
