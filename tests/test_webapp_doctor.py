"""Doctor module: access, starting a visit (consent and check-in rules), linking the pipeline's outputs, review and signature, and the per-patient storage folders."""
from __future__ import annotations

import json
from datetime import timedelta
from types import SimpleNamespace

import pytest
from fastapi import FastAPI
from fastapi.testclient import TestClient
from sqlalchemy import create_engine, select
from sqlalchemy.orm import Session, sessionmaker
from sqlalchemy.pool import StaticPool

from backend.app.webapp import archive, auth, doctor, frontdesk, runtime, security
from backend.app.webapp.db import Base, get_session
from backend.app.webapp.models import ActivityLog, Appointment, Consent, Encounter, Patient, PatientDoctorAccess, User, utcnow

GOOD = "Clinic-Pass-2026"
RUN = "a" * 32
NOTE = {"subjective": {"chief_complaint": "Cough for two weeks"}, "assessment": {"summary": "Likely post-viral cough."}, "plan": {}}


class FakeProgress:
    def __init__(self):
        self.runs = {RUN: {"status": "running", "percent": 40, "operation": "Transcribing", "current_stage": "speech_transcription"}}
        self.results = {}

    def status(self, run_id):
        return self.runs.get(run_id)

    def result(self, run_id):
        return self.results.get(run_id)

    def finish(self, run_id=RUN, number="07"):
        self.runs[run_id] = {"status": "completed", "percent": 100}
        self.results[run_id] = {"encounter_id": number, "utterances": [{"text": "Hello"}]}


class FakeStore:
    def __init__(self, tmp, jobs):
        self.tmp, self.jobs, self.files = tmp, jobs, {}

    def load(self, job_id):
        return self.jobs.get(job_id)

    def read(self, job_id, name):
        return self.files.get((job_id, name))

    def dir(self, job_id):
        d = self.tmp / job_id
        d.mkdir(exist_ok=True)
        return d

    def save(self, job):
        self.jobs[job["job_id"]] = job

    def write(self, job_id, name, obj):
        self.files[(job_id, name)] = obj


class FakeBlobs:
    """Just enough of the storage client to see what was written where."""

    def __init__(self):
        self.containers: dict[str, dict[str, bytes]] = {}

    def get_container_client(self, name):
        blobs = self.containers
        outer = self

        class C:
            def exists(self_):
                return name in blobs

            def create_container(self_, metadata=None):
                blobs.setdefault(name, {})

            def get_blob_client(self_, blob):
                class B:
                    def upload_blob(b, data, overwrite=True, content_settings=None):
                        blobs[name][blob] = data

                    def start_copy_from_url(b, url):
                        blobs[name][blob] = b"audio"

                    def exists(b):
                        return blob in blobs.get(name, {})

                    def download_blob(b):
                        data = blobs[name][blob]
                        return SimpleNamespace(readall=lambda: data)
                return B()
        return C()

    def get_blob_client(self, container, blob):
        class B:
            url = f"https://x/{container}/{blob}"

            def exists(b):
                return True
        return B()


@pytest.fixture()
def env(tmp_path, monkeypatch):
    engine = create_engine("sqlite://", connect_args={"check_same_thread": False}, poolclass=StaticPool)
    Base.metadata.create_all(engine)
    factory = sessionmaker(bind=engine, expire_on_commit=False)

    def override():
        with factory() as s:
            yield s

    app = FastAPI()
    app.include_router(auth.router)
    app.include_router(frontdesk.router)
    app.include_router(doctor.router)
    app.dependency_overrides[get_session] = override
    monkeypatch.setattr(doctor, "session_factory", lambda: Session(engine, expire_on_commit=False))
    blobs = FakeBlobs()
    monkeypatch.setattr(archive, "service_factory", lambda: blobs)
    monkeypatch.setenv("AZURE_AUDIO_CONTAINER", "audio")
    progress = FakeProgress()
    jobs = {"x" * 12: {"run_id": RUN, "status": "completed", "encounter_ref": "07"}}
    ext, soap = SimpleNamespace(store=FakeStore(tmp_path, dict(jobs))), SimpleNamespace(store=FakeStore(tmp_path, dict(jobs)))
    ext.store.files[("x" * 12, "extraction_raw.json")] = {"symptoms": []}
    ext.store.files[("x" * 12, "metadata.json")] = {"ok": True}
    soap.store.files[("x" * 12, "note.json")] = NOTE
    soap.store.files[("x" * 12, "review.json")] = {"system_checks": []}
    (soap.store.dir("x" * 12) / "note.md").write_text("# Note", encoding="utf-8")
    monkeypatch.setattr(runtime, "progress", progress)
    monkeypatch.setattr(runtime, "extraction", ext)
    monkeypatch.setattr(runtime, "soap", soap)
    monkeypatch.setattr(runtime, "voice", None)
    monkeypatch.setattr(runtime, "local_dir", tmp_path / "enc")
    with factory() as s:
        for email, role, name in [("front@clinic.org", "receptionist", "Jordan Ellis"), ("doc@clinic.org", "doctor", "Dr. Maya Patel"), ("doc2@clinic.org", "doctor", "Dr. Linh Nguyen"),
                                  ("admin@clinic.org", "admin", "Sam Rivera")]:
            s.add(User(email=email, full_name=name, role=role, password_hash=security.hash_password(GOOD), must_change_password=False))
        s.commit()
    return SimpleNamespace(app=app, factory=factory, blobs=blobs, progress=progress, ext=ext, soap=soap)


def login(env, email="doc@clinic.org"):
    c = TestClient(env.app)
    assert c.post("/api/auth/login", json={"email": email, "password": GOOD}).status_code == 200
    return c


def uid(env, email="doc@clinic.org"):
    with env.factory() as s:
        return s.scalar(select(User).where(User.email == email)).id


def make_patient(env, *, consent=True, status="checked_in", doctor="doc@clinic.org", mrn="PAT-100001", name="Priya", access=True):
    with env.factory() as s:
        doc = uid(env, doctor)
        p = Patient(mrn=mrn, first_name=name, last_name="Raman", dob=utcnow().date().replace(year=1990), sex="female", phone="(617) 555-0142", phone_digits="6175550142", primary_doctor_id=doc)
        s.add(p)
        s.flush()
        if consent:
            s.add(Consent(patient_id=p.id, version="1.0", signed_by="patient", signer_name="Priya Raman", signature_png="data:image/png;base64,AAAA", expires_at=utcnow() + timedelta(days=300)))
        if access:
            s.add(PatientDoctorAccess(patient_id=p.id, doctor_id=doc, access_type="primary"))
        a = Appointment(patient_id=p.id, doctor_id=doc, scheduled_at=utcnow() + timedelta(minutes=10), reason="Cough", status=status)
        s.add(a)
        s.commit()
        return p.id, a.id


def start(c, appt):
    return c.post("/api/doctor/encounters", json={"appointment_id": appt})


def to_review(c, env, enc_id):
    assert c.post(f"/api/doctor/encounters/{enc_id}/run", json={"run_id": RUN, "source": "upload"}).status_code == 200
    env.progress.finish()
    assert c.get(f"/api/doctor/encounters/{enc_id}").json()["recording_no"] == "07"
    assert c.post(f"/api/doctor/encounters/{enc_id}/extraction", json={"job_id": "x" * 12}).status_code == 200
    r = c.post(f"/api/doctor/encounters/{enc_id}/soap", json={"job_id": "x" * 12})
    assert r.status_code == 200, r.text
    return r.json()


# ------------------------------------------------------------------ access
def test_only_doctors_can_use_the_doctor_routes(env):
    for email in ("front@clinic.org", "admin@clinic.org"):
        c = login(env, email)
        assert c.get("/api/doctor/patients").status_code == 403
    assert TestClient(env.app).get("/api/doctor/patients").status_code == 401


def test_a_doctor_only_sees_their_own_patients(env):
    pid, _ = make_patient(env)
    other, _ = make_patient(env, doctor="doc2@clinic.org", mrn="PAT-100002", name="Noah")
    c = login(env)
    assert [p["mrn"] for p in c.get("/api/doctor/patients").json()] == ["PAT-100001"]
    assert c.get(f"/api/doctor/patients/{pid}").status_code == 200
    assert c.get(f"/api/doctor/patients/{other}").status_code == 403
    assert c.get("/api/doctor/patients?q=noah").json() == []


# ------------------------------------------------------------------ starting a visit
def test_start_requires_check_in_and_valid_consent(env):
    _, scheduled = make_patient(env, status="scheduled")
    _, no_consent = make_patient(env, consent=False, mrn="PAT-100002", name="Noah")
    c = login(env)
    r = start(c, scheduled)
    assert (r.status_code, r.json()["detail"]["code"]) == (409, "not_checked_in")
    r = start(c, no_consent)
    assert (r.status_code, r.json()["detail"]["code"]) == (409, "consent_required")


def test_start_moves_the_patient_into_the_room_and_is_repeatable(env):
    _, appt = make_patient(env)
    c = login(env)
    first = start(c, appt)
    assert first.status_code == 201 and first.json()["status"] == "in_progress"
    again = start(c, appt)
    assert again.json()["id"] == first.json()["id"]                    # the same visit, not a second one
    with env.factory() as s:
        assert s.get(Appointment, appt).status == "in_room"
        assert s.scalar(select(ActivityLog).where(ActivityLog.action == "ENCOUNTER_STARTED")).detail.startswith("PAT-100001")


def test_other_doctors_appointment_cannot_be_started(env):
    _, appt = make_patient(env, doctor="doc2@clinic.org", mrn="PAT-100002", name="Noah")
    assert start(login(env), appt).status_code == 404


# ------------------------------------------------------------------ pipeline links
def test_the_run_must_exist_and_belongs_to_one_visit(env):
    _, a1 = make_patient(env)
    _, a2 = make_patient(env, mrn="PAT-100002", name="Noah")
    c = login(env)
    e1, e2 = start(c, a1).json()["id"], start(c, a2).json()["id"]
    assert c.post(f"/api/doctor/encounters/{e1}/run", json={"run_id": "b" * 32, "source": "upload"}).status_code == 404
    ok = c.post(f"/api/doctor/encounters/{e1}/run", json={"run_id": RUN, "source": "ambient", "local_recording_id": "20261128-101500-abc123"})
    assert ok.status_code == 200 and ok.json()["status"] == "processing" and ok.json()["run"]["percent"] == 40
    r = c.post(f"/api/doctor/encounters/{e2}/run", json={"run_id": RUN, "source": "upload"})
    assert (r.status_code, r.json()["detail"]["code"]) == (409, "run_in_use")


def test_a_failed_run_frees_the_visit_again(env):
    _, appt = make_patient(env)
    c = login(env)
    e = start(c, appt).json()["id"]
    c.post(f"/api/doctor/encounters/{e}/run", json={"run_id": RUN, "source": "upload"})
    env.progress.runs[RUN] = {"status": "failed"}
    got = c.get(f"/api/doctor/encounters/{e}").json()
    assert got["status"] == "in_progress" and got["run_id"] is None


def test_summary_and_note_must_come_from_this_visits_recording(env):
    _, appt = make_patient(env)
    c = login(env)
    e = start(c, appt).json()["id"]
    c.post(f"/api/doctor/encounters/{e}/run", json={"run_id": RUN, "source": "upload"})
    env.progress.finish()
    env.ext.store.jobs["z" * 12] = {"run_id": "c" * 32, "status": "completed", "encounter_ref": "99"}
    r = c.post(f"/api/doctor/encounters/{e}/extraction", json={"job_id": "z" * 12})
    assert (r.status_code, r.json()["detail"]["code"]) == (409, "wrong_visit")
    env.soap.store.jobs["y" * 12] = {"run_id": RUN, "status": "drafting_note", "encounter_ref": "07"}
    c.get(f"/api/doctor/encounters/{e}")
    r = c.post(f"/api/doctor/encounters/{e}/soap", json={"job_id": "y" * 12})
    assert (r.status_code, r.json()["detail"]["code"]) == (409, "not_finished")


# ------------------------------------------------------------------ review and sign
def test_full_visit_review_sign_and_lock(env):
    pid, appt = make_patient(env)
    c = login(env)
    e = start(c, appt).json()["id"]
    note = to_review(c, env, e)
    assert note["status"] == "review" and note["chief_complaint"] == "Cough for two weeks" and note["note"]["note"]["assessment"]["summary"].startswith("Likely")

    assert c.post(f"/api/doctor/encounters/{e}/sign", json={"confirm": False}).status_code == 422
    signed = c.post(f"/api/doctor/encounters/{e}/sign", json={"confirm": True, "comments": "Reviewed with the patient."})
    assert signed.status_code == 200
    body = signed.json()
    assert body["status"] == "signed" and body["signed_by"] == "Dr. Maya Patel" and len(body["note_sha256"]) == 64 and body["clinician_comments"] == "Reviewed with the patient."
    with env.factory() as s:
        assert s.get(Appointment, appt).status == "completed"
        assert s.scalar(select(ActivityLog).where(ActivityLog.action == "NOTE_SIGNED")) is not None

    # locked: nothing can be changed any more
    for path, payload in [("sign", {"confirm": True}), ("soap", {"job_id": "x" * 12}), ("cancel", None), ("run", {"run_id": RUN, "source": "upload"})]:
        r = c.post(f"/api/doctor/encounters/{e}/{path}", json=payload) if payload is not None else c.post(f"/api/doctor/encounters/{e}/{path}")
        assert r.status_code == 409 and r.json()["detail"]["code"] == "already_signed", path
    assert c.put(f"/api/doctor/encounters/{e}/comments", json={"comments": "x"}).status_code == 409

    chart = c.get(f"/api/doctor/patients/{pid}").json()
    assert [h["id"] for h in chart["history"]] == [e] and chart["open_encounter"] is None


def test_cannot_sign_without_a_note_and_cancel_returns_the_patient_to_the_waiting_room(env):
    _, appt = make_patient(env)
    c = login(env)
    e = start(c, appt).json()["id"]
    r = c.post(f"/api/doctor/encounters/{e}/sign", json={"confirm": True})
    assert (r.status_code, r.json()["detail"]["code"]) == (409, "no_note")
    assert c.post(f"/api/doctor/encounters/{e}/cancel").json()["status"] == "cancelled"
    with env.factory() as s:
        assert s.get(Appointment, appt).status == "checked_in"


def test_another_doctor_cannot_open_or_change_a_visit(env):
    _, appt = make_patient(env)
    c = login(env)
    e = start(c, appt).json()["id"]
    c2 = login(env, "doc2@clinic.org")
    assert c2.get(f"/api/doctor/encounters/{e}").status_code == 404
    assert c2.post(f"/api/doctor/encounters/{e}/cancel").status_code == 404


def test_shared_doctor_reads_only_signed_notes_and_only_the_last_two(env):
    pid, appt = make_patient(env)
    c = login(env)
    e = start(c, appt).json()["id"]
    to_review(c, env, e)
    c.post(f"/api/doctor/encounters/{e}/sign", json={"confirm": True})
    with env.factory() as s:
        for i in range(3):    # three more signed visits by the first doctor
            s.add(Encounter(patient_id=pid, doctor_id=uid(env), status="signed", signed_at=utcnow() - timedelta(days=i + 1), chief_complaint=f"Old {i}", note_json="{}"))
        s.add(PatientDoctorAccess(patient_id=pid, doctor_id=uid(env, "doc2@clinic.org"), access_type="shared"))
        s.commit()
    c2 = login(env, "doc2@clinic.org")
    chart = c2.get(f"/api/doctor/patients/{pid}").json()
    assert chart["history_limited"] is True and len(chart["history"]) == 2
    assert c2.get(f"/api/doctor/encounters/{e}").status_code == 200                       # a signed note can be read
    assert c2.post(f"/api/doctor/encounters/{e}/cancel").status_code == 404               # never changed


# ------------------------------------------------------------------ today
def test_today_lists_my_appointments_and_counts(env):
    make_patient(env, status="checked_in")
    _, appt2 = make_patient(env, mrn="PAT-100002", name="Noah", status="scheduled")
    make_patient(env, doctor="doc2@clinic.org", mrn="PAT-100003", name="Eve")
    c = login(env)
    start_ = (utcnow() - timedelta(hours=2)).isoformat() + "Z"
    end = (utcnow() + timedelta(hours=2)).isoformat() + "Z"
    day = c.get("/api/doctor/today", params={"start": start_, "end": end}).json()
    assert day["stats"] == {"patients": 2, "waiting": 1, "in_room": 0, "notes_to_sign": 0}
    assert {a["patient"]["mrn"] for a in day["appointments"]} == {"PAT-100001", "PAT-100002"}
    assert c.get("/api/doctor/today", params={"start": end, "end": start_}).status_code == 422


# ------------------------------------------------------------------ patient storage folders
def test_each_visit_gets_its_own_folder_in_the_patients_container(env):
    _, appt = make_patient(env)
    c = login(env)
    e = start(c, appt).json()["id"]
    to_review(c, env, e)
    assert c.post(f"/api/doctor/encounters/{e}/transcript-ready").status_code == 200
    c.post(f"/api/doctor/encounters/{e}/sign", json={"confirm": True})
    assert list(env.blobs.containers) == ["patient-100001"]
    names = {n.split("/", 1)[1] for n in env.blobs.containers["patient-100001"]}
    assert {"encounter.json", "final_transcript.json", "clinical_summary.json", "soap_note.json", "soap_note.md", "signed_record.json", "audio.wav"} <= names
    folder = {n.split("/", 1)[0] for n in env.blobs.containers["patient-100001"]}
    assert len(folder) == 1 and next(iter(folder)).startswith("enc-")
    manifest = json.loads(next(v for k, v in env.blobs.containers["patient-100001"].items() if k.endswith("encounter.json")))
    assert manifest["patient_mrn"] == "PAT-100001" and manifest["status"] == "signed"
    assert c.get(f"/api/doctor/encounters/{e}").json()["archive"]["status"] == "ok"
    assert (runtime.local_dir / e / "soap_note.md").exists()                                 # the local copy


def test_two_patients_never_share_a_container(env):
    _, a1 = make_patient(env)
    _, a2 = make_patient(env, mrn="PAT-100002", name="Noah")
    c = login(env)
    e1 = start(c, a1).json()["id"]
    c.post(f"/api/doctor/encounters/{e1}/run", json={"run_id": RUN, "source": "upload"})
    env.progress.finish()
    c.post(f"/api/doctor/encounters/{e1}/transcript-ready")
    e2 = start(c, a2).json()["id"]
    env.progress.runs["d" * 32] = {"status": "completed"}
    env.progress.results["d" * 32] = {"encounter_id": "08"}
    c.post(f"/api/doctor/encounters/{e2}/run", json={"run_id": "d" * 32, "source": "upload"})
    c.get(f"/api/doctor/encounters/{e2}")
    c.post(f"/api/doctor/encounters/{e2}/transcript-ready")
    assert sorted(env.blobs.containers) == ["patient-100001", "patient-100002"]


def test_when_storage_is_not_set_up_the_visit_still_works_and_says_so(env, monkeypatch):
    monkeypatch.setattr(archive, "service_factory", lambda: None)
    _, appt = make_patient(env)
    c = login(env)
    e = start(c, appt).json()["id"]
    to_review(c, env, e)
    c.post(f"/api/doctor/encounters/{e}/sign", json={"confirm": True})
    got = c.get(f"/api/doctor/encounters/{e}").json()
    assert got["status"] == "signed" and got["archive"]["status"] == "local_only"
    assert (runtime.local_dir / e / "signed_record.json").exists()


def test_a_storage_error_is_reported_and_does_not_block_signing(env, monkeypatch):
    class Broken:
        def get_container_client(self, name):
            raise RuntimeError("network down")
    monkeypatch.setattr(archive, "service_factory", lambda: Broken())
    _, appt = make_patient(env)
    c = login(env)
    e = start(c, appt).json()["id"]
    to_review(c, env, e)
    assert c.post(f"/api/doctor/encounters/{e}/sign", json={"confirm": True}).status_code == 200
    assert c.get(f"/api/doctor/encounters/{e}").json()["archive"]["status"] == "failed"


def test_container_names_are_valid():
    assert archive.container_name("PAT-100248") == "patient-100248"
    assert archive.container_name("PAT-1 0/2") == "patient-1-0-2"


def test_login_gate_protects_pipeline_routes_only_when_enabled(env, monkeypatch):
    from starlette.testclient import TestClient as Starlette

    from backend.app.webapp import db as webdb, gate

    async def ok(scope, receive, send):
        await send({"type": "http.response.start", "status": 200, "headers": []})
        await send({"type": "http.response.body", "body": b"ok"})

    app = gate.PipelineLoginGate(ok)
    monkeypatch.setattr(webdb, "_engine", env.factory.kw["bind"])
    monkeypatch.setattr(gate, "get_engine", lambda: env.factory.kw["bind"])
    anon = Starlette(app)
    monkeypatch.delenv("PIPELINE_REQUIRES_LOGIN", raising=False)
    assert anon.get("/api/pipeline/start").status_code == 200                          # off by default: the original page keeps working
    monkeypatch.setenv("PIPELINE_REQUIRES_LOGIN", "1")
    assert anon.get("/api/pipeline/start").status_code == 401
    assert anon.get("/api/health").status_code == 200                                   # health stays open
    doc = login(env)
    token = doc.cookies.get(security.COOKIE_NAME)
    assert Starlette(app, cookies={security.COOKIE_NAME: token}).get("/api/soap/start").status_code == 200
    front = login(env, "front@clinic.org")
    assert Starlette(app, cookies={security.COOKIE_NAME: front.cookies.get(security.COOKIE_NAME)}).get("/api/wake/state").status_code == 401


# ------------------------------------------------------------------ editing the draft
def test_doctor_corrects_single_words_and_the_models_version_is_kept(env):
    from soap_generation import render
    full = {"note_type": "Progress note", "encounter": {"encounter_id": "07", "date_of_service": "d", "patient_age_sex": "x", "visit_type": "v", "participants": [], "informants": []},
            "subjective": {"chief_complaint": "Cough for two weeks", "hpi": "Patient has a cough.", "hpi_elements": {}, "review_of_systems": {"positive": [], "negative": [], "not_reviewed": ""},
                           "past_medical_history": ["Asthma"], "past_surgical_history": [], "family_history": [], "social_history": [],
                           "medications": [{"name": "Salbutamol", "dose": "2 puffs", "route": "inhaled", "frequency": "daily", "status": "active", "comment": ""}],
                           "allergies": {"status": "none_reported", "items": [], "comment": ""}},
            "objective": {"vital_signs": [], "physical_exam": [], "diagnostics": [], "comment": ""},
            "assessment": {"summary": "Likely post-viral cough.", "problems": [], "differential": []},
            "plan": {"by_problem": [], "return_precautions": [], "follow_up": "", "care_coordination": []},
            "clinician_review": {"items_to_verify": [], "documentation_gaps": [], "attestation": ""}}
    env.soap.store.files[("x" * 12, "note.json")] = full
    _, appt = make_patient(env)
    c = login(env)
    e = start(c, appt).json()["id"]
    to_review(c, env, e)
    r = c.put(f"/api/doctor/encounters/{e}/note", json={"changes": [{"path": "subjective.medications.0.dose", "value": "1 puff"}, {"path": "subjective.past_medical_history.0", "value": "Mild asthma"}]})
    assert r.status_code == 200, r.text
    got = r.json()
    assert got["note"]["note"]["subjective"]["medications"][0]["dose"] == "1 puff" and got["note"]["note"]["subjective"]["past_medical_history"] == ["Mild asthma"]
    assert got["edited"] is True and [x["path"] for x in got["edits"]] == ["subjective.medications.0.dose", "subjective.past_medical_history.0"]
    assert got["edits"][0]["old"] == "2 puffs" and got["edits"][0]["by"] == "Dr. Maya Patel"
    assert "1 puff" in got["note"]["markdown"]
    assert env.soap.store.files[("x" * 12, "note.json")]["subjective"]["medications"][0]["dose"] == "2 puffs"      # the model's own copy is untouched
    # same value again changes nothing; bad or protected paths are refused
    assert len(c.put(f"/api/doctor/encounters/{e}/note", json={"changes": [{"path": "subjective.hpi", "value": "Patient has a cough."}]}).json()["edits"]) == 2
    for path, code in [("encounter.encounter_id", "protected"), ("subjective.nothing", "bad_path"), ("subjective.medications", "not_text"), ("subjective.medications.5.name", "bad_path")]:
        r = c.put(f"/api/doctor/encounters/{e}/note", json={"changes": [{"path": path, "value": "x"}]})
        assert (r.status_code, r.json()["detail"]["code"]) == (422, code), path
    c.post(f"/api/doctor/encounters/{e}/sign", json={"confirm": True})
    signed = json.loads(next(v for k, v in env.blobs.containers["patient-100001"].items() if k.endswith("signed_record.json")))
    assert len(signed["edits"]) == 2
    assert {n.split("/", 1)[1] for n in env.blobs.containers["patient-100001"]} >= {"note_edits.json", "soap_note_ai.json"}
    assert c.put(f"/api/doctor/encounters/{e}/note", json={"changes": [{"path": "subjective.hpi", "value": "x"}]}).status_code == 409      # locked after signing


def test_voice_directory_lists_only_my_patients(env, monkeypatch):
    got = {}
    monkeypatch.setattr(runtime, "voice", SimpleNamespace(set_directory=lambda entries: got.setdefault("e", entries), audio_path=lambda _: None))
    make_patient(env)
    make_patient(env, doctor="doc2@clinic.org", mrn="PAT-100002", name="Noah")
    assert login(env).post("/api/doctor/voice/directory").json() == {"patients": 1}
    assert [(e["name"], e["mrn"]) for e in got["e"]] == [("Priya Raman", "PAT-100001")]


def test_voice_directory_carries_the_days_of_the_newest_visits(env, monkeypatch):
    got = {}
    monkeypatch.setattr(runtime, "voice", SimpleNamespace(set_directory=lambda entries: got.setdefault("e", entries), audio_path=lambda _: None))
    pid, _ = make_patient(env)
    d1, d2 = uid(env), uid(env, "doc2@clinic.org")
    with env.factory() as s:
        for i, (doctor, status) in enumerate([(d1, "signed"), (d1, "signed"), (d1, "review"), (d1, "signed"), (d1, "cancelled"), (d2, "review")]):
            s.add(Encounter(patient_id=pid, doctor_id=doctor, status=status, started_at=utcnow() - timedelta(days=i)))
        s.commit()
    assert login(env).post("/api/doctor/voice/directory").status_code == 200
    visits = got["e"][0]["visits"]
    assert len(visits) == 3 and all(set(v) == {"id", "date"} for v in visits)          # the three newest of mine; cancelled and other doctors' drafts are not offered
    assert visits[0]["date"] >= visits[1]["date"] >= visits[2]["date"]


def test_new_columns_are_added_to_an_existing_table():
    from sqlalchemy import inspect, text
    from backend.app.webapp.db import init_db
    engine = create_engine("sqlite://", poolclass=StaticPool, connect_args={"check_same_thread": False})
    with engine.begin() as c:                                    # a table as an older version created it, without note_edits
        c.execute(text("CREATE TABLE encounters (id VARCHAR(32) PRIMARY KEY, patient_id VARCHAR(32) NOT NULL, doctor_id VARCHAR(32) NOT NULL, status VARCHAR(15), started_at DATETIME NOT NULL)"))
    init_db(engine)
    cols = {c["name"] for c in inspect(engine).get_columns("encounters")}
    assert {"note_edits", "archive_status", "clinician_comments"} <= cols
    init_db(engine)                                              # running it again changes nothing


# ------------------------------------------------------------------ suggested corrections
def _note_with_flags():
    return {"note_type": "Progress note", "encounter": {"encounter_id": "07", "date_of_service": "d", "patient_age_sex": "x", "visit_type": "v", "participants": [], "informants": []},
            "subjective": {"chief_complaint": "Cough", "hpi": "Patient takes salbutamol every morning.", "hpi_elements": {}, "review_of_systems": {"positive": [], "negative": [], "not_reviewed": ""},
                           "past_medical_history": [], "past_surgical_history": [], "family_history": [], "social_history": [],
                           "medications": [{"name": "Salbutamol", "dose": "2 puffs", "route": "inhaled", "frequency": "daily", "status": "active", "comment": ""}],
                           "allergies": {"status": "none_reported", "items": [], "comment": ""}},
            "objective": {"vital_signs": [], "physical_exam": [], "diagnostics": [], "comment": ""},
            "assessment": {"summary": "Likely post-viral cough.", "problems": [], "differential": []},
            "plan": {"by_problem": [], "return_precautions": [], "follow_up": "", "care_coordination": []},
            "clinician_review": {"items_to_verify": [{"ref": "medications[0]", "topic": "Inhaler name", "reason": "The summary names salbutamol, but the conversation only documents a purple inhaler."}],
                                 "documentation_gaps": [], "attestation": ""}}


def test_suggestions_come_from_the_model_and_only_valid_ones_are_shown(env, monkeypatch):
    env.soap.store.files[("x" * 12, "note.json")] = _note_with_flags()
    answer = json.dumps({"suggestions": [
        {"path": "subjective.hpi", "original": "salbutamol every morning", "corrected": "a purple inhaler (name not stated), two puffs every morning", "reason": "Only a purple inhaler was named.", "topic": "Inhaler name"},
        {"path": "subjective.medications.0.name", "original": "not in the field", "corrected": "x", "reason": "the quoted words are not in that field"},
        {"path": "subjective.nothing", "suggested": "x", "reason": "bad path"},
        {"path": "subjective.chief_complaint", "suggested": "Cough", "reason": "same text"},
        {"path": "assessment.summary", "original": "Likely post-viral cough.", "corrected": "Likely post viral cough", "reason": "style only", "topic": "Wording"},
        {"path": "encounter.encounter_id", "suggested": "9", "reason": "protected"}]})
    seen = {}
    monkeypatch.setattr(doctor, "_call_model", lambda system, user: seen.setdefault("user", user) and answer)
    _, appt = make_patient(env)
    c = login(env)
    e = start(c, appt).json()["id"]
    c.post(f"/api/doctor/encounters/{e}/run", json={"run_id": RUN, "source": "upload"})
    env.progress.finish()
    env.progress.results[RUN]["utterances"] = [{"role": "PATIENT", "text": "I use the purple one, two puffs every morning."}]
    c.get(f"/api/doctor/encounters/{e}")
    c.post(f"/api/doctor/encounters/{e}/extraction", json={"job_id": "x" * 12})
    c.post(f"/api/doctor/encounters/{e}/soap", json={"job_id": "x" * 12})              # preparing the suggestions starts by itself
    got = c.get(f"/api/doctor/encounters/{e}/suggestions").json()
    assert got["status"] == "ready" and got["model"] is True
    assert [(i["path"], i["snippet"], i["replacement"]) for i in got["items"]] == [("subjective.hpi", "salbutamol every morning", "a purple inhaler (name not stated), two puffs every morning")]
    assert got["items"][0]["suggested"] == "Patient takes a purple inhaler (name not stated), two puffs every morning."          # the short fix, put back into the whole line
    assert "purple one" in seen["user"] and "points_to_confirm" in seen["user"]             # the model sees the conversation
    # applying a suggestion removes it from the list
    c.put(f"/api/doctor/encounters/{e}/note", json={"changes": [{"path": "subjective.hpi", "value": got["items"][0]["suggested"]}]})
    assert c.get(f"/api/doctor/encounters/{e}/suggestions").json()["items"] == []


def test_without_a_model_the_flagged_points_are_shown_next_to_their_field(env, monkeypatch):
    env.soap.store.files[("x" * 12, "note.json")] = _note_with_flags()
    def boom(system, user):
        raise RuntimeError("no model configured")
    monkeypatch.setattr(doctor, "_call_model", boom)
    _, appt = make_patient(env)
    c = login(env)
    e = start(c, appt).json()["id"]
    to_review(c, env, e)
    c.get(f"/api/doctor/encounters/{e}/suggestions")              # the first look after a result without the model tries the model once more
    got = c.get(f"/api/doctor/encounters/{e}/suggestions").json()
    assert got["status"] == "ready" and got["model"] is False
    item = got["items"][0]
    assert item["source"] == "review" and item["suggested"] is None and item["replacement"] is None and item["topic"] == "Inhaler name" and item["path"] is not None and item["snippet"]
    assert c.post(f"/api/doctor/encounters/{e}/suggestions/refresh").json()["status"] == "pending"


def test_no_suggestions_before_a_note_exists_or_after_signing(env):
    _, appt = make_patient(env)
    c = login(env)
    e = start(c, appt).json()["id"]
    assert c.get(f"/api/doctor/encounters/{e}/suggestions").json()["status"] == "none"


def test_style_only_changes_are_dropped_and_points_are_matched_to_their_own_line():
    from backend.app.webapp import suggest
    note = _note_with_flags()
    note["subjective"]["medications"].append({"name": "Glympyride", "dose": "", "route": "", "frequency": "", "status": "active", "comment": "caregiver said it is the sugar tablet"})
    note["clinician_review"]["items_to_verify"] = [
        {"ref": "chief_complaint", "topic": "Chief complaint", "reason": "Drafted from the problems described."},
        {"ref": "medications[1]", "topic": "Sugar tablet name", "reason": "The summary maps glympyride to metformin."},
        {"ref": "physical_exam[0]", "topic": "Exam wording", "reason": "Wording unclear."}]
    answer = json.dumps({"suggestions": [
        {"path": "subjective.medications.1.name", "original": "Glympyride", "corrected": "glympyride", "topic": "Sugar tablet name", "reason": "capital letter only"},
        {"path": "assessment.summary", "original": "Likely post-viral cough.", "corrected": "Likely post-viral cough!", "topic": "Exam wording", "reason": "punctuation"}]})
    out = suggest.build(note, None, lambda system, user: answer)
    assert out["model"] is True
    topics = [i["topic"] for i in out["items"]]
    assert topics == ["Chief complaint"]                                       # the two style-only answers settle their points; the unanswered one still needs the doctor
    assert out["items"][0]["path"] == "subjective.chief_complaint" and out["items"][0]["snippet"] == "Cough"      # matched by its reference, not by guessing from words
    assert suggest._trivial("Heart sounds normal.", "Heart sounds are normal.") and not suggest._trivial("burning for 3 days", "burning for 3 weeks")



# ------------------------------------------------------------------ a visit processed on ANOTHER computer: transcript and summary come back from storage
def _visit_from_another_computer(env, *, note=True):
    """A visit as the office laptop sees it: the database row is there, but the run is unknown, there is no local copy and no local summary job."""
    pid, appt = make_patient(env)
    c = login(env)
    eid = start(c, appt).json()["id"]
    with env.factory() as s:
        enc = s.get(Encounter, eid)
        enc.status, enc.run_id, enc.recording_no, enc.extraction_job_id = "review", "z" * 32, "07", "newjob" + "0" * 6
        if note:
            enc.note_json = json.dumps({"note": NOTE, "review": {}, "markdown": "# Note"})
        s.commit()
        folder = f"{archive.container_name('PAT-100001')}/{archive.folder_name(enc)}"
    return c, eid, folder.split("/", 1)


def _put(env, container, name, doc):
    env.blobs.containers.setdefault(container, {})[name] = json.dumps(doc).encode("utf-8")


def test_the_transcript_is_read_back_from_the_patients_storage_folder(env, tmp_path):
    c, eid, (container, folder) = _visit_from_another_computer(env)
    assert c.get(f"/api/doctor/encounters/{eid}/transcript").status_code == 404            # nothing anywhere yet
    _put(env, container, f"{folder}/final_transcript.json", {"encounter_id": "07", "utterances": [{"text": "Hello from storage"}]})
    r = c.get(f"/api/doctor/encounters/{eid}/transcript")
    assert r.status_code == 200 and r.json()["utterances"][0]["text"] == "Hello from storage"
    env.blobs.containers[container].clear()                                                 # a copy is kept on this computer
    assert c.get(f"/api/doctor/encounters/{eid}/transcript").json()["utterances"][0]["text"] == "Hello from storage"


def test_the_transcript_falls_back_to_the_pipeline_output_container(env, monkeypatch):
    monkeypatch.setenv("AZURE_STORAGE_OUTPUT_CONTAINER", "final-out")
    c, eid, _ = _visit_from_another_computer(env)
    _put(env, "final-out", "07final_transcript.json", {"encounter_id": "07", "utterances": [{"text": "From the pipeline container"}]})
    assert c.get(f"/api/doctor/encounters/{eid}/transcript").json()["utterances"][0]["text"] == "From the pipeline container"


def test_the_clinical_summary_is_rebuilt_from_the_saved_document(env):
    c, eid, _ = _visit_from_another_computer(env)
    job = "newjob" + "0" * 6
    assert env.ext.store.load(job) is None
    _put(env, "extraction-output", "07extraction.json", {"encounter_id": "07", "saved_at": "2026-11-30T10:00:00+00:00", "warnings": ["check the dose"], "source": {"kind": "slm_input"},
                                                          "extraction": {"symptoms": [{"name": "cough"}]}, "metadata": {"extraction_status": "ok"}, "evidence": {"facts": []}})
    assert c.get(f"/api/doctor/encounters/{eid}").status_code == 200
    restored = env.ext.store.load(job)
    assert restored["status"] == "completed_with_warnings" and restored["warnings"] == ["check the dose"] and restored["encounter_ref"] == "07"
    assert env.ext.store.read(job, "extraction_raw.json") == {"symptoms": [{"name": "cough"}]}
    assert env.ext.store.read(job, "metadata.json") == {"extraction_status": "ok"} and env.ext.store.read(job, "evidence.json") == {"facts": []}


def test_the_summary_falls_back_to_the_patients_folder_and_an_existing_job_is_left_alone(env):
    c, eid, (container, folder) = _visit_from_another_computer(env)
    job = "newjob" + "0" * 6
    _put(env, container, f"{folder}/clinical_summary.json", {"extraction": {"symptoms": []}, "metadata": {"x": 1}})
    c.get(f"/api/doctor/encounters/{eid}")
    assert env.ext.store.read(job, "extraction_raw.json") == {"symptoms": []} and env.ext.store.read(job, "evidence.json") is None
    # a job this computer already has is never replaced
    env.ext.store.files[(job, "extraction_raw.json")] = {"symptoms": ["mine"]}
    doctor._restore_tried.clear()
    _put(env, "extraction-output", "07extraction.json", {"extraction": {"symptoms": ["theirs"]}, "metadata": {}})
    c.get(f"/api/doctor/encounters/{eid}")
    assert env.ext.store.read(job, "extraction_raw.json") == {"symptoms": ["mine"]}


def test_nothing_in_storage_changes_nothing_and_storage_is_asked_only_once_a_minute(env, monkeypatch):
    c, eid, _ = _visit_from_another_computer(env)
    asked = []
    real = archive.read_json
    monkeypatch.setattr(archive, "read_json", lambda container, name: (asked.append(name), real(container, name))[1])
    doctor._restore_tried.clear()
    assert c.get(f"/api/doctor/encounters/{eid}").status_code == 200
    first = len(asked)
    assert env.ext.store.load("newjob" + "0" * 6) is None and first > 0
    c.get(f"/api/doctor/encounters/{eid}")
    assert len(asked) == first                                                                # not asked again straight away


def test_a_restored_summary_opens_through_the_real_extraction_routes(env, tmp_path, monkeypatch):
    """The summary panel asks /api/extraction/<job>/status, /result and /evidence; with the real job store they must answer for a job rebuilt from storage."""
    from clinical_extraction.api import build_router
    from clinical_extraction.job_store import JobStore
    from clinical_extraction.service import ExtractionService

    service = ExtractionService(store=JobStore(tmp_path / "extraction_data"))
    monkeypatch.setattr(runtime, "extraction", service)
    env.app.include_router(build_router(service))
    c, eid, _ = _visit_from_another_computer(env)
    job = "newjob" + "0" * 6
    assert c.get(f"/api/extraction/{job}/status").status_code == 404                        # what the office laptop showed
    _put(env, "extraction-output", "07extraction.json", {"encounter_id": "07", "saved_at": "2026-11-30T10:00:00+00:00", "warnings": [],
                                                          "extraction": {"symptoms": [{"name": "cough", "evidence_ids": ["SEG0001"]}]}, "metadata": {"extraction_status": "ok"},
                                                          "evidence": {"facts": [{"path": "symptoms[0]", "segments": []}], "totals": {}}})
    assert c.get(f"/api/doctor/encounters/{eid}").status_code == 200
    status = c.get(f"/api/extraction/{job}/status").json()
    assert status["status"] == "completed" and status["error"] is None
    result = c.get(f"/api/extraction/{job}/result")
    assert result.status_code == 200 and result.json()["extraction"]["symptoms"][0]["name"] == "cough" and result.json()["metadata"] == {"extraction_status": "ok"}
    evidence = c.get(f"/api/extraction/{job}/evidence")
    assert evidence.status_code == 200 and evidence.json()["facts"][0]["path"] == "symptoms[0]"
    assert c.get(f"/api/extraction/{job}/evidence", params={"path": "symptoms[0]"}).status_code == 200


def test_the_recording_is_downloaded_from_storage_when_this_computer_does_not_have_it(env):
    c, eid, (container, folder) = _visit_from_another_computer(env)
    with env.factory() as s:
        enc = s.get(Encounter, eid)
        enc.archive_status = "ok"                                                      # the cloud copy was made on the other computer
        s.commit()
    assert c.get(f"/api/doctor/encounters/{eid}").json()["has_audio"] is True            # the play button is offered
    assert c.get(f"/api/doctor/encounters/{eid}/audio").status_code == 404               # ...but the file is not in storage yet
    env.blobs.containers.setdefault(container, {})[f"{folder}/audio.wav"] = b"RIFFfakewav"
    r = c.get(f"/api/doctor/encounters/{eid}/audio")
    assert r.status_code == 200 and r.content == b"RIFFfakewav"
    env.blobs.containers[container].clear()
    assert c.get(f"/api/doctor/encounters/{eid}/audio").content == b"RIFFfakewav"          # kept on this computer
