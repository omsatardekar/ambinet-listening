from __future__ import annotations

import uuid
from datetime import date, datetime, timezone

from sqlalchemy import Boolean, Date, DateTime, Integer, String, Text, UniqueConstraint
from sqlalchemy.orm import Mapped, mapped_column

from .db import Base

ROLES = ("admin", "receptionist", "doctor")


def utcnow() -> datetime:
    """All timestamps are stored as naive UTC (the same in SQLite and Azure SQL)."""
    return datetime.now(timezone.utc).replace(tzinfo=None)


def new_id() -> str:
    return uuid.uuid4().hex


class User(Base):
    __tablename__ = "users"

    id: Mapped[str] = mapped_column(String(32), primary_key=True, default=new_id)
    email: Mapped[str] = mapped_column(String(254), unique=True, index=True)
    full_name: Mapped[str] = mapped_column(String(120))
    role: Mapped[str] = mapped_column(String(20))                      # admin | receptionist | doctor
    specialty: Mapped[str | None] = mapped_column(String(80), nullable=True)   # doctors only (a specialist is a doctor)
    password_hash: Mapped[str] = mapped_column(String(255))
    is_active: Mapped[bool] = mapped_column(Boolean, default=True)
    must_change_password: Mapped[bool] = mapped_column(Boolean, default=True)
    staff_code: Mapped[str | None] = mapped_column(String(12), nullable=True, index=True)          # DOC-001, REC-001, ADM-001: how staff are named in the audit log
    failed_attempts: Mapped[int] = mapped_column(Integer, default=0)
    locked_until: Mapped[datetime | None] = mapped_column(DateTime, nullable=True)
    last_login_at: Mapped[datetime | None] = mapped_column(DateTime, nullable=True)
    created_at: Mapped[datetime] = mapped_column(DateTime, default=utcnow)


class ActivityLog(Base):
    """Who did what and when. Written by the backend only; there is no way to edit it from the app."""

    __tablename__ = "activity_log"

    id: Mapped[str] = mapped_column(String(32), primary_key=True, default=new_id)
    at: Mapped[datetime] = mapped_column(DateTime, default=utcnow, index=True)
    user_id: Mapped[str | None] = mapped_column(String(32), nullable=True, index=True)
    action: Mapped[str] = mapped_column(String(60))
    target: Mapped[str | None] = mapped_column(String(80), nullable=True)
    detail: Mapped[str | None] = mapped_column(Text, nullable=True)
    ip: Mapped[str | None] = mapped_column(String(64), nullable=True)


class Patient(Base):
    """Registration data only (who the patient is, how to reach them, insurance). Clinical content lives in encounters, never here."""

    __tablename__ = "patients"

    id: Mapped[str] = mapped_column(String(32), primary_key=True, default=new_id)
    mrn: Mapped[str] = mapped_column(String(20), unique=True, index=True)            # medical record number, e.g. PAT-100248
    first_name: Mapped[str] = mapped_column(String(60), index=True)
    last_name: Mapped[str] = mapped_column(String(60), index=True)
    dob: Mapped[date] = mapped_column(Date, index=True)
    sex: Mapped[str] = mapped_column(String(10))                                      # female | male | other | unknown
    phone: Mapped[str] = mapped_column(String(20))
    phone_digits: Mapped[str] = mapped_column(String(10), index=True, default="")     # for searching by phone number
    email: Mapped[str | None] = mapped_column(String(254), nullable=True)
    address_line: Mapped[str | None] = mapped_column(String(120), nullable=True)
    city: Mapped[str | None] = mapped_column(String(60), nullable=True)
    state: Mapped[str | None] = mapped_column(String(2), nullable=True)
    zip_code: Mapped[str | None] = mapped_column(String(10), nullable=True)
    emergency_name: Mapped[str | None] = mapped_column(String(120), nullable=True)
    emergency_phone: Mapped[str | None] = mapped_column(String(20), nullable=True)
    insurance_provider: Mapped[str | None] = mapped_column(String(80), nullable=True)   # None or "Self-pay" = no insurance to verify
    insurance_member_id: Mapped[str | None] = mapped_column(String(40), nullable=True)
    insurance_group: Mapped[str | None] = mapped_column(String(40), nullable=True)
    insurance_verified_at: Mapped[datetime | None] = mapped_column(DateTime, nullable=True)
    insurance_verified_by: Mapped[str | None] = mapped_column(String(32), nullable=True)
    primary_doctor_id: Mapped[str | None] = mapped_column(String(32), nullable=True)
    is_active: Mapped[bool] = mapped_column(Boolean, default=True)
    is_demo: Mapped[bool] = mapped_column(Boolean, default=False)                     # synthetic demo patient (can be removed in one command)
    merged_into_id: Mapped[str | None] = mapped_column(String(32), nullable=True)     # set when an administrator merged this duplicate into another record
    created_by: Mapped[str | None] = mapped_column(String(32), nullable=True)
    created_at: Mapped[datetime] = mapped_column(DateTime, default=utcnow)
    updated_at: Mapped[datetime] = mapped_column(DateTime, default=utcnow, onupdate=utcnow)


class Consent(Base):
    """A signed recording consent. Never edited: a new one replaces it, or it is withdrawn."""

    __tablename__ = "consents"

    id: Mapped[str] = mapped_column(String(32), primary_key=True, default=new_id)
    patient_id: Mapped[str] = mapped_column(String(32), index=True)
    version: Mapped[str] = mapped_column(String(10))
    signed_by: Mapped[str] = mapped_column(String(20))                                # patient | representative
    signer_name: Mapped[str] = mapped_column(String(120))
    relationship: Mapped[str | None] = mapped_column(String(60), nullable=True)       # when a representative signs
    signature_png: Mapped[str | None] = mapped_column(Text, nullable=True)            # data URL of the drawn signature
    signed_at: Mapped[datetime] = mapped_column(DateTime, default=utcnow)
    expires_at: Mapped[datetime] = mapped_column(DateTime)
    collected_by: Mapped[str | None] = mapped_column(String(32), nullable=True)
    status: Mapped[str] = mapped_column(String(12), default="active")                 # active | withdrawn
    withdrawn_at: Mapped[datetime | None] = mapped_column(DateTime, nullable=True)
    withdrawn_by: Mapped[str | None] = mapped_column(String(32), nullable=True)
    withdrawn_reason: Mapped[str | None] = mapped_column(Text, nullable=True)
    source: Mapped[str | None] = mapped_column(String(12), nullable=True)             # None = signed at the front desk | admin_entry = recorded by an administrator (for example from a paper form)
    note: Mapped[str | None] = mapped_column(String(300), nullable=True)


class Appointment(Base):
    __tablename__ = "appointments"

    id: Mapped[str] = mapped_column(String(32), primary_key=True, default=new_id)
    patient_id: Mapped[str] = mapped_column(String(32), index=True)
    doctor_id: Mapped[str] = mapped_column(String(32), index=True)
    scheduled_at: Mapped[datetime] = mapped_column(DateTime, index=True)              # UTC
    duration_min: Mapped[int] = mapped_column(Integer, default=30)
    reason: Mapped[str] = mapped_column(String(200), default="")
    status: Mapped[str] = mapped_column(String(15), default="scheduled")              # scheduled | checked_in | in_room | completed | cancelled | no_show
    checked_in_at: Mapped[datetime | None] = mapped_column(DateTime, nullable=True)
    cancel_reason: Mapped[str | None] = mapped_column(String(200), nullable=True)
    created_by: Mapped[str | None] = mapped_column(String(32), nullable=True)
    created_at: Mapped[datetime] = mapped_column(DateTime, default=utcnow)


class PatientDoctorAccess(Base):
    """Which doctors may open which patients. A doctor's patient list is exactly the rows with their id; nothing is copied between doctors."""

    __tablename__ = "patient_doctor_access"
    __table_args__ = (UniqueConstraint("patient_id", "doctor_id", name="uq_patient_doctor"),)

    id: Mapped[str] = mapped_column(String(32), primary_key=True, default=new_id)
    patient_id: Mapped[str] = mapped_column(String(32), index=True)
    doctor_id: Mapped[str] = mapped_column(String(32), index=True)
    access_type: Mapped[str] = mapped_column(String(10), default="primary")           # primary | shared
    created_at: Mapped[datetime] = mapped_column(DateTime, default=utcnow)
    created_by: Mapped[str | None] = mapped_column(String(32), nullable=True)


class Encounter(Base):
    """One visit. It links a patient and a doctor to the recording, transcript, clinical summary and SOAP note produced for it.

    Status: in_progress (listening / waiting for a recording) -> processing (recording sent) -> review (SOAP draft ready) -> signed (locked).
    Everything produced for the visit is also kept in its own folder inside the patient's storage container (see archive.py).
    """

    __tablename__ = "encounters"

    id: Mapped[str] = mapped_column(String(32), primary_key=True, default=new_id)
    patient_id: Mapped[str] = mapped_column(String(32), index=True)
    doctor_id: Mapped[str] = mapped_column(String(32), index=True)
    appointment_id: Mapped[str | None] = mapped_column(String(32), nullable=True, index=True)
    status: Mapped[str] = mapped_column(String(15), default="in_progress", index=True)   # in_progress | processing | review | signed | cancelled
    reason: Mapped[str] = mapped_column(String(200), default="")
    source: Mapped[str | None] = mapped_column(String(10), nullable=True)               # ambient | upload (how the recording came in)
    local_recording_id: Mapped[str | None] = mapped_column(String(40), nullable=True)   # the local WAV in offline_recordings/ (ambient only)
    run_id: Mapped[str | None] = mapped_column(String(40), nullable=True)               # transcription run
    recording_no: Mapped[str | None] = mapped_column(String(20), nullable=True)         # the pipeline's number for this conversation (e.g. "07")
    extraction_job_id: Mapped[str | None] = mapped_column(String(40), nullable=True)
    soap_job_id: Mapped[str | None] = mapped_column(String(40), nullable=True)
    note_json: Mapped[str | None] = mapped_column(Text, nullable=True)                  # the SOAP draft {note, review, markdown} as generated
    chief_complaint: Mapped[str | None] = mapped_column(String(300), nullable=True)     # short facts for the patient's history list
    assessment_summary: Mapped[str | None] = mapped_column(Text, nullable=True)
    suggestions: Mapped[str | None] = mapped_column(Text, nullable=True)                # suggested corrections to the draft: {"status", "items": [{id, path, label, current, suggested, reason, topic, source}]}
    duration_s: Mapped[int | None] = mapped_column(Integer, nullable=True)              # length of the recorded conversation, in seconds
    note_edits: Mapped[str | None] = mapped_column(Text, nullable=True)                 # the doctor's changes to the draft: [{at, by, path, old, new}]
    clinician_comments: Mapped[str | None] = mapped_column(Text, nullable=True)         # the doctor's own additions, signed together with the note
    signed_at: Mapped[datetime | None] = mapped_column(DateTime, nullable=True)
    signed_by: Mapped[str | None] = mapped_column(String(32), nullable=True)
    note_sha256: Mapped[str | None] = mapped_column(String(64), nullable=True)         # fingerprint of exactly what was signed
    archive_container: Mapped[str | None] = mapped_column(String(63), nullable=True)
    archive_prefix: Mapped[str | None] = mapped_column(String(80), nullable=True)
    archive_status: Mapped[str] = mapped_column(String(10), default="pending")          # pending | ok | partial | failed | local_only
    archive_note: Mapped[str | None] = mapped_column(String(300), nullable=True)
    started_at: Mapped[datetime] = mapped_column(DateTime, default=utcnow)
    updated_at: Mapped[datetime] = mapped_column(DateTime, default=utcnow, onupdate=utcnow)


class Referral(Base):
    """A doctor asks a colleague or a specialty to see a patient. pending -> approved | rejected (by the receiving side) -> completed; the sender can cancel while pending."""

    __tablename__ = "referrals"

    id: Mapped[str] = mapped_column(String(32), primary_key=True, default=new_id)
    patient_id: Mapped[str] = mapped_column(String(32), index=True)
    from_doctor_id: Mapped[str] = mapped_column(String(32), index=True)
    to_doctor_id: Mapped[str | None] = mapped_column(String(32), nullable=True, index=True)       # a named colleague, or empty = any doctor of the specialty
    to_specialty: Mapped[str] = mapped_column(String(80))
    urgency: Mapped[str] = mapped_column(String(10), default="routine")                          # routine | urgent
    reason: Mapped[str] = mapped_column(String(300))
    notes: Mapped[str | None] = mapped_column(Text, nullable=True)
    status: Mapped[str] = mapped_column(String(12), default="pending", index=True)               # pending | approved | rejected | completed | cancelled
    decision_note: Mapped[str | None] = mapped_column(String(300), nullable=True)
    decided_by: Mapped[str | None] = mapped_column(String(32), nullable=True)
    decided_at: Mapped[datetime | None] = mapped_column(DateTime, nullable=True)
    completed_at: Mapped[datetime | None] = mapped_column(DateTime, nullable=True)
    created_at: Mapped[datetime] = mapped_column(DateTime, default=utcnow)
    updated_at: Mapped[datetime] = mapped_column(DateTime, default=utcnow, onupdate=utcnow)


class DoctorTask(Base):
    """A to-do the doctor wrote down (call a patient back, chase a result). Reviews, open visits and referral follow-ups are worked out from the other tables, not stored here."""

    __tablename__ = "doctor_tasks"

    id: Mapped[str] = mapped_column(String(32), primary_key=True, default=new_id)
    doctor_id: Mapped[str] = mapped_column(String(32), index=True)
    title: Mapped[str] = mapped_column(String(160))
    kind: Mapped[str] = mapped_column(String(12), default="custom")                              # callback | followup | custom
    patient_id: Mapped[str | None] = mapped_column(String(32), nullable=True)
    due_at: Mapped[datetime | None] = mapped_column(DateTime, nullable=True)
    status: Mapped[str] = mapped_column(String(8), default="open", index=True)                   # open | done
    created_at: Mapped[datetime] = mapped_column(DateTime, default=utcnow)
    done_at: Mapped[datetime | None] = mapped_column(DateTime, nullable=True)


class RolePermission(Base):
    """What a role may do, set by an administrator. A missing row means the default in permissions.py."""

    __tablename__ = "role_permissions"
    __table_args__ = (UniqueConstraint("role", "permission", name="uq_role_permission"),)
    id: Mapped[str] = mapped_column(String(32), primary_key=True, default=new_id)
    role: Mapped[str] = mapped_column(String(20), index=True)
    permission: Mapped[str] = mapped_column(String(40))
    allowed: Mapped[bool] = mapped_column(Boolean, default=True)
    updated_by: Mapped[str | None] = mapped_column(String(32), nullable=True)
    updated_at: Mapped[datetime] = mapped_column(DateTime, default=utcnow)
