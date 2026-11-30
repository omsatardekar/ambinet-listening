# 02 — How a patient moves through the clinic, the statuses, the API calls and the sign-in security

Read `01_project_structure.md` first (it tells you which file is which). This document explains **what happens, in what order, which API is called, and what the server checks** — from the first administrator account to a signed note.

Every statement here was checked against the code. The file and function names are given so you can open them live in front of the authorities.

---

## 0. The whole journey in one picture

```
 ADMIN                    RECEPTIONIST                         DOCTOR                              ADMIN (oversight)
 ─────                    ────────────                         ──────                              ─────────────────
 1 first admin exists     3 register patient  (PAT-100xxx)     7 sees patient in "waiting"         11 dashboard counts
   (from .env)            4 collect consent  (signature)       8 starts visit  → encounter         12 audit log (who did what)
 2 creates staff          5 book appointment                      status in_progress                13 referrals, merge duplicates,
   (temp password)        6 check-in (needs VALID consent)     9 records / uploads audio             consent fixes, permissions
                             appointment: checked_in              encounter: processing
                                                               10 note ready → review → SIGN
                                                                  encounter: signed
                                                                  appointment: completed
```

Two rules hold the whole thing together:

1. **No valid consent → no check-in and no recording.** The server refuses; hiding a button is never the only protection.
2. **A doctor only sees patients that were linked to them** (table `patient_doctor_access`). Nothing is copied between doctors.

---

## 1. Sign-in and security (the part people will ask about most)

### 1.1 What technology is used

| Question | Answer | Where in the code |
|---|---|---|
| How is the password stored? | **argon2id hash** (library `argon2-cffi`). The plain password is never stored and the hash never leaves the server. | `backend/app/webapp/security.py` → `hash_password`, `verify_password` |
| Is it JWT? | **Yes.** A signed token, algorithm **HS256**, made with PyJWT. | `security.py` → `issue_token`, `read_token` |
| Where does the token live? | In an **httpOnly cookie** called `ac_session`, `SameSite=Lax`, `Secure` when the site is https (or `COOKIE_SECURE=1`). JavaScript in the page cannot read it. | `auth.py` → `_set_cookie` |
| What is inside the token? | Only `sub` (user id), `iat` (issued at), `start` (when the session began), `exp` (expiry). **No role, no name, no permissions.** | `security.issue_token` |
| What signs it? | The secret `JWT_SECRET` in `.env`. If it is empty the server makes a random temporary one and logs a warning; then everyone is signed out whenever the server restarts. | `security.py` top |
| How long does a session last? | **15 minutes idle** (`SESSION_IDLE_MINUTES`), and **never more than 10 hours** in total (`SESSION_MAX_HOURS`). | `security.py` |
| Is the idle timer renewed? | Yes, **on every API request** a new token and cookie are issued ("sliding" expiry), but the 10-hour cap is measured from `start` and never extends. | `auth._user_from_request` → `issue_token(user.id, session[1])` |
| Where is the role checked? | **In the database, on every request.** The token only says *who*; the role and `is_active` are read fresh. So if an admin deactivates a user or changes a role, it takes effect on the very next click, not when the token expires. | `auth._user_from_request` |
| Why a cookie and not "Authorization: Bearer" in localStorage? | An httpOnly cookie cannot be stolen by injected JavaScript (XSS). The frontend uses `credentials: "same-origin"` and never touches the token. | `frontend/src/app/api.ts` |

**Short answer to "do you use JWT?":** *Yes — a short-lived HS256 JWT in an httpOnly, SameSite cookie. It carries only the user id; the role is looked up in the database on every request, so access can be withdrawn instantly.*

### 1.2 Password rules

`security.password_problem()`:

- at least **10** and at most **128** characters;
- must contain an upper-case letter, a lower-case letter and a number;
- must not contain the e-mail name (the part before `@`, when it is 4+ characters).

On top of that, `change_password` refuses the **same password as the current one**.

### 1.3 Login, step by step (`POST /api/auth/login`, `auth.py::login`)

1. E-mail is trimmed and lower-cased; the user is looked up case-insensitively.
2. If the account is **locked** (`locked_until` in the future) → it still runs a fake hash check (so timing is the same), writes `LOGIN_BLOCKED_LOCKED`, answers **429** "Too many failed attempts".
3. Password is verified with argon2. If the e-mail does not exist, it verifies against a **dummy hash** — so a wrong e-mail and a wrong password take the same time and give the **same message** ("Incorrect e-mail or password."). This prevents anyone discovering which e-mails exist.
4. On failure: `failed_attempts += 1`. At **5** failures (`LOGIN_MAX_FAILED_ATTEMPTS`) the account is locked for **15 minutes** (`LOGIN_LOCK_MINUTES`) and the counter resets. Writes `LOGIN_FAILED` (with the IP).
5. A deactivated user (`is_active = false`) gets the same generic failure.
6. On success: counters reset, `last_login_at` set, `LOGIN_SUCCESS` logged, cookie issued, and the user object (with role, `must_change_password`, permissions list) returned to the browser.

Other auth routes: `POST /api/auth/logout` (logs `LOGOUT`, clears the cookie), `GET /api/auth/me` (who am I — called when the page loads), `POST /api/auth/change-password`.

### 1.4 The three guards every other route uses (`auth.py`)

```
session_user   → valid cookie + user exists + active              (even if the password still must be changed)
current_user   → session_user + must_change_password is false     (else 403 "password_change_required")
require_role("doctor") → current_user + role is in the allowed list (else 403 "You do not have access to this.")
```

So a user with a temporary password **cannot do anything** except change the password — every other route returns 403 until they do.

Frontend mirror: `frontend/src/app/auth.tsx` → `RequireRole` sends you to `/login` if not signed in, to `/change-password` if `must_change_password`, and to your own home if you open another role's page. The server does not trust this — it is only for convenience.

When any API call returns **401** (session ended), `api.ts` fires an `auth:expired` event and `AuthProvider` shows "Your session ended. Please sign in again."

### 1.5 Where the "first-time password" comes from — three cases

**(a) The very first administrator** — `auth.ensure_bootstrap_admin()`, run at server startup (`main.py`):

- Only runs when the `users` table is **empty**.
- Reads `ADMIN_BOOTSTRAP_EMAIL`, `ADMIN_BOOTSTRAP_PASSWORD`, `ADMIN_BOOTSTRAP_NAME` from `.env`.
- Checks the password against the same rules; creates the admin with `must_change_password = True`.
- If the variables are missing it logs a warning and nobody can sign in.

**(b) Every other staff member — created by an admin** — `POST /api/admin/users` (`admin.py::create_user`):

1. Only role `admin` may call it (`Admin = Depends(require_role("admin"))`).
2. E-mail must be new (else **409** "An account with this e-mail already exists").
3. The server **generates the temporary password itself**: `temporary_password()` = **three random words + four digits**, for example `Cedar-Falcon-Amber-4827`.
   - words come from a fixed list of 30 (`_WORDS`), chosen with `secrets.choice` (cryptographically secure, not `random`);
   - digits = `secrets.randbelow(9000) + 1000` → always 4 digits (1000–9999);
   - it satisfies the password rules (upper + lower + digits + 10+ characters).
4. The password is **hashed (argon2id)** and the **hash** goes into `users.password_hash`; `must_change_password = True`.
5. `permissions.ensure_staff_codes()` gives the staff ID (`DOC-001`, `REC-001`, `ADM-001`; numbers are never reused).
6. `USER_CREATED` is written to the activity log.
7. The API response contains `temporary_password` **once**. The admin screen shows it so the admin can pass it to the staff member. It is **not stored anywhere in readable form**, so it can never be shown again — only reset.

Doctors also get a `specialty`; for other roles it is forced to empty.

**(c) Forgotten password**

- Admin → `POST /api/admin/users/{id}/reset-password`: new temporary password, `must_change_password = True`, `failed_attempts = 0`, `locked_until = None` (also unlocks). Cannot be used on yourself ("Use Change password for your own account"). Logs `PASSWORD_RESET`.
- If the **only admin** is locked out: command line `python scripts/reset_password.py you@clinic.org` (same database, same temporary-password generator, writes to the audit log).

### 1.6 First sign-in with a temporary password

1. Login succeeds, but the returned user has `must_change_password: true`.
2. The frontend sends you to `/change-password`.
3. `POST /api/auth/change-password` with `current_password` and `new_password`: current must match, new must differ from it and pass the rules, then the hash is replaced, `must_change_password = False`, `PASSWORD_CHANGED` is logged.
4. Now `current_user` lets the user through and they land on their home (`/admin`, `/front-desk`, `/doctor` — the `HOME` map in `auth.tsx`).

### 1.7 Other protections around sign-in

| Protection | Detail |
|---|---|
| Admin cannot lock themselves out | You cannot deactivate or change the role of **your own** account, and there must always be **at least one active administrator** (`admin.update_user`). |
| Deactivated user | Cannot sign in, and an existing session stops working at the next request (the database is checked every time). |
| Pipeline lock for the old demo page | `gate.py` (`PipelineLoginGate`): when `PIPELINE_REQUIRES_LOGIN=1`, the routes `/api/pipeline`, `/api/extraction`, `/api/soap`, `/api/wake` (and the voice WebSocket) answer **only to a signed-in doctor**. It is off by default so the earlier demo at `/previous` still works. |
| Role permissions an admin can switch | `permissions.py`: 7 switches (view records, register patients, collect consent, start encounters, create referrals, play recordings, export notes) for doctor/receptionist. Checked **on the server** at the moment of the action (`permissions.require`). Admins always keep everything. |
| Things that can **not** be switched off | consent before recording, "doctor sees only own patients", "signed note is locked". These are rules, not permissions. |
| Activity log | Everything below writes a row to `activity_log` (who, action, target, detail, IP). There is no API to edit or delete it. |

### 1.8 Honest limits (say these before they ask)

- There is **no e-mail based "forgot password"** and no two-factor sign-in — an admin resets passwords. (Sensible for a clinic demo; list as "next step".)
- Lock-out is **per account**, not per IP address.
- The `Secure` cookie flag is only set when the site is served over https (or `COOKIE_SECURE=1`). On the office laptop over plain http it is not set.
- Consent wording in `consent_text.py` is **draft demo wording**; a real clinic's legal team must replace it.
- The audit log has no cryptographic chain (it is write-only through the app, but a database administrator could still change rows directly).

---

## 2. Status maps (memorise these four)

### 2.1 Appointment (`appointments.status`)

```
scheduled ──check_in──▶ checked_in ──doctor starts visit──▶ in_room ──note signed──▶ completed
    │  ▲                    │  ▲                               │
    │  └──undo_check_in─────┘  └──visit cancelled──────────────┘   (in_room → back to checked_in)
    ├──cancel──▶ cancelled        (cancel is allowed from scheduled or checked_in)
    └──no_show──▶ no_show         (only from scheduled)
```

Receptionist transitions are in `frontdesk.py::_TRANSITIONS`:
`check_in` (scheduled→checked_in) · `undo_check_in` (checked_in→scheduled) · `cancel` (scheduled/checked_in→cancelled) · `no_show` (scheduled→no_show). Anything else → **400** "This appointment is … so that is not possible."
`in_room` and `completed` are set only by the doctor module.

### 2.2 Encounter = one visit (`encounters.status`)

```
in_progress ──recording sent (POST …/run)──▶ processing ──SOAP draft attached──▶ review ──doctor signs──▶ signed (locked)
     ▲                                          │
     └────── pipeline failed (auto) ────────────┘
any unsigned state ──cancel──▶ cancelled
```

- `in_progress`: visit open, waiting for / recording audio.
- `processing`: audio went to the pipeline (transcription → clinical summary → SOAP).
- `review`: a SOAP **draft** exists; doctor reads, edits, accepts suggestions.
- `signed`: locked; stored fingerprint; nobody can edit (409 "already_signed").
- If the transcription fails, `_sync_run` puts the visit **back to `in_progress`** and logs `RECORDING_FAILED`, so the doctor can try again.

### 2.3 Consent (`consents.status` + a computed state)

Stored: `active` or `withdrawn`. The screen shows a **computed** state from the patient's **latest** consent (`frontdesk.consent_state`):

| State | Meaning |
|---|---|
| `valid` | active, current wording version, not expired (valid **365 days**) |
| `missing` | no consent at all |
| `expired` | older than 365 days |
| `outdated` | signed an older wording version than `CURRENT_VERSION` (add a new version in `consent_text.py` and everyone must re-sign) |
| `withdrawn` | patient withdrew it |

Only `valid` allows check-in and recording. A consent row is **never edited**: a new signature replaces it, or it is withdrawn.

### 2.4 Referral (`referrals.status`)

```
pending ──approve──▶ approved ──complete──▶ completed
   │──reject──▶ rejected
   └──sender cancels──▶ cancelled
```

Approving grants the receiving doctor **shared** access to the patient.

### 2.5 Other small ones

- Insurance (computed, `insurance_state`): `none` · `self_pay` · `unverified` · `verified`. Editing the card clears the verification.
- Doctor task: `open` → `done`.
- Doctor board (receptionist dashboard): `busy` if a patient is `in_room` or a visit is `in_progress/processing`, otherwise `available`.
- Archive status of a visit: `pending | ok | partial | failed | local_only`.

---

## 3. Step by step — what each person does and what the system does

### Step 1 — Admin creates staff
*(Admin panel → Users)*

| UI action | API | What the server does |
|---|---|---|
| open list | `GET /api/admin/users` | assigns missing staff codes, returns all users |
| add user | `POST /api/admin/users` `{full_name, email, role, specialty?}` | makes temporary password (§1.5b), hashes, inserts, logs `USER_CREATED`; **returns the password once** |
| edit / deactivate | `PATCH /api/admin/users/{id}` | guards: not yourself, not the last admin; logs `USER_UPDATED / USER_ACTIVATED / USER_DEACTIVATED` |
| reset password | `POST /api/admin/users/{id}/reset-password` | new temporary password, unlock, must change; logs `PASSWORD_RESET` |

### Step 2 — Receptionist registers the patient
*(Front desk → Register patient; file `frontdesk.py`, route prefix `/api`)*

`POST /api/patients` (role `receptionist` + permission `patients.register`):

1. **Validation** by `PatientIn` (pydantic): names must contain a letter; date of birth not in the future and not before 1900; phone normalised to `(555) 123-4567` (10 digits, a leading US `1` is dropped); US state from a list; ZIP `12345` or `12345-6789`; if an insurer other than *Self-pay* is chosen, the **member ID is required**; choosing Self-pay clears member/group.
2. **Duplicate guard:** same first name + last name + date of birth (case-insensitive) already exists → **409 `possible_duplicate`** with that patient's summary. The receptionist can still continue by sending `confirm_duplicate: true`.
3. If a primary doctor is chosen it must be an active doctor.
4. **The record number (MRN):** `_next_mrn()` takes the highest existing MRN and adds one → `PAT-100001`, `PAT-100002` … If two receptionists save at the same instant and get the same number, the database's unique constraint rejects one (`IntegrityError`); the code rolls back and **tries the next number up to 4 times**, then answers **503 `busy`**.
5. Inserts the `patients` row (`phone_digits` is saved too, for searching by phone).
6. If a primary doctor was chosen, inserts `patient_doctor_access` (`primary`) so that doctor sees the patient.
7. Logs `PATIENT_REGISTERED`.

Related: `GET /api/patients?q=` searches by name prefix, MRN, date of birth (formats `YYYY-MM-DD`, `MM/DD/YYYY`…), or last 4+ phone digits — every word typed must match something. `GET /api/patients/{id}` (logs `PATIENT_VIEWED`), `PATCH /api/patients/{id}` (same rules as registration; only changed fields are saved; a changed insurance card clears "verified"; logs `PATIENT_UPDATED` with the field names), `POST /api/patients/{id}/insurance/verify` (400 if none/self-pay).

> The registration form is deliberately left as it was; the receptionist sees **registration data only** — no notes, no recordings.

### Step 3 — Recording consent
`POST /api/patients/{id}/consents` (permission `consent.collect`):

- body: `signed_by` (patient | representative), `signer_name`, `relationship` (required for a representative), `signature_png` (must be a `data:image/png;base64,…` of the drawn signature), `agree: true`.
- Saves a new `consents` row: wording version `1.0`, `signed_at = now`, `expires_at = now + 365 days`, `collected_by`.
- Logs `CONSENT_COLLECTED`.
- Withdraw: `POST /api/consents/{id}/withdraw` (`CONSENT_WITHDRAWN`).
- Admin can also record a consent from a paper form (`POST /api/admin/patients/{id}/consents`, `source = admin_entry`) or correct it.

### Step 4 — Book an appointment
`POST /api/appointments` `{patient_id, doctor_id, scheduled_at, duration_min (10–120), reason}`:

- patient and doctor must exist/be active; time not more than 30 minutes in the past and not more than 366 days ahead;
- `_check_slot`: **409 `doctor_busy`** if that doctor already has an open appointment overlapping, **409 `patient_busy`** if the patient does;
- inserts `appointments` (`scheduled`) and calls `ensure_access` → the doctor now has access to the patient (first doctor = **primary**, later doctors = **shared**; never duplicated);
- logs `APPOINTMENT_SCHEDULED`.

`PATCH /api/appointments/{id}` reschedules (only while `scheduled`, same checks, ignoring itself). `GET /api/appointments?start&end&doctor_id` lists (max 62 days).

### Step 5 — Patient arrives: check-in (the gate)
*Two ways, both end with the patient waiting for the doctor.*

**A. `POST /api/appointments/{id}/status` `{action:"check_in"}`** — checks the transition is allowed **and that consent is `valid`**, else **409 `consent_required`** (with the reason: missing/expired/outdated/withdrawn). Sets `status = checked_in`, `checked_in_at = now`. Logs `APPOINTMENT_CHECK_IN`.

**B. `POST /api/frontdesk/arrivals`** `{patient_id, doctor_id?, reason?}` (`frontdesk_ops.py::arrive`) — the "patient is at the desk" button:

1. Finds the patient's open appointments within −12h / +18h.
2. Already `checked_in` or `in_room` → **409 `already_here`**.
3. Consent not valid → **409 `consent_required`**.
4. **Booked patient:** takes the closest appointment; if a different doctor was chosen it **changes the doctor**; sets `checked_in`.
5. **Walk-in (no booking):** a doctor is required (**422 `choose_doctor`**); the server **creates a new appointment right now** (30 min, reason "Walk-in") and checks it in.
6. `ensure_access` links the patient to that doctor. Returns how many patients are `ahead` of this one in that doctor's queue. Logs `APPOINTMENT_CHECK_IN` ("walk-in" or "booked", assigned to `DOC-00x`).

Because both screens read the same tables, the check-in shows **instantly in the doctor's queue and the admin's numbers** — there is no separate "send to doctor" step.

Front desk dashboard: `GET /api/frontdesk/dashboard?start&end` returns counts (patients, arrived, waiting, in consultation, completed, expected, cancelled), the **waiting queue ordered by check-in time** with minutes waited, the **doctor board** (busy/available, current patient, next appointment) and the **attention list** (consent missing/expired, insurance unverified/none). Also `GET /api/frontdesk/consents` for the consent overview.

### Step 6 — Doctor sees the queue and starts the visit
*(Doctor panel; file `doctor.py` + `doctor_extra.py`, prefix `/api/doctor`)*

| UI | API | Notes |
|---|---|---|
| Today | `GET /api/doctor/today?start&end`, `GET /api/doctor/dashboard` | only **this doctor's** appointments, plus notes waiting for signature |
| My patients | `GET /api/doctor/patients?q=` | join on `patient_doctor_access` — exactly the rows with this doctor's id |
| Chart | `GET /api/doctor/patients/{id}` | needs `patients.view`; `403 no_access` if not on the list; logs `CHART_VIEWED`. A doctor with **shared** access sees their own visits plus the last two others' |
| **Start visit** | `POST /api/doctor/encounters` `{appointment_id | patient_id, reason}` | see below |

`start_encounter` rules, in order:
1. permission `encounters.create`; the appointment must belong to this doctor; the patient must be on this doctor's list;
2. if this doctor already has an **open** visit for the patient (`in_progress/processing/review`) it **returns that same visit** (so reopening never creates a duplicate);
3. appointment `completed/cancelled/no_show` → **409 `appointment_closed`**;
4. appointment still `scheduled` → **409 `not_checked_in`** (the front desk must check the patient in first);
5. consent not valid → **409 `consent_required`** and logs `RECORDING_BLOCKED_NO_CONSENT`;
6. creates the `encounters` row (`in_progress`), sets the appointment to **`in_room`**, logs `ENCOUNTER_STARTED`.

### Step 7 — Recording → transcript → summary → SOAP (links to the existing pipeline)

The pipeline itself (`/api/pipeline/*`, `/api/extraction`, `/api/soap`, `/api/wake`) is the original code and is **not changed**. The doctor module only **attaches** its results to the visit:

| Moment | API | Effect on the visit |
|---|---|---|
| audio sent to the pipeline | `POST /api/doctor/encounters/{id}/run` `{run_id, source: ambient|upload, local_recording_id?}` | run must exist; one recording per visit (409 `already_processing`; 409 `run_in_use` if the run belongs to another visit); sets `processing`, clears old results; logs `RECORDING_PROCESSED` |
| transcript finished | `POST …/transcript-ready` | `_sync_run` reads the pipeline's progress, stores the recording number and duration; background task copies transcript + audio into the patient's storage folder |
| clinical summary finished | `POST …/extraction` `{job_id}` | job must belong to this recording and be finished (409 `wrong_visit`, `not_finished`) |
| SOAP finished | `POST …/soap` `{job_id}` | stores the note and checks, copies chief complaint and assessment summary for the history list, sets **`review`**, logs `NOTE_DRAFT_READY`, starts "suggested corrections" in the background |

`GET …/encounters/{id}` polls and returns the visit with progress. `GET …/transcript`, `GET …/audio` (permission `audio.view`), `GET …/export` (permission `notes.export`) — each of these view/play/export actions is written to the audit log (`TRANSCRIPT_VIEWED`, `AUDIO_PLAYED`, `NOTE_EXPORTED`; "viewed" events are logged once per 15 minutes per record so refreshing does not flood the log).

Everything produced is also saved to the patient's own storage container, `patient-100248/enc-20261130-9f3a1c2e/…` (`archive.py`). If cloud storage is down, the visit is **not blocked**: a local copy exists, `archive_status` says `local_only`/`failed`, and **retry** is `POST …/archive`.

### Step 8 — Review, edit, sign

- **Edit:** `PUT …/note` with `changes: [{path, value}]` — only text fields; `encounter` and `clinician_review` parts are protected (422). Each change is appended to a **change log** `{at, by, path, old, new}`; the model's original is kept separately (`soap_note_ai.json`) next to the doctor's version. The markdown is re-rendered.
- **Suggested corrections:** `GET …/suggestions` (computed in the background by the note-writing model; cached), `POST …/suggestions/refresh`. Applying one is just an edit.
- **Comments:** `PUT …/comments` — the doctor's own additions, signed together with the note.
- **Sign:** `POST …/sign` `{confirm: true, comments}`:
  - only from `review` with a note (else 409 `no_note`); `confirm` must be true (422 `confirm_required`);
  - computes a **SHA-256 fingerprint** over `{encounter id, patient MRN, doctor id, the note, comments, signed_at}`;
  - saves `signed_at`, `signed_by`, `note_sha256`, status **`signed`**; sets the appointment to **`completed`**; logs `NOTE_SIGNED`; writes `signed_record.json` to storage.
  - After this every write returns **409 `already_signed`**. Another doctor with access to the patient may **read** a signed note, never change it.
- **Cancel visit:** `POST …/cancel` — status `cancelled`; if the appointment was `in_room` it goes back to `checked_in`. A signed note cannot be cancelled.

### Step 9 — Referral (doctor → doctor)
`POST /api/doctor/referrals` (permission `referrals.create`; patient must be on my list; specialty from a list; target doctor optional but never myself). The **receiving** doctor (named, or any doctor of that specialty) answers with `POST …/{id}/decide` (`approve|reject`; the sender cannot answer their own); approve adds a **shared** access row for the receiver; then `complete`; the sender can `cancel` while `pending`. The admin can also decide/reassign from the admin panel (`/api/admin/referrals/…`). Logs `REFERRAL_CREATED/APPROVED/REJECTED/COMPLETED/CANCELLED/REASSIGNED`.

### Step 10 — Admin oversight (`/api/admin/*`, files `admin_ops.py`, `admin_audit.py`)

| Screen | API |
|---|---|
| Dashboard | `GET /dashboard`, `GET /attention` — counts for a date window |
| Patients | `GET /patients`, `GET /patients/{id}`, `PATCH` (correct data), `POST …/deactivate`, `…/activate`, `GET /patients/duplicates`, `POST /patients/merge`, `POST/DELETE …/doctors` (map/unmap a doctor) |
| Consents | `GET /consents`, `POST /patients/{id}/consents`, `PATCH /consents/{id}`, `POST …/withdraw` |
| Referrals | `GET /referrals`, `POST …/decide`, `…/reassign` |
| Permissions | `GET/PUT /permissions` |
| Audit log | `GET /audit`, `GET /audit/options`, `GET /audit/export` (CSV) — filter by person, role, category, patient, date |
| AI monitoring | `GET /ai` — jobs and health of the model services |

**Merging duplicates** (`POST /patients/merge`): moves visits, appointments, referrals, consents, tasks and doctor access from the duplicate into the kept record, fills the kept record's empty fields, and **closes the duplicate (`is_active = false`, `merged_into_id` set) — it is never deleted**. Refused if either patient has an open visit.
**Deactivating** a patient hides them from search; nothing is deleted.

---

## 4. Master table of the audit actions (what appears in the Audit log)

| Category | Actions |
|---|---|
| Sign-in and passwords | `LOGIN_SUCCESS`, `LOGIN_FAILED`, `LOGIN_BLOCKED_LOCKED`, `LOGOUT`, `PASSWORD_CHANGED`, `PASSWORD_RESET` |
| Users and permissions | `USER_CREATED`, `USER_UPDATED`, `USER_ACTIVATED`, `USER_DEACTIVATED`, `PERMISSION_CHANGED` |
| Patient records | `PATIENT_REGISTERED`, `PATIENT_VIEWED`, `PATIENT_UPDATED` (front desk), `PATIENT_CORRECTED` (admin), `INSURANCE_VERIFIED`, `PATIENT_DEACTIVATED`, `PATIENT_ACTIVATED`, `PATIENT_MERGED`, `PATIENT_MERGED_AWAY`, `DOCTOR_MAPPED`, `DOCTOR_UNMAPPED` |
| Visits and notes | `ENCOUNTER_STARTED`, `ENCOUNTER_CANCELLED`, `RECORDING_PROCESSED`, `RECORDING_FAILED`, `RECORDING_BLOCKED_NO_CONSENT`, `NOTE_DRAFT_READY`, `NOTE_EDITED`, `NOTE_SIGNED`, `NOTE_VIEWED`, `NOTE_EXPORTED`, `TRANSCRIPT_VIEWED`, `AUDIO_PLAYED`, `CHART_VIEWED` |
| Recording consent | `CONSENT_COLLECTED` (front desk), `CONSENT_RECORDED` and `CONSENT_UPDATED` (admin), `CONSENT_WITHDRAWN` |
| Referrals | `REFERRAL_CREATED/APPROVED/REJECTED/COMPLETED/CANCELLED/REASSIGNED` |
| Appointments | `APPOINTMENT_SCHEDULED`, `APPOINTMENT_RESCHEDULED`, `APPOINTMENT_CHECK_IN`, `APPOINTMENT_UNDO_CHECK_IN`, `APPOINTMENT_CANCEL`, `APPOINTMENT_NO_SHOW` |

Each row stores: time (UTC), who (user id, shown as name/staff code), target patient, a short detail (MRN, visit id — **never clinical text**), and the IP address.

---

## 5. Data and storage facts to quote

- **Database:** Azure SQL when `AZURE_SQL_*` is in `.env` (ODBC Driver 18, encrypted connection); otherwise a local SQLite file `local_data/webapp.db`. Same code for both (SQLAlchemy). `db.py::init_db()` creates missing tables and adds missing nullable columns automatically at startup.
- **Time:** every timestamp is stored as **naive UTC**; the API returns ISO strings ending in `Z`; the browser shows local time.
- **IDs:** records use random 32-character hex ids (`uuid4().hex`), so ids cannot be guessed or counted. Patients also have the human-friendly **MRN** `PAT-100xxx`; staff have `DOC-001`-style codes.
- **Patient files:** one storage container per patient (`patient-<digits of MRN>`), one folder per visit. Audio, transcript, clinical summary, SOAP draft, change log, signed record.
- **Nothing clinical** is stored on the `patients` table — only registration data. Clinical content lives in `encounters` and in storage.
- **Dates and the demo data:** demo patients are fictional and flagged `is_demo`; `python scripts/reset_test_data.py --yes` empties the tables (keeping one admin) after backing up.

---

## 6. Likely questions, with short answers

**"How is a user's first password created?"** The admin never types it. The server generates it from three random words and four digits using a cryptographic random generator, stores only its argon2id hash, shows it to the admin once, and forces the staff member to replace it at first sign-in.

**"Is that password stored?"** No. Only the one-way hash. It cannot be shown again; only reset.

**"JWT or session?"** A short-lived HS256 JWT in an httpOnly SameSite cookie. It holds only the user id; the role is read from the database on every request.

**"What if someone steals the cookie?"** It cannot be read by page scripts (httpOnly), expires after 15 minutes idle and 10 hours absolute, and is invalid the moment the admin deactivates the user.

**"What stops guessing passwords?"** Five wrong attempts lock the account for 15 minutes; wrong e-mail and wrong password give the same message and take the same time; every attempt is logged with the IP.

**"Can the receptionist see medical notes?"** No. Her routes only return registration data; the doctor routes check `role = doctor` and that the patient is on that doctor's list.

**"Can a doctor see another doctor's patient?"** Only if the patient was linked to them — by booking, by the admin, or by an approved referral (shared access: own visits plus the last two others'). Otherwise 403 `no_access`.

**"Can anyone record without consent?"** No. Check-in and starting a visit both check consent on the server; a blocked attempt is logged as `RECORDING_BLOCKED_NO_CONSENT`.

**"Can a signed note be changed?"** No. Every write returns 409. The signature stores a SHA-256 fingerprint of the note, comments, patient, doctor and time; the doctor's edits and the AI's original are both kept.

**"Is the AI's output trusted blindly?"** No. It is only a draft in `review`; the doctor edits and signs; every edit is logged with old and new text. (Detailed in document 04.)

**"What if two receptionists register at once?"** The MRN is unique in the database; a collision is detected and the next number is tried automatically.

**"What if the same patient is registered twice?"** The server warns on same name + date of birth; the admin can merge duplicates later without deleting history.

**"What if the cloud storage is down?"** The visit continues; a local copy is written; the status shows `local_only` and can be retried.

**"Who can see what happened?"** The administrator's Audit log, filterable and exportable, with views of transcripts, recordings and notes recorded too.

---

## 7. Where to look in the code (cheat sheet)

| You want to show… | Open |
|---|---|
| password hashing, JWT, rules | `backend/app/webapp/security.py` |
| login, guards, change password, first admin | `backend/app/webapp/auth.py` |
| temporary password generator, create/reset user | `backend/app/webapp/admin.py` |
| all tables and their statuses | `backend/app/webapp/models.py` |
| registration, consent, appointments, check-in rules | `backend/app/webapp/frontdesk.py` |
| walk-in, dashboard, doctor board | `backend/app/webapp/frontdesk_ops.py` |
| start visit, attach pipeline results, edit, sign | `backend/app/webapp/doctor.py` |
| referrals, tasks, analytics | `backend/app/webapp/doctor_extra.py` |
| merge, permissions, consent fixes, dashboard | `backend/app/webapp/admin_ops.py` |
| audit log, AI monitoring | `backend/app/webapp/admin_audit.py` |
| permission switches, staff codes | `backend/app/webapp/permissions.py` |
| patient storage folders | `backend/app/webapp/archive.py` |
| browser: session handling and role guard | `frontend/src/app/auth.tsx`, `frontend/src/app/api.ts` |

**Next document:** `03` — the recording pipeline step by step (microphone or upload → blob → speech-to-text → reconstruction → clinical summary → SOAP), including what the progress bar means and what each failure message means.
