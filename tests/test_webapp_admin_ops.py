"""Administrator workspace: dashboard, role permissions, patient records (duplicates, merge, corrections), consent records, referral approvals, the audit trail and AI monitoring."""
from __future__ import annotations

import json
from datetime import timedelta

import pytest
from sqlalchemy import select

from backend.app.webapp import admin, admin_audit, admin_ops, doctor_extra, permissions
from backend.app.webapp.models import ActivityLog, Consent, Encounter, Patient, PatientDoctorAccess, Referral, User, utcnow
from test_webapp_doctor import RUN, env, login, make_patient, start, to_review, uid  # noqa: F401  (the shared fixtures)


@pytest.fixture()
def x(env):
    for r in (admin.router, admin_ops.router, admin_audit.router, doctor_extra.router):
        env.app.include_router(r)
    return env


def window():
    return {"start": (utcnow() - timedelta(hours=12)).isoformat() + "Z", "end": (utcnow() + timedelta(hours=12)).isoformat() + "Z"}


def adm(x):
    return login(x, "admin@clinic.org")


def actions(x):
    with x.factory() as s:
        return [a.action for a in s.scalars(select(ActivityLog).order_by(ActivityLog.at))]


# ------------------------------------------------------------------ access and staff IDs
def test_only_admins_reach_the_workspace(x):
    for path in ("/api/admin/dashboard", "/api/admin/patients", "/api/admin/consents", "/api/admin/referrals", "/api/admin/audit", "/api/admin/permissions"):
        assert login(x, "doc@clinic.org").get(path, params=window()).status_code == 403
        assert login(x, "front@clinic.org").get(path, params=window()).status_code == 403


def test_staff_get_ids_by_role_that_do_not_change(x):
    users = adm(x).get("/api/admin/users").json()
    codes = {u["email"]: u["staff_code"] for u in users}
    assert codes["doc@clinic.org"] == "DOC-001" and codes["doc2@clinic.org"] == "DOC-002" and codes["front@clinic.org"] == "REC-001" and codes["admin@clinic.org"] == "ADM-001"
    r = adm(x).post("/api/admin/users", json={"full_name": "Dr. New Doctor", "email": "new@clinic.org", "role": "doctor"})
    assert r.json()["user"]["staff_code"] == "DOC-003"
    assert {u["email"]: u["staff_code"] for u in adm(x).get("/api/admin/users").json()}["doc@clinic.org"] == "DOC-001"
    assert login(x, "doc@clinic.org").get("/api/auth/me").json()["staff_code"] == "DOC-001"


# ------------------------------------------------------------------ permissions
def test_a_switched_off_permission_is_enforced_on_the_server(x):
    pid, appt = make_patient(x)
    c, a = login(x), adm(x)
    assert "referrals.create" in c.get("/api/auth/me").json()["permissions"]
    r = a.put("/api/admin/permissions", json={"role": "doctor", "permission": "referrals.create", "allowed": False})
    assert r.status_code == 200
    body = {"patient_id": pid, "to_specialty": "Cardiology", "reason": "Chest pain"}
    denied = c.post("/api/doctor/referrals", json=body)
    assert denied.status_code == 403 and denied.json()["detail"]["code"] == "permission_denied"
    assert "referrals.create" not in c.get("/api/auth/me").json()["permissions"]
    a.put("/api/admin/permissions", json={"role": "doctor", "permission": "referrals.create", "allowed": True})
    assert c.post("/api/doctor/referrals", json=body).status_code == 201
    assert actions(x).count("PERMISSION_CHANGED") == 2


def test_starting_visits_and_exporting_and_chart_follow_permissions(x):
    pid, appt = make_patient(x)
    c, a = login(x), adm(x)
    a.put("/api/admin/permissions", json={"role": "doctor", "permission": "encounters.create", "allowed": False})
    assert start(c, appt).status_code == 403
    a.put("/api/admin/permissions", json={"role": "doctor", "permission": "encounters.create", "allowed": True})
    enc = start(c, appt).json()["id"]
    to_review(c, x, enc)
    assert c.get(f"/api/doctor/encounters/{enc}/export").status_code == 200
    a.put("/api/admin/permissions", json={"role": "doctor", "permission": "notes.export", "allowed": False})
    assert c.get(f"/api/doctor/encounters/{enc}/export").status_code == 403
    a.put("/api/admin/permissions", json={"role": "doctor", "permission": "patients.view", "allowed": False})
    assert c.get(f"/api/doctor/patients/{pid}").status_code == 403


def test_permissions_only_apply_to_the_roles_they_belong_to(x):
    r = adm(x).put("/api/admin/permissions", json={"role": "receptionist", "permission": "encounters.create", "allowed": False})
    assert r.status_code == 422
    table = adm(x).get("/api/admin/permissions").json()
    assert {i["key"] for i in table["items"]} >= {"patients.view", "audio.view", "notes.export", "referrals.create", "encounters.create"}


def test_export_gives_the_note_and_the_audio_is_only_served_when_it_exists(x):
    _, appt = make_patient(x)
    c = login(x)
    enc = start(c, appt).json()["id"]
    to_review(c, x, enc)
    r = c.get(f"/api/doctor/encounters/{enc}/export")
    assert r.status_code == 200 and "attachment" in r.headers["content-disposition"] and "DRAFT" in r.text
    assert c.get(f"/api/doctor/encounters/{enc}/audio").json()["detail"]["code"] == "no_audio"
    assert {"NOTE_EXPORTED"} <= set(actions(x))


# ------------------------------------------------------------------ patients: list, correct, deactivate
def test_patient_list_shows_doctors_and_consent_and_filters(x):
    make_patient(x)
    make_patient(x, doctor="doc2@clinic.org", mrn="PAT-100002", name="Noah", consent=False)
    a = adm(x)
    body = a.get("/api/admin/patients").json()
    assert body["total"] == 2
    row = next(p for p in body["items"] if p["mrn"] == "PAT-100001")
    assert row["consent"]["status"] == "valid" and row["doctors"][0]["staff_code"] == "DOC-001" and row["doctors"][0]["access_type"] == "primary"
    assert [p["mrn"] for p in a.get("/api/admin/patients", params={"consent": "missing"}).json()["items"]] == ["PAT-100002"]
    assert [p["mrn"] for p in a.get("/api/admin/patients", params={"q": "noah"}).json()["items"]] == ["PAT-100002"]
    assert a.get("/api/admin/patients", params={"doctor_id": uid(x, "doc2@clinic.org")}).json()["total"] == 1


def test_admin_corrects_demographics_with_the_same_rules_as_registration(x):
    pid, _ = make_patient(x)
    a = adm(x)
    ok = a.patch(f"/api/admin/patients/{pid}", json={"phone": "617-555-0199", "city": "Boston", "state": "ma", "zip_code": "02108"})
    assert ok.status_code == 200 and ok.json()["phone"] == "(617) 555-0199" and ok.json()["state"] == "MA"
    assert a.patch(f"/api/admin/patients/{pid}", json={"phone": "12"}).status_code == 422
    assert a.patch(f"/api/admin/patients/{pid}", json={"state": "ZZ"}).status_code == 422
    with x.factory() as s:
        log = s.scalar(select(ActivityLog).where(ActivityLog.action == "PATIENT_CORRECTED"))
        assert log.detail.startswith("PAT-100001") and "phone" in log.detail


def test_deactivating_hides_the_patient_from_clinical_work_and_is_blocked_during_a_visit(x):
    pid, appt = make_patient(x)
    a, c = adm(x), login(x)
    enc = start(c, appt).json()["id"]
    blocked = a.post(f"/api/admin/patients/{pid}/deactivate", json={})
    assert blocked.status_code == 409 and blocked.json()["detail"]["code"] == "open_visit"
    assert c.post(f"/api/doctor/encounters/{enc}/cancel").status_code == 200
    _, later = make_patient(x, mrn="PAT-100009", name="Later", status="scheduled")
    done = a.post(f"/api/admin/patients/{pid}/deactivate", json={"reason": "Moved away"})
    assert done.status_code == 200 and done.json()["is_active"] is False
    assert "PAT-100001" not in [p["mrn"] for p in c.get("/api/doctor/patients").json()]
    assert c.get(f"/api/doctor/patients/{pid}").status_code == 404
    assert a.post(f"/api/admin/patients/{pid}/activate").json()["is_active"] is True


# ------------------------------------------------------------------ duplicates and merge
def duplicate_pair(x):
    keep, _ = make_patient(x, mrn="PAT-1001", name="Priya")
    dup, _ = make_patient(x, mrn="PAT-1998", name="Priya", doctor="doc2@clinic.org", status="completed")
    return keep, dup


def test_likely_duplicates_are_found_with_a_reason(x):
    keep, dup = duplicate_pair(x)
    make_patient(x, mrn="PAT-5000", name="Zoe")
    with x.factory() as s:
        s.get(Patient, [p for p in (keep, dup)][0]).last_name = "Raman"
        z = s.scalar(select(Patient).where(Patient.mrn == "PAT-5000"))
        z.last_name, z.dob = "Okafor", z.dob.replace(year=1971)
        s.commit()
    pairs = adm(x).get("/api/admin/patients/duplicates").json()
    assert len(pairs) == 1 and {pairs[0]["a"]["mrn"], pairs[0]["b"]["mrn"]} == {"PAT-1001", "PAT-1998"} and pairs[0]["reason"]


def test_merge_moves_everything_closes_the_duplicate_and_keeps_history(x):
    keep, dup = duplicate_pair(x)
    d2 = login(x, "doc2@clinic.org")
    with x.factory() as s:                                   # the duplicate has a signed visit and a consent of its own
        s.add(Encounter(patient_id=dup, doctor_id=uid(x, "doc2@clinic.org"), status="signed", reason="Old visit", signed_at=utcnow(), signed_by=uid(x, "doc2@clinic.org"), archive_container="patient-1998"))
        s.commit()
    a = adm(x)
    r = a.post("/api/admin/patients/merge", json={"keep_id": keep, "merge_id": dup})
    assert r.status_code == 200, r.text
    assert r.json()["moved"]["visits"] == 1 and r.json()["moved"]["consents"] == 1 and r.json()["moved"]["appointments"] == 1
    kept = r.json()["kept"]
    assert kept["visits"] == 1 and {d["staff_code"] for d in kept["doctors"]} == {"DOC-001", "DOC-002"} and kept["merged_from"][0]["mrn"] == "PAT-1998"
    closed = a.get(f"/api/admin/patients/{dup}").json()
    assert closed["is_active"] is False and closed["merged_into"]["mrn"] == "PAT-1001"
    assert a.patch(f"/api/admin/patients/{dup}", json={"city": "X"}).status_code == 409
    assert a.post(f"/api/admin/patients/{dup}/activate").status_code == 409
    assert d2.get(f"/api/doctor/patients/{dup}").status_code == 404           # the closed record is gone from the doctor's list ...
    assert d2.get(f"/api/doctor/patients/{keep}").status_code == 200          # ... and the doctor now reaches the main record
    with x.factory() as s:
        assert s.scalar(select(Encounter).where(Encounter.patient_id == keep)).archive_container == "patient-1998"      # stored files stay where they are
    assert a.post("/api/admin/patients/merge", json={"keep_id": keep, "merge_id": dup}).status_code == 409
    assert "PATIENT_MERGED" in actions(x)


def test_merge_refuses_the_same_patient_and_open_visits(x):
    keep, dup = duplicate_pair(x)
    a = adm(x)
    assert a.post("/api/admin/patients/merge", json={"keep_id": keep, "merge_id": keep}).status_code == 422
    with x.factory() as s:
        s.add(Encounter(patient_id=dup, doctor_id=uid(x, "doc2@clinic.org"), status="review"))
        s.commit()
    r = a.post("/api/admin/patients/merge", json={"keep_id": keep, "merge_id": dup})
    assert r.status_code == 409 and r.json()["detail"]["code"] == "open_visit"


def test_doctors_can_be_mapped_and_unmapped(x):
    pid, _ = make_patient(x)
    a = adm(x)
    d2 = uid(x, "doc2@clinic.org")
    r = a.post(f"/api/admin/patients/{pid}/doctors", json={"doctor_id": d2})
    assert r.status_code == 200 and {d["access_type"] for d in r.json()["doctors"]} == {"primary", "shared"}
    assert login(x, "doc2@clinic.org").get(f"/api/doctor/patients/{pid}").status_code == 200
    assert a.delete(f"/api/admin/patients/{pid}/doctors/{uid(x)}").json()["detail"]["code"] == "is_primary"
    assert a.delete(f"/api/admin/patients/{pid}/doctors/{d2}").status_code == 200
    assert login(x, "doc2@clinic.org").get(f"/api/doctor/patients/{pid}").status_code == 403


# ------------------------------------------------------------------ consents
def test_consent_overview_counts_and_recording_follows_consent(x):
    make_patient(x)
    gone, appt = make_patient(x, consent=False, mrn="PAT-100002", name="Noah")
    a, c = adm(x), login(x)
    body = a.get("/api/admin/consents").json()
    assert body["counts"]["valid"] == 1 and body["counts"]["missing"] == 1 and body["items"][0]["consent"]["status"] == "missing"       # trouble first
    assert body["items"][0]["consent"]["recording_enabled"] is False
    assert start(c, appt).status_code == 409
    r = a.post(f"/api/admin/patients/{gone}/consents", json={"version": "1.0", "signed_on": utcnow().date().isoformat(), "expires_on": (utcnow() + timedelta(days=365)).date().isoformat(), "signer_name": "Noah Raman", "note": "Paper form"})
    assert r.status_code == 201 and r.json()["consent"]["status"] == "valid" and r.json()["consents"][0]["source"] == "admin_entry"
    assert start(c, appt).status_code == 201                                   # recording is allowed from now on
    assert "RECORDING_BLOCKED_NO_CONSENT" in actions(x) and "CONSENT_RECORDED" in actions(x)


def test_consent_dates_are_checked_and_can_be_corrected_or_withdrawn(x):
    pid, appt = make_patient(x)
    a, c = adm(x), login(x)
    today = utcnow().date()
    bad = a.post(f"/api/admin/patients/{pid}/consents", json={"version": "1.0", "signed_on": today.isoformat(), "expires_on": (today - timedelta(days=1)).isoformat(), "signer_name": "Priya Raman"})
    assert bad.json()["detail"]["code"] == "bad_expiry"
    future = a.post(f"/api/admin/patients/{pid}/consents", json={"version": "1.0", "signed_on": (today + timedelta(days=2)).isoformat(), "expires_on": (today + timedelta(days=400)).isoformat(), "signer_name": "Priya Raman"})
    assert future.json()["detail"]["code"] == "future_date"
    assert a.post(f"/api/admin/patients/{pid}/consents", json={"version": "9.9", "signed_on": today.isoformat(), "expires_on": (today + timedelta(days=30)).isoformat(), "signer_name": "Priya Raman"}).json()["detail"]["code"] == "bad_version"
    cid = a.get(f"/api/admin/patients/{pid}").json()["consents"][0]["id"]
    soon = (today + timedelta(days=10)).isoformat()
    fixed = a.patch(f"/api/admin/consents/{cid}", json={"expires_on": soon})
    assert fixed.status_code == 200 and fixed.json()["consent"]["status"] == "expiring" and fixed.json()["consent"]["days_left"] <= 10
    assert a.get("/api/admin/consents", params={"status": "expiring"}).json()["total"] == 1
    assert a.post(f"/api/admin/consents/{cid}/withdraw", json={"reason": "Patient request"}).json()["consent"]["status"] == "withdrawn"
    assert start(c, appt).json()["detail"]["code"] == "consent_required"
    assert a.patch(f"/api/admin/consents/{cid}", json={"expires_on": soon}).status_code == 409


# ------------------------------------------------------------------ referrals
def refer(x, pid, **kw):
    return login(x).post("/api/doctor/referrals", json={"patient_id": pid, "to_specialty": "Cardiology", "reason": "Chest pain", **kw}).json()


def test_approving_a_referral_gives_the_receiving_doctor_read_access(x):
    pid, appt = make_patient(x)
    c1 = login(x)
    enc = start(c1, appt).json()["id"]
    to_review(c1, x, enc)
    assert c1.post(f"/api/doctor/encounters/{enc}/sign", json={"confirm": True}).status_code == 200
    ref = refer(x, pid, to_doctor_id=uid(x, "doc2@clinic.org"))
    d2, a = login(x, "doc2@clinic.org"), adm(x)
    assert d2.get(f"/api/doctor/patients/{pid}").status_code == 403
    listing = a.get("/api/admin/referrals").json()
    assert listing["counts"]["pending"] == 1 and listing["items"][0]["from"]["staff_code"] == "DOC-001" and listing["items"][0]["patient"]["mrn"] == "PAT-100001"
    r = a.post(f"/api/admin/referrals/{ref['id']}/decide", json={"decision": "approve", "note": "OK"})
    assert r.status_code == 200 and r.json()["status"] == "approved" and r.json()["decided_by"]["staff_code"] == "ADM-001"
    assert d2.get(f"/api/doctor/patients/{pid}").status_code == 200                               # read access appeared by itself
    assert d2.get(f"/api/doctor/encounters/{enc}").status_code == 200                              # and they can read the signed note
    assert d2.post(f"/api/doctor/encounters/{enc}/cancel").status_code == 404                      # but not change it
    with x.factory() as s:
        assert s.scalar(select(PatientDoctorAccess).where(PatientDoctorAccess.patient_id == pid, PatientDoctorAccess.doctor_id == uid(x, "doc2@clinic.org"))).access_type == "shared"
        assert "read access granted" in s.scalar(select(ActivityLog).where(ActivityLog.action == "REFERRAL_APPROVED")).detail
    assert a.post(f"/api/admin/referrals/{ref['id']}/decide", json={"decision": "reject"}).json()["detail"]["code"] == "already_decided"


def test_a_specialty_only_referral_needs_a_doctor_and_can_be_reassigned_or_rejected(x):
    pid, _ = make_patient(x)
    ref = refer(x, pid)
    a = adm(x)
    assert a.post(f"/api/admin/referrals/{ref['id']}/decide", json={"decision": "approve"}).json()["detail"]["code"] == "choose_doctor"
    assert a.post(f"/api/admin/referrals/{ref['id']}/reassign", json={"to_doctor_id": uid(x)}).json()["detail"]["code"] == "same_doctor"
    moved = a.post(f"/api/admin/referrals/{ref['id']}/reassign", json={"to_doctor_id": uid(x, "doc2@clinic.org"), "note": "Dr. Nguyen has capacity"})
    assert moved.status_code == 200 and moved.json()["to"]["staff_code"] == "DOC-002" and moved.json()["status"] == "pending"
    rej = a.post(f"/api/admin/referrals/{ref['id']}/decide", json={"decision": "reject", "note": "Not needed"})
    assert rej.json()["status"] == "rejected"
    assert login(x, "doc2@clinic.org").get(f"/api/doctor/patients/{pid}").status_code == 403          # a rejection grants nothing
    assert a.post(f"/api/admin/referrals/{ref['id']}/reassign", json={"to_doctor_id": uid(x, "doc2@clinic.org")}).status_code == 409


def test_urgent_referrals_are_listed_first(x):
    pid, _ = make_patient(x)
    refer(x, pid, to_doctor_id=uid(x, "doc2@clinic.org"))
    refer(x, pid, to_doctor_id=uid(x, "doc2@clinic.org"), urgency="urgent", reason="Severe pain")
    assert [r["urgency"] for r in adm(x).get("/api/admin/referrals").json()["items"]] == ["urgent", "routine"]


# ------------------------------------------------------------------ audit
def test_audit_names_staff_and_patients_with_their_ids_and_filters(x):
    pid, appt = make_patient(x)
    c, a = login(x), adm(x)
    enc = start(c, appt).json()["id"]
    to_review(c, x, enc)
    c.get(f"/api/doctor/encounters/{enc}")
    c.get(f"/api/doctor/encounters/{enc}")                                                          # a refresh must not fill the log
    body = a.get("/api/admin/audit", params={"category": "clinical"}).json()
    viewed = [r for r in body["items"] if r["action"] == "NOTE_VIEWED"]
    assert len(viewed) == 1
    v = viewed[0]
    assert v["actor"]["staff_code"] == "DOC-001" and v["actor"]["name"] == "Dr. Maya Patel" and v["patient"]["mrn"] == "PAT-100001" and "SOAP" in v["detail"]
    assert all(r["category"] == "clinical" for r in body["items"])
    by_patient = a.get("/api/admin/audit", params={"patient": "100001"}).json()
    assert by_patient["total"] >= 3 and all(r["patient"] and r["patient"]["mrn"] == "PAT-100001" for r in by_patient["items"])
    by_code = a.get("/api/admin/audit", params={"q": "DOC-001"}).json()
    assert by_code["total"] >= 3 and all(r["actor"]["staff_code"] == "DOC-001" for r in by_code["items"])
    assert a.get("/api/admin/audit", params={"role": "receptionist"}).json()["total"] >= 0
    page = a.get("/api/admin/audit", params={"limit": 2}).json()
    assert len(page["items"]) == 2 and page["total"] > 2
    opts = a.get("/api/admin/audit/options").json()
    assert {"id": "clinical", "label": "Visits and notes"} in opts["categories"] and any(p["staff_code"] == "DOC-001" for p in opts["people"])


def test_front_desk_changes_show_who_changed_which_patient(x):
    pid, _ = make_patient(x)
    f = login(x, "front@clinic.org")
    assert f.patch(f"/api/patients/{pid}", json={"phone": "617-555-0111"}).status_code == 200
    row = next(r for r in adm(x).get("/api/admin/audit", params={"q": "REC-001"}).json()["items"] if r["action"] == "PATIENT_UPDATED")
    assert row["actor"]["staff_code"] == "REC-001" and row["patient"]["mrn"] == "PAT-100001" and "phone" in row["detail"]


def test_audit_export_is_a_csv_that_cannot_run_formulas(x):
    pid, _ = make_patient(x)
    with x.factory() as s:
        s.add(ActivityLog(user_id=uid(x), action="PATIENT_VIEWED", target=pid, detail="=HYPERLINK(\"http://evil\")"))
        s.commit()
    r = adm(x).get("/api/admin/audit/export", params={"patient": "100001"})
    assert r.status_code == 200 and r.headers["content-type"].startswith("text/csv") and "'=HYPERLINK" in r.text and "DOC-001" in r.text and "PAT-100001" in r.text
    assert "AUDIT_EXPORTED" in actions(x)


# ------------------------------------------------------------------ dashboard and the bell
def test_dashboard_counts_and_what_needs_attention(x):
    p1, a1 = make_patient(x)
    make_patient(x, consent=False, mrn="PAT-100002", name="Noah")
    c = login(x)
    enc = start(c, a1).json()["id"]
    to_review(c, x, enc)
    refer(x, p1, to_doctor_id=uid(x, "doc2@clinic.org"))
    d = adm(x).get("/api/admin/dashboard", params=window()).json()
    k = d["kpis"]
    assert (k["doctors"], k["patients"], k["encounters"], k["soap_generated"], k["consent_signed"], k["active_referrals"]) == (2, 2, 1, 1, 1, 1)
    assert d["today"]["new_patients"] == 2 and d["today"]["new_encounters"] == 1 and d["today"]["pending_approvals"] == 1
    kinds = {t["kind"] for t in d["attention"]}
    assert {"referrals", "consent"} <= kinds and len(d["series"]) == 14 and d["recent"]
    assert adm(x).get("/api/admin/attention").json()["pending_referrals"] == 1


# ------------------------------------------------------------------ AI monitoring
def test_ai_monitoring_reads_the_job_stores_and_lists_failures_without_content(x, tmp_path):
    p1, a1 = make_patient(x)
    c = login(x)
    enc = start(c, a1).json()["id"]
    to_review(c, x, enc)
    root = tmp_path / "jobs"
    root.mkdir()
    now = utcnow().isoformat() + "+00:00"

    def job(name, status, **extra):
        d = root / name
        d.mkdir()
        (d / "job.json").write_text(json.dumps({"job_id": name * 3, "status": status, "created_at": now, "started_at": now, "finished_at": now, "run_id": RUN, **extra}), encoding="utf-8")

    job("aaaaaaaa", "completed")
    job("bbbbbbbb", "failed", error={"code": "model_timeout", "message": "The model did not answer in time."})
    job("cccccccc", "completed_with_warnings")
    x.soap.store.jobs_dir = root
    x.ext.store.jobs_dir = root
    d = adm(x).get("/api/admin/ai", params=window()).json()
    assert d["sessions"]["visits"] == 1 and d["sessions"]["waiting_review"] == 1
    assert d["usage"]["soap"] == {"total": 3, "ok": 2, "warnings": 1, "failed": 1, "running": 0, "avg_seconds": 0}
    f = next(f for f in d["failures"] if f["kind"] == "SOAP note")
    assert f["code"] == "model_timeout" and f["patient"]["mrn"] == "PAT-100001" and f["doctor"]["staff_code"] == "DOC-001"
    assert d["usage"]["transcripts"] == 1 and any(h["key"] == "database" and h["ok"] for h in d["health"]) and len(d["series"]) == 14
    assert "transcript" not in json.dumps(d).lower().replace("transcripts", "")


def test_a_failed_transcription_is_recorded_and_shown(x):
    _, a1 = make_patient(x)
    c = login(x)
    enc = start(c, a1).json()["id"]
    c.post(f"/api/doctor/encounters/{enc}/run", json={"run_id": RUN, "source": "upload"})
    x.progress.runs[RUN] = {"status": "failed", "percent": 10}
    c.get(f"/api/doctor/encounters/{enc}")
    d = adm(x).get("/api/admin/ai", params=window()).json()
    assert d["usage"]["recording_failures"] == 1 and any(f["kind"] == "Transcription" for f in d["failures"])
    assert "RECORDING_FAILED" in actions(x)
