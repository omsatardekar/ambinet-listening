"""Role-based permissions that an administrator can change, and staff ID numbers.

The server checks a permission when the action is attempted (`require`), so hiding a button in the screen is never the only protection.
Administrators always keep every permission. The patient-facing safeguards (consent before recording, a doctor sees only their own
patients, a signed note is locked) are not permissions and cannot be switched off here.
"""
from __future__ import annotations

import re
from typing import Any

from fastapi import HTTPException
from sqlalchemy import select
from sqlalchemy.orm import Session

from .models import RolePermission, User

# key -> (label, help, roles it applies to, allowed by default)
CATALOG: dict[str, tuple[str, str, tuple[str, ...]]] = {
    "patients.view": ("View patient records", "Open a patient's chart or record.", ("doctor", "receptionist")),
    "patients.register": ("Register patients", "Create new patient records.", ("receptionist",)),
    "consent.collect": ("Collect recording consent", "Take the patient's signature for audio recording.", ("receptionist",)),
    "encounters.create": ("Start encounters", "Open a visit and record the conversation.", ("doctor",)),
    "referrals.create": ("Create referrals", "Refer a patient to another doctor or specialty.", ("doctor",)),
    "audio.view": ("Play visit recordings", "Listen to the recording of a visit.", ("doctor",)),
    "notes.export": ("Export notes", "Download a note as a file.", ("doctor",)),
}
EDITABLE_ROLES = ("doctor", "receptionist")


def table(db: Session) -> dict[str, dict[str, bool]]:
    """{permission: {role: allowed}} for the editable roles. Roles a permission does not apply to are left out."""
    saved = {(r.role, r.permission): r.allowed for r in db.scalars(select(RolePermission))}
    return {key: {role: saved.get((role, key), True) for role in roles} for key, (_, _, roles) in CATALOG.items()}


def allowed(db: Session, user: User, key: str) -> bool:
    if user.role == "admin":
        return True
    if key not in CATALOG or user.role not in CATALOG[key][2]:
        return False
    row = db.scalar(select(RolePermission).where(RolePermission.role == user.role, RolePermission.permission == key))
    return True if row is None else bool(row.allowed)


def require(db: Session, user: User, key: str) -> None:
    if not allowed(db, user, key):
        raise HTTPException(403, {"code": "permission_denied", "message": f"Your role is not allowed to do this ({CATALOG[key][0].lower()}). Ask an administrator."})


def of_user(db: Session, user: User) -> list[str]:
    return [k for k in CATALOG if allowed(db, user, k)]


# ---------------------------------------------------------------- staff IDs
PREFIX = {"doctor": "DOC", "receptionist": "REC", "admin": "ADM"}


def ensure_staff_codes(db: Session) -> None:
    """Give every user without one the next number of their role (DOC-001, DOC-002, ...). Numbers are never reused or changed."""
    missing = list(db.scalars(select(User).where(User.staff_code.is_(None)).order_by(User.created_at)))
    if not missing:
        return
    top: dict[str, int] = {}
    for code in db.scalars(select(User.staff_code).where(User.staff_code.is_not(None))):
        m = re.fullmatch(r"([A-Z]{3})-(\d+)", code or "")
        if m:
            top[m.group(1)] = max(top.get(m.group(1), 0), int(m.group(2)))
    for user in missing:
        prefix = PREFIX.get(user.role, "USR")
        top[prefix] = top.get(prefix, 0) + 1
        user.staff_code = f"{prefix}-{top[prefix]:03d}"
    db.commit()


def public(db: Session, user: User) -> dict[str, Any]:
    return {"permissions": of_user(db, user)}
