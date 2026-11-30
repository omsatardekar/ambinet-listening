# 06 — Security: sign-in, roles, permissions, consent, audit and per-patient storage

How the pieces fit together for privacy. Some topics have their own documents — this one **ties them together** and adds what the others did not cover.

| Already explained elsewhere | Where |
|---|---|
| JWT cookie, password rules, lock-out, temporary passwords | `02` §1 |
| Consent states (valid / expired / outdated / withdrawn) and the check-in gate | `02` §2.3, §3 |
| Referrals and what another doctor can open | `05` |
| What is sent to the AI models, and the checks on their output | `03`, `04` |

Everything below was checked in the code. Where something is **not** protected, it says so.

---

## 1. The security model on one page

```
        WHO ARE YOU?                WHAT MAY YOU DO?                  WHAT MAY YOU SEE?                 WHAT HAPPENED?
   ──────────────────────      ──────────────────────────      ───────────────────────────      ─────────────────────
   sign-in (argon2id)          3 roles, checked on the          doctors: only linked patients     audit log: every
   JWT in httpOnly cookie      SERVER for every request         receptionist: registration only   sensitive action,
   15 min idle / 10 h max      + 7 admin-switchable             admin: management, never          who / what / patient
   lock after 5 failures       permissions                      clinical content                  / when / IP
```

Design principles to quote:
1. **The server decides, never the screen.** Hiding a button is never the only protection; every route re-checks role, permission, patient link and consent.
2. **Least privilege.** Each role sees the minimum it needs (section 2).
3. **Nothing is silent.** Sensitive reads and every change are written to a log nobody can edit from the app.
4. **Safe by default.** New accounts must change their password; no consent → no recording; unsigned notes stay private to their author; a signed note is locked.
5. **Data minimisation.** The AI services get only the spoken text — never registration data (document 03/04).

---

## 2. Roles — who can do what

Three roles (`models.ROLES`): `admin`, `receptionist`, `doctor`. Each API group is guarded by `require_role(...)`:

| Area | URL prefix | Allowed role |
|---|---|---|
| sign-in, "who am I", change password | `/api/auth` | everyone (own account) |
| user accounts, activity log, permissions, patients (management), consents (management), referrals (management), audit, AI monitoring | `/api/admin` | **admin only** |
| patient registration and search, consent collection, appointments, check-in, doctor board | `/api` and `/api/frontdesk` | **receptionist only** |
| my patients, visits, notes, referrals, tasks, analytics, voice directory | `/api/doctor` | **doctor only** |
| recording, pipeline, clinical summary, SOAP, voice | `/api/pipeline`, `/api/extraction`, `/api/soap`, `/api/wake` | open unless the **pipeline gate** is switched on (section 7) — then **doctor only** |

Crucially, roles do **not** overlap:

| | Admin | Receptionist | Doctor |
|---|---|---|---|
| Register / edit patient demographics | corrects errors, merges duplicates | **yes** | no (read-only chart header) |
| Take or withdraw recording consent | records from a paper form, fixes, withdraws | **yes** | no |
| Book / check in | no | **yes** | no |
| Start a visit, record, sign | **no** | **no** | **yes** |
| Read notes, transcripts, recordings, summaries | **never** | **never** | yes, for linked patients |
| Create staff, reset passwords, set permissions | **yes** | no | no |
| See the audit log | **yes** | no | no |

> "An administrator manages the practice but **never reads clinical content**: nothing in the admin routes returns a note, a transcript or a recording." (comment in `admin_ops.py`; test it yourself by trying the admin routes.)
> "The receptionist sees registration data only. Nothing clinical is reachable from the front desk." (comment in `frontdesk.py`)

---

## 3. Permissions the admin can switch (`permissions.py`)

On top of roles there are seven **switches**, set in Admin → Permissions, checked **on the server at the moment of the action** (`permissions.require`):

| Key | Label | Applies to |
|---|---|---|
| `patients.view` | View patient records | doctor, receptionist |
| `patients.register` | Register patients | receptionist |
| `consent.collect` | Collect recording consent | receptionist |
| `encounters.create` | Start encounters | doctor |
| `referrals.create` | Create referrals | doctor |
| `audio.view` | Play visit recordings | doctor |
| `notes.export` | Export notes | doctor |

- Default is **allowed**; a saved row in `role_permissions` can switch it off for a role. Admins **always keep everything**.
- A change is written to the audit log (`PERMISSION_CHANGED`) and takes effect on the next request.
- **Not switchable, on purpose** (they are rules, not permissions): consent before recording, a doctor sees only their own patients, a signed note is locked.

Example answer: *"Can you stop doctors from playing recordings?"* — "Yes: one switch in the admin panel, enforced on the server."

---

## 4. Patient access: who may open which patient

Table `patient_doctor_access` — one row per (patient, doctor), type `primary` or `shared` (details and tested behaviour in `05`).

- A doctor's patient list is exactly the rows with their id; asking for a patient who is not linked gives **403 `no_access`**.
- Visits belong to the doctor who made them. Another linked doctor can **read signed** notes, never draft ones, never change anything.
- The administrator links / unlinks doctors (`DOCTOR_MAPPED`, `DOCTOR_UNMAPPED`); an approved referral links automatically.
- ⚠ Known point from `05`: the chart *lists* only the last two visits of other doctors for shared access, but the server would let a linked doctor open any *signed* visit of that patient by its link. Say this honestly if asked.

---

## 5. Consent

(The consent flow is in `02`; this is the security view.)

- Stored in `consents`: version, signer (patient or representative + relationship), the **drawn signature as an image**, signing and expiry time (+365 days), who collected it, and status. **A row is never edited:** a new signature replaces it, or it is *withdrawn* (with who, when and why).
- **Enforced in two places on the server:** check-in (`consent_required` 409) and starting a visit (409 + `RECORDING_BLOCKED_NO_CONSENT` in the log). Wording versions: changing `CURRENT_VERSION` makes every earlier consent "outdated" until re-signed.
- An admin can record a consent from a **paper form** (`source = admin_entry`, with dates validated) or correct one — all logged.
- Limits (say them): the wording is **draft demo text**; withdrawing consent **stops new recordings** but does not delete existing notes or links; there is **no separate consent for sharing** with a referred doctor (`05` §5).

---

## 6. The audit log

### What is logged and how
- Table `activity_log`: **time (UTC), who, action, target, detail, IP address.** Written **only by the server**; there is **no route to edit or delete** an entry.
- About 45 different actions across 7 categories (list in `02` §4): sign-in and passwords, users and permissions, patient records, visits and notes, recording consent, referrals, appointments.
- It records **views** too, not only changes: chart viewed, note viewed, transcript viewed, audio played, note exported. Repeats of the same view by the same person within 15 minutes are logged once so that a refreshing screen does not flood the log.
- Failed and blocked sign-ins are logged with the IP; an audit **export** is itself logged (`AUDIT_EXPORTED`).

### What it deliberately does *not* contain
- **No clinical text.** `detail` holds the record number, the visit's short id and the action (e.g. `PAT-100248 · visit 9f3a1c2e`) — never a note, a symptom or a transcript line.
- Staff appear as a **staff code** (`DOC-001`) plus name.

### Using it (Admin → Audit)
- Filter by **person, role, category, patient, action, date range** and free text; page through 50 at a time; **export CSV** (up to 5 000 rows).
- The CSV escapes values that start with `= + - @` so a spreadsheet can never run a cell as a formula (`_safe`) — a real attack on exports, worth mentioning.

### Honest limits
- The log is **append-only through the app**, but a **database administrator** could still alter rows directly; there is no cryptographic chain or external write-once copy. (A possible next step: ship the log to immutable storage.)
- There is no automatic alerting (for example "10 failed logins") — an administrator has to look.

---

## 7. The "pipeline gate" — an important setting

The recording, transcription, clinical summary, SOAP and voice routes belong to the **original demo** and work **without sign-in** so that `/previous` keeps working unchanged. The switch `PIPELINE_REQUIRES_LOGIN=1` in `.env` turns on `gate.py`: those routes (and the voice WebSocket) then answer **only to a signed-in, active doctor who has already set a real password**; anyone else gets 401, or the WebSocket is closed (code 1008).

State plainly:
- On this machine's `.env` the setting is **not present**, so the gate is **off** and these routes do not check who you are.
- The mitigation is the network setup: the demo starts the backend on **`127.0.0.1` only** (`start_demo.ps1`), so it cannot be reached from other computers. The WebSocket also checks the browser's `Origin` against a short allow-list (`localhost`/`127.0.0.1`, ports 5173 and 8000).
- For any shared machine or real use: set `PIPELINE_REQUIRES_LOGIN=1` (the web app at `/` works with it; the old page at `/previous` would then need a doctor sign-in too).

---

## 8. Where the data lives, and how it is protected

| Data | Where | Protection |
|---|---|---|
| Staff, patients, consents, appointments, visits, referrals, audit | **Azure SQL Database** (or a local SQLite file `local_data/webapp.db` when Azure SQL is not configured) | connection **encrypted** (`Encrypt=yes`, certificate must be valid); access by SQL user/password in `.env`; the SQL server's **firewall** allows only listed IP addresses (the office laptop) |
| Passwords | `users.password_hash` | **argon2id** hash; the plain text is never stored |
| Drawn consent signature | `consents.signature_png` | stored in the database as an image (data URL) |
| Recordings, transcripts, summaries, notes | **Azure Blob Storage** — the pipeline's four containers (audio, transcript, final, SLM input) + extraction and SOAP containers + **one container per patient** | HTTPS to Azure; the storage account key lives only in `.env` on the server; the browser never talks to storage |
| The original microphone clip | `offline_recordings/` on this computer | local only, git-ignored; can be deleted with the trash icon before sending |
| Local mirror of each visit | `local_data/encounters/<visit>/` | local only, git-ignored |
| Pipeline run state | server memory | gone on restart (the files above are not) |
| Job files of the two AI services | `extraction_data/`, `soap_data/` | local only, git-ignored |
| Secrets | `.env` | **never committed** (git-ignored); `.env.example` has the names only |

**Encryption in transit:** the browser ↔ backend link is plain HTTP on `localhost` in the demo (it never leaves the computer); everything from the backend to Azure (SQL, Blob, Speech, Foundry, Azure ML) is HTTPS/TLS.
**Encryption at rest:** provided by the Azure services themselves (SQL Database and Storage encrypt data at rest by default). The local files on the laptop rely on the laptop's own disk protection (for example BitLocker) — **say that the laptop should have full-disk encryption.**

### Which database is the app using? (and why "local" can happen)

The app picks its database **only from `.env`**, never from whether a connection works (`backend/app/webapp/db.py::database_info`):

| `.env` | Database |
|---|---|
| `DATABASE_URL` set | that URL |
| **all four** of `AZURE_SQL_SERVER`, `AZURE_SQL_DATABASE`, `AZURE_SQL_USER`, `AZURE_SQL_PASSWORD` set (not blank) | **Azure SQL** |
| **anything else** (one missing or blank, or none) | the **local SQLite file** `local_data/webapp.db` — visits saved there exist on that computer only |

So a **firewall rule only makes Azure SQL reachable; it cannot make the app choose it.** If a laptop shows "local data" even after the firewall was opened and the server restarted, that laptop's `.env` is missing or has a blank value (`.env` is not in Git, so it must be filled in by hand on each computer).

**How to see which one is in use:** the backend start-up log says `Web app database: mssql (azure_sql)` or `USING THE LOCAL SQLITE DATABASE (… these AZURE_SQL_* settings are missing or empty: …)`; and `GET /api/health` returns `"database": {"kind": "azure_sql" | "sqlite" | "custom", "reason": …}` (no server names or secrets). Setting `REQUIRE_AZURE_SQL=1` makes the server **refuse** to start on the local file, which is the safe setting for a demo laptop.

### Per-patient storage (`archive.py`)
- Each patient has **their own container**: MRN `PAT-100248` → `patient-100248` (names are lower-case letters, digits and hyphens, max 63). The container is created the first time something is written for that patient and is tagged with the MRN.
- Each visit has its **own folder**: `enc-<date>-<first 8 of the visit id>/` containing `audio.wav`, `final_transcript.json`, `clinical_summary.json`, `soap_note.json` and `.md`, `note_edits.json` + the AI's original `soap_note_ai.json` if edited, `signed_record.json` at signature, and `encounter.json` (who, when, status, the pipeline references, file list, the note fingerprint).
- Files are written **in the background** after the response (the doctor never waits); a failed cloud copy does **not** block the visit — the status shows `local_only` or `failed` and the doctor can retry (`POST …/archive`).
- **What this gives you:** one patient's data can be found, exported, put on legal hold, or deleted **as a unit**, without touching anyone else's.
- ⚠ **What it does not give you (yet):** the containers are an *organisation* of the data, not a separate security boundary — the server uses one storage account key for all of them. Per-patient access control (a SAS link or role assignment per container) would be a further step.

---

## 9. Other protections worth naming

| Topic | What the code does |
|---|---|
| **SQL injection** | all database access goes through SQLAlchemy with bound parameters; the only hand-written SQL is the start-up "add a missing column", built from fixed model names |
| **Cross-site scripting** | the screens are React, which escapes text by default; there is **no** use of `dangerouslySetInnerHTML` / `innerHTML` anywhere in the frontend |
| **Cross-site request forgery / other websites** | cookie is `SameSite=Lax`, httpOnly; **no CORS is enabled** (the browser reaches the API through the same origin via the dev proxy), so another website cannot read API answers |
| **Input validation** | every request body is validated (types, lengths, formats, allowed values); unknown fields are rejected where it matters (`extra="forbid"` for patient updates) |
| **Uploads** | `.wav` only; extension *and* the first 12 bytes (`RIFF…WAVE`) are checked; size limited; empty files refused; the name is sanitised; temp files are removed after processing |
| **Path safety** | voice recording ids must match `^\d{8}-\d{6}-[a-f0-9]{6}$` before any file is touched; the recording that is still running cannot be deleted |
| **Error messages** | users get plain sentences; technical detail goes to the server log only, with **keys, SAS signatures and URLs redacted** (`_safe_exception_detail`); the clinical-model client never echoes response bodies |
| **Logs** | patient-related text is **not written to logs or error messages** in the extraction and SOAP modules (only the exception type) |
| **Identifiers** | all record ids are random 32-hex values (not guessable counters); the human MRN is separate |
| **Account safety** | cannot deactivate yourself or the last admin; deactivation works on the very next request |
| **Time** | all timestamps UTC |
| **Repository** | `.env`, `local_data`, `speaker_data`, `extraction_data`, `soap_data`, recordings in `offline_recordings` and large model weights are **git-ignored** |

---

## 10. Honest list of what is *not* there yet (present it as the roadmap)

1. **Two-factor sign-in** and **e-mail "forgot password"** (an admin resets passwords today).
2. **Per-IP rate limiting** (lock-out is per account) and security headers (CSP, HSTS) — needed when exposed beyond `localhost`; HTTPS termination in front of the app for production.
3. **Tamper-evident audit log** (write-once storage or hash chain) and automatic alerts.
4. **Per-patient storage access control** (separate keys or SAS per container) and **retention / deletion policy** automation.
5. **A separate sharing consent** and patient notification for referrals (`05`).
6. **Enforcing the "last two visits" rule** on the server for shared doctors (`05`).
7. **Pipeline gate on by default** (`PIPELINE_REQUIRES_LOGIN=1`) for any shared computer.
8. **Legal review** of the consent wording; regional rules (recording consent differs by state; health-privacy law applies to real patient data).
9. **Everything in the demo is synthetic data.** This is a demonstration system, **not** a certified medical device and **not approved for real patient data.**
10. Housekeeping: the code repository on GitHub currently contains the **demo logins** (`data/01_staff_accounts.md`, redacted in the pushed copy) and synthetic recordings; keep the repository **private**.

---

## 11. Likely questions, with short answers

**"How do you protect patient data?"** Four layers: sign-in with hashed passwords and short-lived cookies; server-checked roles and a patient link; consent before any recording; and an audit log of every view and change. Data sits in encrypted Azure services; the AI services only receive the spoken text.

**"What can the administrator see?"** User accounts, patient registration data, appointment counts, consent status, referrals and the audit log. **Never** notes, transcripts, summaries or recordings.

**"What can the receptionist see?"** Registration data, insurance, consent, appointments. Nothing clinical.

**"Can a doctor browse every patient?"** No — only patients linked to them, and only signed notes of other doctors' visits.

**"How do we know who opened a record?"** The audit log: who, what, which patient, when, from which address. Views of notes, transcripts and recordings are included.

**"Can the log be edited?"** Not through the application. (A database administrator has database-level access; for stronger guarantees the log can be copied to write-once storage.)

**"Where are the recordings stored?"** In our Azure Blob storage account: in the pipeline's containers and in the patient's own container. A working copy of the microphone clip stays on the doctor's computer until deleted.

**"Is it encrypted?"** Over the internet, always (HTTPS/TLS to Azure). At rest by the Azure services. The laptop itself should use disk encryption. Passwords are one-way hashed.

**"What if a laptop is stolen?"** Sessions expire in 15 minutes, the admin can deactivate the account instantly, the secrets are only in the `.env` file (rotate the keys), and the database firewall only admits the office's address. Use full-disk encryption on the laptop.

**"Is it HIPAA / GDPR compliant?"** No certification is claimed. The system is built with the controls those regimes expect (access control, audit, consent, minimisation, encryption), but compliance also needs policies, agreements with Microsoft, risk assessments and legal review. It is a demonstration with synthetic data.

**"What happens when a patient withdraws consent?"** Check-in and recording are blocked immediately. Existing notes and records stay (they are part of the record); the admin can unlink doctors.

**"What if the AI service is breached?"** The AI services receive only spoken text with no patient identifiers, and the Azure services are in our own subscription.

**"Is the voice assistant listening all the time?"** The wake-word recogniser runs **locally and offline** on the computer; nothing is sent anywhere until a recording is saved and the doctor presses the button to process it. (Details in the voice document.)

---

## 12. Where to look in the code

| You want to show | Open |
|---|---|
| password hashing, JWT, rules | `backend/app/webapp/security.py` |
| login, guards, `require_role` | `backend/app/webapp/auth.py` |
| permission switches, staff codes | `backend/app/webapp/permissions.py` |
| the pipeline gate | `backend/app/webapp/gate.py` |
| tables (users, consents, access, activity log) | `backend/app/webapp/models.py` |
| patient link and access rules | `backend/app/webapp/doctor.py` (`_my_patient`, `_encounter`), `frontdesk.py` (`ensure_access`) |
| consent logic and wording | `frontdesk.py` (`consent_state`), `consent_text.py` |
| audit screen and CSV export | `backend/app/webapp/admin_audit.py` |
| per-patient storage | `backend/app/webapp/archive.py` |
| database connection and Azure SQL | `backend/app/webapp/db.py` |
| settings (names only) | `.env.example` |
| what is ignored by git | `.gitignore` |
| demo start (127.0.0.1 only) | `start_demo.ps1` |

**Next documents** (proposed): `07` the voice assistant ("Hey Asha": wake word, commands, aliases, dialogs), `08` the model and fine-tuning story (training rounds, scores, Azure ML deployment), `09` the demo script and the full question list.
