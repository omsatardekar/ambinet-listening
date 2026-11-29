"""Sign-in, sign-out, the current user, and the guards other routes use (`current_user`, `require_role`)."""
from __future__ import annotations

import logging
import os
from datetime import timedelta
from typing import Annotated, Any

from fastapi import APIRouter, Depends, HTTPException, Request, Response
from pydantic import BaseModel, Field
from sqlalchemy import func, select
from sqlalchemy.orm import Session

from . import security
from .db import get_session
from .models import ROLES, ActivityLog, User, utcnow

logger = logging.getLogger("ambient_demo.auth")
router = APIRouter(prefix="/api/auth", tags=["auth"])

GENERIC_FAIL = "Incorrect e-mail or password."


# ---------------------------------------------------------------- helpers
def log_activity(db: Session, action: str, user_id: str | None = None, target: str | None = None, detail: str | None = None, request: Request | None = None) -> None:
    ip = request.client.host if request is not None and request.client else None
    db.add(ActivityLog(user_id=user_id, action=action, target=target, detail=detail, ip=ip))
    db.commit()


def log_once(db: Session, action: str, user_id: str, target: str, detail: str, request: Request | None = None, minutes: int = 15) -> None:
    """Record a "viewed" event, but not again for the same person, record and place within a few minutes (a screen that refreshes would otherwise fill the log)."""
    since = utcnow() - timedelta(minutes=minutes)
    if db.scalar(select(ActivityLog.id).where(ActivityLog.user_id == user_id, ActivityLog.action == action, ActivityLog.target == target, ActivityLog.detail == detail, ActivityLog.at >= since).limit(1)):
        return
    log_activity(db, action, user_id, target=target, detail=detail, request=request)


def public_user(user: User, db: Session | None = None) -> dict[str, Any]:
    out = {"id": user.id, "email": user.email, "full_name": user.full_name, "role": user.role, "specialty": user.specialty,
           "must_change_password": user.must_change_password, "staff_code": user.staff_code}
    if db is not None:
        from . import permissions
        if user.staff_code is None:
            permissions.ensure_staff_codes(db)
            out["staff_code"] = user.staff_code
        out["permissions"] = permissions.of_user(db, user)
    return out


def _set_cookie(response: Response, request: Request, token: str) -> None:
    secure = os.getenv("COOKIE_SECURE", "").lower() in ("1", "true") or request.url.scheme == "https"
    response.set_cookie(security.COOKIE_NAME, token, httponly=True, samesite="lax", secure=secure, path="/", max_age=security.IDLE_MINUTES * 60)


def _clear_cookie(response: Response) -> None:
    response.delete_cookie(security.COOKIE_NAME, path="/")


# ---------------------------------------------------------------- guards
def _user_from_request(request: Request, response: Response, db: Session) -> User:
    session = security.read_token(request.cookies.get(security.COOKIE_NAME))
    if session is None:
        raise HTTPException(401, "Please sign in.")
    user = db.get(User, session[0])
    if user is None or not user.is_active:
        raise HTTPException(401, "Please sign in.")
    _set_cookie(response, request, security.issue_token(user.id, session[1]))     # sliding idle timeout
    return user


def session_user(request: Request, response: Response, db: Annotated[Session, Depends(get_session)]) -> User:
    """Any signed-in user, including one who still has to choose a new password."""
    return _user_from_request(request, response, db)


def current_user(user: Annotated[User, Depends(session_user)]) -> User:
    if user.must_change_password:
        raise HTTPException(403, "password_change_required")
    return user


def require_role(*roles: str):
    unknown = set(roles) - set(ROLES)
    assert not unknown, f"unknown role {unknown}"

    def guard(user: Annotated[User, Depends(current_user)]) -> User:
        if user.role not in roles:
            raise HTTPException(403, "You do not have access to this.")
        return user

    return guard


# ---------------------------------------------------------------- routes
class LoginBody(BaseModel):
    email: str = Field(min_length=3, max_length=254)
    password: str = Field(min_length=1, max_length=256)


class ChangePasswordBody(BaseModel):
    current_password: str = Field(min_length=1, max_length=256)
    new_password: str = Field(min_length=1, max_length=256)


@router.post("/login")
def login(body: LoginBody, request: Request, response: Response, db: Annotated[Session, Depends(get_session)]) -> dict[str, Any]:
    email = body.email.strip().lower()
    user = db.scalar(select(User).where(func.lower(User.email) == email))
    now = utcnow()
    if user is not None and user.locked_until and user.locked_until > now:
        security.verify_password(body.password, None)                       # keep the timing the same
        log_activity(db, "LOGIN_BLOCKED_LOCKED", user.id, request=request)
        raise HTTPException(429, "Too many failed attempts. Try again in a few minutes.")
    ok = security.verify_password(body.password, user.password_hash if user else None)
    if not ok or user is None or not user.is_active:
        if user is not None:
            user.failed_attempts += 1
            if user.failed_attempts >= security.MAX_FAILED_ATTEMPTS:
                user.locked_until = now + timedelta(minutes=security.LOCK_MINUTES)
                user.failed_attempts = 0
            db.commit()
        log_activity(db, "LOGIN_FAILED", user.id if user else None, detail=None if user else "unknown e-mail", request=request)
        raise HTTPException(401, GENERIC_FAIL)
    user.failed_attempts, user.locked_until, user.last_login_at = 0, None, now
    db.commit()
    log_activity(db, "LOGIN_SUCCESS", user.id, request=request)
    _set_cookie(response, request, security.issue_token(user.id))
    return public_user(user, db)


@router.post("/logout")
def logout(request: Request, response: Response, db: Annotated[Session, Depends(get_session)]) -> dict[str, bool]:
    session = security.read_token(request.cookies.get(security.COOKIE_NAME))
    if session:
        log_activity(db, "LOGOUT", session[0], request=request)
    _clear_cookie(response)
    return {"ok": True}


@router.get("/me")
def me(user: Annotated[User, Depends(session_user)], db: Annotated[Session, Depends(get_session)]) -> dict[str, Any]:
    return public_user(user, db)


@router.post("/change-password")
def change_password(body: ChangePasswordBody, request: Request, user: Annotated[User, Depends(session_user)], db: Annotated[Session, Depends(get_session)]) -> dict[str, Any]:
    if not security.verify_password(body.current_password, user.password_hash):
        raise HTTPException(400, "The current password is not correct.")
    if body.new_password == body.current_password:
        raise HTTPException(400, "Choose a password you have not used before.")
    problem = security.password_problem(body.new_password, user.email)
    if problem:
        raise HTTPException(400, problem)
    user.password_hash = security.hash_password(body.new_password)
    user.must_change_password = False
    db.commit()
    log_activity(db, "PASSWORD_CHANGED", user.id, request=request)
    return public_user(user, db)


# ---------------------------------------------------------------- first administrator
def ensure_bootstrap_admin(db: Session) -> None:
    """When the user table is empty, create the first administrator from ADMIN_BOOTSTRAP_EMAIL / ADMIN_BOOTSTRAP_PASSWORD (must change the password at first sign-in)."""
    if db.scalar(select(func.count()).select_from(User)):
        return
    email = os.getenv("ADMIN_BOOTSTRAP_EMAIL", "").strip().lower()
    password = os.getenv("ADMIN_BOOTSTRAP_PASSWORD", "")
    if not email or not password:
        logger.warning("No users exist and ADMIN_BOOTSTRAP_EMAIL / ADMIN_BOOTSTRAP_PASSWORD are not set: nobody can sign in yet.")
        return
    problem = security.password_problem(password, email)
    if problem:
        logger.error("ADMIN_BOOTSTRAP_PASSWORD rejected: %s", problem)
        return
    db.add(User(email=email, full_name=os.getenv("ADMIN_BOOTSTRAP_NAME", "Administrator"), role="admin", password_hash=security.hash_password(password), must_change_password=True))
    db.commit()
    logger.info("Created the first administrator account %s", email)
