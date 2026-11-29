"""Passwords and session tokens.

* Passwords are hashed with argon2id; the hash never leaves the server.
* A session is a signed token (HS256) in an httpOnly cookie. It expires after SESSION_IDLE_MINUTES of inactivity (renewed on every request) and
  after SESSION_MAX_HOURS in any case. The role is read from the database on every request, never from the token.
"""
from __future__ import annotations

import logging
import os
import re
import secrets
import time

import jwt
from argon2 import PasswordHasher
from argon2.exceptions import InvalidHashError, VerificationError, VerifyMismatchError

logger = logging.getLogger("ambient_demo.security")

_hasher = PasswordHasher()
# A real hash to compare against when the e-mail is unknown, so unknown and known accounts take the same time.
_DUMMY_HASH = _hasher.hash("not-a-real-password")

COOKIE_NAME = "ac_session"
IDLE_MINUTES = int(os.getenv("SESSION_IDLE_MINUTES", "15"))
MAX_HOURS = int(os.getenv("SESSION_MAX_HOURS", "10"))
MAX_FAILED_ATTEMPTS = int(os.getenv("LOGIN_MAX_FAILED_ATTEMPTS", "5"))
LOCK_MINUTES = int(os.getenv("LOGIN_LOCK_MINUTES", "15"))

_secret = os.getenv("JWT_SECRET", "").strip()
if not _secret:
    _secret = secrets.token_urlsafe(48)
    logger.warning("JWT_SECRET is not set: using a temporary key. Everyone is signed out whenever the server restarts. Set JWT_SECRET in .env.")


def hash_password(password: str) -> str:
    return _hasher.hash(password)


def verify_password(password: str, password_hash: str | None) -> bool:
    try:
        return _hasher.verify(password_hash or _DUMMY_HASH, password) and password_hash is not None
    except (VerifyMismatchError, VerificationError, InvalidHashError):
        return False


def password_problem(password: str, email: str = "") -> str | None:
    """None when the password is acceptable, otherwise the reason (shown to the user)."""
    if len(password) < 10:
        return "Use at least 10 characters."
    if len(password) > 128:
        return "Use at most 128 characters."
    if not (re.search(r"[a-z]", password) and re.search(r"[A-Z]", password) and re.search(r"\d", password)):
        return "Use a mix of upper-case letters, lower-case letters and numbers."
    local = email.split("@")[0].lower()
    if len(local) >= 4 and local in password.lower():
        return "The password must not contain your e-mail name."
    return None


def issue_token(user_id: str, started_at: float | None = None) -> str:
    now = time.time()
    started = started_at or now
    exp = min(now + IDLE_MINUTES * 60, started + MAX_HOURS * 3600)
    return jwt.encode({"sub": user_id, "iat": int(now), "start": int(started), "exp": int(exp)}, _secret, algorithm="HS256")


def read_token(token: str | None) -> tuple[str, float] | None:
    """(user id, session start) of a valid token, otherwise None."""
    if not token:
        return None
    try:
        data = jwt.decode(token, _secret, algorithms=["HS256"], options={"require": ["exp", "sub", "start"]})
    except jwt.PyJWTError:
        return None
    return str(data["sub"]), float(data["start"])
