"""Sign-in, lockout, password rules, sessions and role guards, on an in-memory database (no Azure, no other backend code)."""
from __future__ import annotations

import pytest
from fastapi import Depends, FastAPI
from fastapi.testclient import TestClient
from sqlalchemy import create_engine, select
from sqlalchemy.orm import Session, sessionmaker
from sqlalchemy.pool import StaticPool

from backend.app.webapp import auth, security
from backend.app.webapp.db import Base, get_session
from backend.app.webapp.models import ActivityLog, User

GOOD = "Clinic-Pass-2026"


@pytest.fixture()
def env():
    engine = create_engine("sqlite://", connect_args={"check_same_thread": False}, poolclass=StaticPool)
    Base.metadata.create_all(engine)
    factory = sessionmaker(bind=engine, expire_on_commit=False)

    def override():
        with factory() as s:
            yield s

    app = FastAPI()
    app.include_router(auth.router)

    @app.get("/api/test/doctor")
    def doctor_only(user: User = Depends(auth.require_role("doctor"))):
        return {"ok": user.email}

    @app.get("/api/test/admin")
    def admin_only(user: User = Depends(auth.require_role("admin"))):
        return {"ok": user.email}

    app.dependency_overrides[get_session] = override
    with factory() as s:
        for email, role, must in [("doc@clinic.org", "doctor", False), ("admin@clinic.org", "admin", False), ("new@clinic.org", "receptionist", True)]:
            s.add(User(email=email, full_name=email.split("@")[0], role=role, password_hash=security.hash_password(GOOD), must_change_password=must))
        s.commit()
    return TestClient(app), factory


def login(client, email="doc@clinic.org", password=GOOD):
    return client.post("/api/auth/login", json={"email": email, "password": password})


def test_login_sets_cookie_and_returns_user(env):
    client, _ = env
    r = login(client)
    assert r.status_code == 200 and r.json()["role"] == "doctor"
    assert "httponly" in r.headers["set-cookie"].lower()
    assert client.get("/api/auth/me").json()["email"] == "doc@clinic.org"


def test_wrong_password_and_unknown_user_give_the_same_message(env):
    client, _ = env
    a, b = login(client, password="wrong-Password-1"), login(client, email="nobody@clinic.org")
    assert a.status_code == b.status_code == 401 and a.json() == b.json()


def test_lockout_after_repeated_failures(env):
    client, factory = env
    for _ in range(security.MAX_FAILED_ATTEMPTS):
        assert login(client, password="wrong-Password-1").status_code == 401
    assert login(client).status_code == 429            # even the right password is refused while locked
    with factory() as s:
        assert s.scalar(select(User).where(User.email == "doc@clinic.org")).locked_until is not None


def test_requires_sign_in_and_role(env):
    client, _ = env
    assert client.get("/api/test/doctor").status_code == 401
    login(client)
    assert client.get("/api/test/doctor").status_code == 200
    assert client.get("/api/test/admin").status_code == 403


def test_first_login_requires_password_change(env):
    client, _ = env
    login(client, email="new@clinic.org")
    assert client.get("/api/auth/me").json()["must_change_password"] is True
    assert client.get("/api/test/doctor").status_code == 403
    assert client.post("/api/auth/change-password", json={"current_password": GOOD, "new_password": "short"}).status_code == 400
    r = client.post("/api/auth/change-password", json={"current_password": GOOD, "new_password": "Another-Pass-2027"})
    assert r.status_code == 200 and r.json()["must_change_password"] is False
    assert login(client, email="new@clinic.org", password="Another-Pass-2027").status_code == 200


def test_logout_ends_the_session(env):
    client, _ = env
    login(client)
    client.post("/api/auth/logout")
    assert client.get("/api/auth/me").status_code == 401


def test_tampered_token_is_rejected(env):
    client, _ = env
    login(client)
    token = client.cookies.get(security.COOKIE_NAME)
    client.cookies.clear()
    client.cookies.set(security.COOKIE_NAME, token[:-3] + "abc")
    assert client.get("/api/auth/me").status_code == 401


def test_deactivated_user_is_signed_out(env):
    client, factory = env
    login(client)
    with factory() as s:
        u = s.scalar(select(User).where(User.email == "doc@clinic.org"))
        u.is_active = False
        s.commit()
    assert client.get("/api/auth/me").status_code == 401


def test_activity_is_recorded_without_passwords(env):
    client, factory = env
    login(client, password="wrong-Password-1")
    login(client)
    with factory() as s:
        rows = s.scalars(select(ActivityLog)).all()
    assert {r.action for r in rows} == {"LOGIN_FAILED", "LOGIN_SUCCESS"}
    assert all("Password" not in (r.detail or "") for r in rows)


def test_password_policy():
    assert security.password_problem("short1A") is not None
    assert security.password_problem("alllowercase123") is not None
    assert security.password_problem("Valid-Password-1") is None
    assert security.password_problem("Maya.patel-2026Xx", "maya.patel@clinic.org") is not None
