"""Doctor workspace: live queue and numbers on the dashboard, active visits, history filters, referrals, tasks and analytics."""
from __future__ import annotations

from datetime import timedelta

import pytest
from sqlalchemy import select

from backend.app.webapp import doctor_extra
from backend.app.webapp.models import Appointment, Encounter, User, utcnow
from test_webapp_doctor import RUN, env, login, make_patient, start, to_review, uid  # noqa: F401  (the shared fixtures)


@pytest.fixture()
def x(env):
    env.app.include_router(doctor_extra.router)
    return env


def window():
    return {"start": (utcnow() - timedelta(hours=12)).isoformat() + "Z", "end": (utcnow() + timedelta(hours=12)).isoformat() + "Z"}


def set_status(x, appt_id, status):
    with x.factory() as s:
        s.get(Appointment, appt_id).status = status
        s.commit()


# ------------------------------------------------------------------ dashboard and the live queue
def test_queue_shows_four_in_order_and_moves_up_when_a_visit_is_done(x):
    ids = []
    for i, st in enumerate(["scheduled", "checked_in", "in_room", "scheduled", "scheduled", "checked_in"]):
        pid, aid = make_patient(x, mrn=f"PAT-10000{i}", name=f"Pat{i}", status=st)
        ids.append(aid)
        with x.factory() as s:
            s.get(Appointment, aid).scheduled_at = utcnow() + timedelta(minutes=10 * (i + 1))
            if st == "checked_in":
                s.get(Appointment, aid).checked_in_at = utcnow() - timedelta(minutes=7 + i)
            s.commit()
    c = login(x)
    d = c.get("/api/doctor/dashboard", params=window()).json()
    assert [q["patient"]["name"] for q in d["queue"]] == ["Pat2 Raman", "Pat5 Raman", "Pat1 Raman", "Pat0 Raman"]       # in the room, then waiting (longest first), then by time
    assert d["queue_more"] == 2 and [q["position"] for q in d["queue"]] == [0, 1, 2, 3]
    assert d["queue"][1]["wait_min"] >= 7 and d["queue"][0]["wait_min"] is None
    assert d["kpis"]["appointments"] == 6 and d["kpis"]["waiting"] == 2 and d["kpis"]["completed"] == 0
    set_status(x, ids[2], "completed")                                                 # the visit in the room is finished
    d = c.get("/api/doctor/dashboard", params=window()).json()
    assert [q["patient"]["name"] for q in d["queue"]] == ["Pat5 Raman", "Pat1 Raman", "Pat0 Raman", "Pat3 Raman"]     # everyone moves up, the next one enters
    assert d["queue_more"] == 1 and d["kpis"]["completed"] == 1


def test_dashboard_counts_reviews_active_visits_and_referrals(x):
    _, a1 = make_patient(x)
    c = login(x)
    e = start(c, a1).json()["id"]
    d = c.get("/api/doctor/dashboard", params=window()).json()
    assert d["kpis"]["active"] == 1 and d["kpis"]["pending_review"] == 0
    to_review(c, x, e)
    d = c.get("/api/doctor/dashboard", params=window()).json()
    assert d["kpis"]["pending_review"] == 1 and d["kpis"]["active"] == 0
    assert any(t["kind"] == "review_soap" and t["link"] == f"/doctor/visit/{e}" for t in d["tasks"])
    assert c.get("/api/doctor/counts").json() == {"review": 1, "active": 0, "referrals": 0, "tasks": 1}
    assert [v["id"] for v in c.get("/api/doctor/active").json()] == [e]


def test_workspace_routes_are_for_doctors_only(x):
    front = login(x, "front@clinic.org")
    for path in ("/api/doctor/dashboard", "/api/doctor/history", "/api/doctor/referrals", "/api/doctor/tasks", "/api/doctor/analytics", "/api/doctor/counts"):
        assert front.get(path, params=window()).status_code == 403, path


# ------------------------------------------------------------------ history
def test_history_filters_by_period_patient_and_status_and_hides_open_and_cancelled(x):
    pid, appt = make_patient(x)
    c = login(x)
    e = start(c, appt).json()["id"]
    assert c.get("/api/doctor/history").json() == []                                      # an open visit is not history yet
    to_review(c, x, e)
    c.post(f"/api/doctor/encounters/{e}/sign", json={"confirm": True})
    with x.factory() as s:
        for days, name in ((3, "Old cough"), (40, "Older rash")):
            s.add(Encounter(patient_id=pid, doctor_id=uid(x), status="signed", chief_complaint=name, started_at=utcnow() - timedelta(days=days), signed_at=utcnow() - timedelta(days=days), duration_s=600))
        s.add(Encounter(patient_id=pid, doctor_id=uid(x), status="cancelled", chief_complaint="Discarded"))
        s.commit()
    rows = c.get("/api/doctor/history").json()
    assert sorted(r["chief_complaint"] or "" for r in rows) == sorted(["Cough for two weeks", "Old cough", "Older rash"]) and all(r["status"] != "cancelled" for r in rows)
    week = c.get("/api/doctor/history", params={"start": (utcnow() - timedelta(days=7)).isoformat() + "Z", "end": (utcnow() + timedelta(days=1)).isoformat() + "Z"}).json()
    assert len(week) == 2
    assert [r["chief_complaint"] for r in c.get("/api/doctor/history", params={"q": "older"}).json()] == ["Older rash"]
    assert len(c.get("/api/doctor/history", params={"status": "review"}).json()) == 0
    first = c.get(f"/api/doctor/encounters/{e}").json()
    assert first["has_summary"] is True and first["has_transcript"] is True


def test_the_length_of_the_conversation_is_kept_from_the_transcript(x):
    _, appt = make_patient(x)
    c = login(x)
    e = start(c, appt).json()["id"]
    c.post(f"/api/doctor/encounters/{e}/run", json={"run_id": RUN, "source": "upload"})
    x.progress.finish()
    x.progress.results[RUN]["utterances"] = [{"text": "a", "end_seconds": 20.5}, {"text": "b", "end_seconds": 431.2}]
    assert c.get(f"/api/doctor/encounters/{e}").json()["duration_s"] == 431


# ------------------------------------------------------------------ referrals
def test_referral_lifecycle_between_two_doctors(x):
    with x.factory() as s:
        s.scalar(select(User).where(User.email == "doc2@clinic.org")).specialty = "Cardiology"
        s.commit()
    pid, _ = make_patient(x)
    a, b = login(x), login(x, "doc2@clinic.org")
    body = {"patient_id": pid, "to_specialty": "Cardiology", "reason": "Possible arrhythmia", "urgency": "urgent"}
    r = a.post("/api/doctor/referrals", json=body)
    assert r.status_code == 201 and r.json()["status"] == "pending" and r.json()["direction"] == "sent" and r.json()["can_cancel"] is True
    rid = r.json()["id"]
    got = b.get("/api/doctor/referrals", params={"box": "received"}).json()                 # found by specialty, no doctor was named
    assert [g["id"] for g in got] == [rid] and got[0]["can_decide"] is True and b.get("/api/doctor/counts").json()["referrals"] == 1
    assert a.post(f"/api/doctor/referrals/{rid}/decide", json={"decision": "approve"}).status_code == 403    # not by the sender
    assert b.get(f"/api/doctor/patients/{pid}").status_code == 403                          # no access yet
    ok = b.post(f"/api/doctor/referrals/{rid}/decide", json={"decision": "approve", "note": "Next Tuesday"})
    assert ok.json()["status"] == "approved" and ok.json()["decision_note"] == "Next Tuesday"
    assert b.get(f"/api/doctor/patients/{pid}").json()["access_type"] == "shared"          # approving gives shared access to the patient
    assert b.post(f"/api/doctor/referrals/{rid}/decide", json={"decision": "reject"}).status_code == 409
    assert a.post(f"/api/doctor/referrals/{rid}/cancel").status_code == 409                 # too late to cancel
    assert any(t["kind"] == "referral_followup" for t in a.get("/api/doctor/tasks").json())
    assert a.post(f"/api/doctor/referrals/{rid}/complete").json()["status"] == "completed"
    assert not any(t["kind"] == "referral_followup" for t in a.get("/api/doctor/tasks").json())


def test_referral_rules(x):
    pid, _ = make_patient(x)
    other, _ = make_patient(x, doctor="doc2@clinic.org", mrn="PAT-100002", name="Noah")
    a, b = login(x), login(x, "doc2@clinic.org")
    base = {"patient_id": pid, "to_specialty": "Cardiology", "reason": "Murmur"}
    assert a.post("/api/doctor/referrals", json={**base, "to_specialty": "Astrology"}).status_code == 422
    assert a.post("/api/doctor/referrals", json={**base, "patient_id": other}).status_code == 403          # only your own patients
    assert a.post("/api/doctor/referrals", json={**base, "to_doctor_id": uid(x)}).status_code == 422        # not to yourself
    assert a.post("/api/doctor/referrals", json={**base, "reason": "x"}).status_code == 422
    rid = a.post("/api/doctor/referrals", json={**base, "to_doctor_id": uid(x, "doc2@clinic.org")}).json()["id"]
    assert b.post(f"/api/doctor/referrals/{rid}/decide", json={"decision": "reject", "note": "No capacity"}).json()["status"] == "rejected"
    assert b.get(f"/api/doctor/patients/{pid}").status_code == 403                                           # rejecting grants nothing
    rid2 = a.post("/api/doctor/referrals", json=base).json()["id"]
    assert a.post(f"/api/doctor/referrals/{rid2}/cancel").json()["status"] == "cancelled"
    assert b.post(f"/api/doctor/referrals/{rid2}/cancel").status_code in (404, 409)


# ------------------------------------------------------------------ tasks
def test_tasks_written_by_the_doctor_are_private_and_can_be_finished(x):
    pid, _ = make_patient(x)
    a, b = login(x), login(x, "doc2@clinic.org")
    t = a.post("/api/doctor/tasks", json={"title": "Call Priya about the blood test", "kind": "callback", "patient_id": pid})
    assert t.status_code == 201 and t.json()["patient"]["mrn"] == "PAT-100001" and t.json()["auto"] is False
    assert b.get("/api/doctor/tasks").json() == []
    assert b.post(f"/api/doctor/tasks/{t.json()['id']}/done").status_code == 404
    overdue = a.post("/api/doctor/tasks", json={"title": "Chase the X-ray", "due_at": (utcnow() - timedelta(days=1)).isoformat() + "Z"}).json()
    assert overdue["priority"] == "high"
    assert [i["title"] for i in a.get("/api/doctor/tasks").json()][0] == "Chase the X-ray"                      # the overdue one comes first
    assert a.post(f"/api/doctor/tasks/{t.json()['id']}/done").json() == {"done": True}
    assert [i["title"] for i in a.get("/api/doctor/tasks").json()] == ["Chase the X-ray"]
    assert a.delete(f"/api/doctor/tasks/{overdue['id']}").json() == {"deleted": True}
    other, _ = make_patient(x, doctor="doc2@clinic.org", mrn="PAT-100002", name="Noah")
    assert a.post("/api/doctor/tasks", json={"title": "Call back", "patient_id": other}).status_code == 403


# ------------------------------------------------------------------ analytics
def test_analytics_numbers(x):
    pid, appt = make_patient(x)
    c = login(x)
    e = start(c, appt).json()["id"]
    to_review(c, x, e)
    c.post(f"/api/doctor/encounters/{e}/sign", json={"confirm": True})
    with x.factory() as s:
        s.get(Encounter, e).duration_s = 600
        s.add(Encounter(patient_id=pid, doctor_id=uid(x), status="signed", note_json="{}", duration_s=1200, started_at=utcnow() - timedelta(days=2), signed_at=utcnow()))
        s.add(Encounter(patient_id=pid, doctor_id=uid(x), status="review", note_json="{}", started_at=utcnow() - timedelta(days=1)))
        s.add(Encounter(patient_id=pid, doctor_id=uid(x), status="signed", note_json="{}", started_at=utcnow() - timedelta(days=60), signed_at=utcnow()))      # outside the period
        s.commit()
    a = c.get("/api/doctor/analytics", params={"start": (utcnow() - timedelta(days=7)).isoformat() + "Z", "end": (utcnow() + timedelta(days=1)).isoformat() + "Z", "tz": 330}).json()
    assert (a["encounters"], a["notes_signed"], a["notes_waiting"], a["notes_generated"], a["patients_seen"]) == (3, 2, 1, 3, 1)
    assert a["avg_encounter_min"] == 15.0 and a["hours_saved"] == round(2 * (12 - 3) / 60, 1)
    assert sum(d["count"] for d in a["per_day"]) == 3 and len(a["per_day"]) >= 8 and a["assumption"] == {"manual_min": 12, "review_min": 3}
    assert c.get("/api/doctor/analytics", params={"start": "2026-01-02", "end": "2026-01-01"}).status_code == 422
