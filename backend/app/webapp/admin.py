"""Administrator routes: user accounts and the activity log."""
from __future__ import annotations

import secrets
from datetime import datetime
from typing import Annotated, Any, Literal

from fastapi import APIRouter, Depends, HTTPException, Request
from pydantic import BaseModel, EmailStr, Field
from sqlalchemy import func, select
from sqlalchemy.orm import Session

from . import permissions, security
from .auth import log_activity, require_role
from .db import get_session
from .models import ActivityLog, User, utcnow

router = APIRouter(prefix="/api/admin", tags=["admin"])
Admin = Annotated[User, Depends(require_role("admin"))]
Db = Annotated[Session, Depends(get_session)]

_WORDS = ("Maple", "River", "Harbor", "Cedar", "Willow", "Summit", "Meadow", "Falcon", "Amber", "Lantern", "Orchard", "Granite", "Juniper", "Compass", "Breeze",
          "Copper", "Timber", "Velvet", "Prairie", "Sparrow", "Cobalt", "Ember", "Glacier", "Hazel", "Indigo", "Marble", "Nimbus", "Olive", "Pebble", "Quartz")


def temporary_password() -> str:
    """Three words and four digits, e.g. 'Cedar-Falcon-Amber-4827'. Meets the password rules; the user must replace it at first sign-in."""
    return "-".join(secrets.choice(_WORDS) for _ in range(3)) + f"-{secrets.randbelow(9000) + 1000}"


def iso(value: datetime | None) -> str | None:
    return value.isoformat() + "Z" if value else None


def admin_view(user: User) -> dict[str, Any]:
    locked = bool(user.locked_until and user.locked_until > utcnow())
    return {"id": user.id, "email": user.email, "full_name": user.full_name, "role": user.role, "specialty": user.specialty, "staff_code": user.staff_code, "is_active": user.is_active,
            "must_change_password": user.must_change_password, "locked": locked, "last_login_at": iso(user.last_login_at), "created_at": iso(user.created_at)}


def _active_admins(db: Session) -> int:
    return db.scalar(select(func.count()).select_from(User).where(User.role == "admin", User.is_active.__eq__(True))) or 0


class CreateUser(BaseModel):
    full_name: str = Field(min_length=2, max_length=120)
    email: EmailStr
    role: Literal["admin", "receptionist", "doctor"]
    specialty: str | None = Field(default=None, max_length=80)


class UpdateUser(BaseModel):
    full_name: str | None = Field(default=None, min_length=2, max_length=120)
    role: Literal["admin", "receptionist", "doctor"] | None = None
    specialty: str | None = Field(default=None, max_length=80)
    is_active: bool | None = None


@router.get("/users")
def list_users(_: Admin, db: Db) -> list[dict[str, Any]]:
    permissions.ensure_staff_codes(db)
    return [admin_view(u) for u in db.scalars(select(User).order_by(User.role, User.full_name))]


@router.post("/users", status_code=201)
def create_user(body: CreateUser, admin: Admin, db: Db, request: Request) -> dict[str, Any]:
    email = body.email.strip().lower()
    if db.scalar(select(User).where(func.lower(User.email) == email)):
        raise HTTPException(409, "An account with this e-mail already exists.")
    password = temporary_password()
    user = User(email=email, full_name=body.full_name.strip(), role=body.role, specialty=(body.specialty or "").strip() or None if body.role == "doctor" else None,
                password_hash=security.hash_password(password), must_change_password=True)
    db.add(user)
    db.commit()
    permissions.ensure_staff_codes(db)
    log_activity(db, "USER_CREATED", admin.id, target=user.id, detail=f"{user.email} as {user.role} ({user.staff_code})", request=request)
    return {"user": admin_view(user), "temporary_password": password}


@router.patch("/users/{user_id}")
def update_user(user_id: str, body: UpdateUser, admin: Admin, db: Db, request: Request) -> dict[str, Any]:
    user = db.get(User, user_id)
    if user is None:
        raise HTTPException(404, "User not found.")
    changes = body.model_dump(exclude_unset=True)
    if user.id == admin.id and (changes.get("is_active") is False or ("role" in changes and changes["role"] != "admin")):
        raise HTTPException(400, "You cannot deactivate or change the role of your own account.")
    removing_admin = user.role == "admin" and user.is_active and (changes.get("is_active") is False or ("role" in changes and changes["role"] != "admin"))
    if removing_admin and _active_admins(db) <= 1:
        raise HTTPException(400, "There must always be at least one active administrator.")
    if "full_name" in changes and changes["full_name"]:
        user.full_name = changes["full_name"].strip()
    if "role" in changes and changes["role"]:
        user.role = changes["role"]
    if user.role != "doctor":
        user.specialty = None
    elif "specialty" in changes:
        user.specialty = (changes["specialty"] or "").strip() or None
    action = "USER_UPDATED"
    if "is_active" in changes and changes["is_active"] is not None and changes["is_active"] != user.is_active:
        user.is_active = changes["is_active"]
        action = "USER_ACTIVATED" if user.is_active else "USER_DEACTIVATED"
    db.commit()
    log_activity(db, action, admin.id, target=user.id, detail=user.email, request=request)
    return admin_view(user)


@router.post("/users/{user_id}/reset-password")
def reset_password(user_id: str, admin: Admin, db: Db, request: Request) -> dict[str, Any]:
    user = db.get(User, user_id)
    if user is None:
        raise HTTPException(404, "User not found.")
    if user.id == admin.id:
        raise HTTPException(400, "Use “Change password” for your own account.")
    password = temporary_password()
    user.password_hash, user.must_change_password, user.failed_attempts, user.locked_until = security.hash_password(password), True, 0, None
    db.commit()
    log_activity(db, "PASSWORD_RESET", admin.id, target=user.id, detail=user.email, request=request)
    return {"user": admin_view(user), "temporary_password": password}


@router.get("/activity")
def activity(_: Admin, db: Db, limit: int = 100) -> list[dict[str, Any]]:
    limit = max(1, min(limit, 500))
    rows = db.scalars(select(ActivityLog).order_by(ActivityLog.at.desc()).limit(limit)).all()
    ids = {r.user_id for r in rows if r.user_id} | {r.target for r in rows if r.target and len(r.target) == 32}
    names = {u.id: (u.full_name, u.email) for u in db.scalars(select(User).where(User.id.in_(ids)))} if ids else {}
    return [{"id": r.id, "at": iso(r.at), "action": r.action, "actor": names.get(r.user_id or "", (None, None))[0], "actor_email": names.get(r.user_id or "", (None, None))[1],
             "target": names.get(r.target or "", (None, None))[0] if r.target else None, "detail": r.detail, "ip": r.ip} for r in rows]
