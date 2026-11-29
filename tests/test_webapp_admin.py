"""Administrator routes: create / update / reset users, the guards that protect the last admin, and the activity log."""
from __future__ import annotations

import pytest
from fastapi import FastAPI
from fastapi.testclient import TestClient
from sqlalchemy import create_engine, select
from sqlalchemy.orm import sessionmaker
from sqlalchemy.pool import StaticPool

from backend.app.webapp import admin, auth, security
from backend.app.webapp.db import Base, get_session
from backend.app.webapp.models import User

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
    app.include_router(admin.router)
    app.dependency_overrides[get_session] = override
    with factory() as s:
        for email, role in [("admin@clinic.org", "admin"), ("doc@clinic.org", "doctor")]:
            s.add(User(email=email, full_name=email.split("@")[0], role=role, password_hash=security.hash_password(GOOD), must_change_password=False))
        s.commit()
    return app, factory


def client_as(app, email):
    c = TestClient(app)
    assert c.post("/api/auth/login", json={"email": email, "password": GOOD}).status_code == 200
    return c


def test_only_admin_can_use_admin_routes(env):
    app, _ = env
    assert TestClient(app).get("/api/admin/users").status_code == 401
    assert client_as(app, "doc@clinic.org").get("/api/admin/users").status_code == 403


def test_create_user_gives_a_one_time_password_that_must_be_changed(env):
    app, _ = env
    c = client_as(app, "admin@clinic.org")
    r = c.post("/api/admin/users", json={"full_name": "Maya Patel", "email": "Maya@Clinic.org", "role": "doctor", "specialty": "Internal medicine"})
    assert r.status_code == 201
    body = r.json()
    assert body["user"]["email"] == "maya@clinic.org" and body["user"]["specialty"] == "Internal medicine"
    assert security.password_problem(body["temporary_password"], "maya@clinic.org") is None
    new = TestClient(app)
    login = new.post("/api/auth/login", json={"email": "maya@clinic.org", "password": body["temporary_password"]})
    assert login.status_code == 200 and login.json()["must_change_password"] is True
    assert "temporary_password" not in c.get("/api/admin/users").text          # never listed again


def test_duplicate_email_and_bad_input(env):
    app, _ = env
    c = client_as(app, "admin@clinic.org")
    assert c.post("/api/admin/users", json={"full_name": "X Y", "email": "DOC@clinic.org", "role": "doctor"}).status_code == 409
    assert c.post("/api/admin/users", json={"full_name": "X Y", "email": "not-an-email", "role": "doctor"}).status_code == 422
    assert c.post("/api/admin/users", json={"full_name": "X Y", "email": "a@b.org", "role": "superuser"}).status_code == 422


def test_deactivate_blocks_sign_in_and_reactivate_restores(env):
    app, factory = env
    c = client_as(app, "admin@clinic.org")
    with factory() as s:
        doc_id = s.scalar(select(User).where(User.email == "doc@clinic.org")).id
    assert c.patch(f"/api/admin/users/{doc_id}", json={"is_active": False}).json()["is_active"] is False
    assert TestClient(app).post("/api/auth/login", json={"email": "doc@clinic.org", "password": GOOD}).status_code == 401
    c.patch(f"/api/admin/users/{doc_id}", json={"is_active": True})
    assert TestClient(app).post("/api/auth/login", json={"email": "doc@clinic.org", "password": GOOD}).status_code == 200


def test_admin_cannot_lock_themselves_out(env):
    app, factory = env
    c = client_as(app, "admin@clinic.org")
    with factory() as s:
        me = s.scalar(select(User).where(User.email == "admin@clinic.org")).id
    assert c.patch(f"/api/admin/users/{me}", json={"is_active": False}).status_code == 400
    assert c.patch(f"/api/admin/users/{me}", json={"role": "doctor"}).status_code == 400
    assert c.post(f"/api/admin/users/{me}/reset-password").status_code == 400


def test_a_second_admin_can_be_deactivated_but_the_acting_admin_stays(env):
    app, factory = env
    c = client_as(app, "admin@clinic.org")
    c.post("/api/admin/users", json={"full_name": "Second Admin", "email": "second@clinic.org", "role": "admin"})
    with factory() as s:
        second = s.scalar(select(User).where(User.email == "second@clinic.org")).id
        first = s.scalar(select(User).where(User.email == "admin@clinic.org")).id
    assert c.patch(f"/api/admin/users/{second}", json={"is_active": False}).status_code == 200
    assert c.patch(f"/api/admin/users/{first}", json={"is_active": False}).status_code == 400      # now the only active admin


def test_reset_password_unlocks_and_forces_change(env):
    app, factory = env
    c = client_as(app, "admin@clinic.org")
    for _ in range(security.MAX_FAILED_ATTEMPTS):
        TestClient(app).post("/api/auth/login", json={"email": "doc@clinic.org", "password": "wrong-Password-1"})
    with factory() as s:
        doc = s.scalar(select(User).where(User.email == "doc@clinic.org"))
        assert doc.locked_until is not None
        doc_id = doc.id
    r = c.post(f"/api/admin/users/{doc_id}/reset-password").json()
    assert r["user"]["locked"] is False and r["user"]["must_change_password"] is True
    assert TestClient(app).post("/api/auth/login", json={"email": "doc@clinic.org", "password": r["temporary_password"]}).status_code == 200
    assert TestClient(app).post("/api/auth/login", json={"email": "doc@clinic.org", "password": GOOD}).status_code == 401


def test_activity_log_lists_admin_actions_with_names(env):
    app, _ = env
    c = client_as(app, "admin@clinic.org")
    c.post("/api/admin/users", json={"full_name": "Jordan Ellis", "email": "jordan@clinic.org", "role": "receptionist"})
    rows = c.get("/api/admin/activity").json()
    created = next(r for r in rows if r["action"] == "USER_CREATED")
    assert created["actor"] == "admin" and created["target"] == "Jordan Ellis"
    assert all("temporary" not in (r["detail"] or "").lower() for r in rows)
