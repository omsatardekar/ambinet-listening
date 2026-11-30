# 01. Project structure: every folder and file, and what it is for

This is the first document of the explanation folder. It answers one question: **"where is what?"**
Later documents (the order we will follow) explain *how* things work. This one is the map.

---

## 0. The whole project in one picture

```
 PATIENT visits the clinic
        │
        ▼
 ┌──────────────────────────────  WEB APP  (what you demo)  ──────────────────────────────┐
 │  Receptionist  →  registers, checks in, takes consent, books appointments              │
 │  Doctor        →  sees the queue, opens a visit, records or uploads the conversation   │
 │  Admin         →  users, permissions, patients, referrals, consents, audit, AI monitor │
 └───────────────────────────────────────┬──────────────────────────────────────────────────┘
                                         │ the doctor's visit page calls the PIPELINE
                                         ▼
   audio (WAV)
      │ 1. upload to Azure Blob                          backend/app/pipeline.py
      │ 2. speech to text (Azure Speech)                 scripts/transcribe_*.py
      │ 3. "who said what" (Foundry agent)               scripts/process_transcripts.py + prompts/
      │ 4. compact transcript for the small model        scripts/prepare_slm_input.py
      │ 5. CLINICAL SUMMARY (fine-tuned small model)     clinical_extraction/
      │ 6. SOAP NOTE (Foundry agent)                     soap_generation/
      ▼
   Doctor reviews, edits, signs  →  note is locked, saved in the patient's own folder in Azure
```

Three layers, always the same idea:

| Layer | Where | Technology |
|---|---|---|
| **Screen** (what people click) | `frontend/` | React + TypeScript + Tailwind, built by Vite |
| **Server** (rules, database, calls to AI) | `backend/`, `clinical_extraction/`, `soap_generation/`, `scripts/` | Python, FastAPI |
| **Storage** | Azure SQL (users, patients, visits) and Azure Blob (audio, transcripts, notes) | SQLite file as local fallback |

The **existing pipeline** (steps 1 to 6) was built first and is deliberately **not changed** by the web app. The web app wraps it: it adds sign-in, roles, patients, consent, visits and signing around it.

---

## 1. Top level of the repository

| Item | What it is |
|---|---|
| `README.md` | Install and run guide for the whole project. |
| `start_demo.ps1` | One command that starts the backend (port 8000) and the frontend (port 5173) and opens the browser. |
| `.env` | **Secrets and settings** (Azure keys, SQL login, admin account). Never in git. You copy it by hand. |
| `.env.example` | The same list of settings with the values empty. Shows which settings exist. |
| `.gitignore`, `.gitattributes` | What git must not upload (secrets, huge models, caches) and line-ending rules. |
| `requirements.txt`, `requirements-dev.txt` | Python packages (dev = extra ones for tests). |
| `pyrightconfig.json` | Settings for the Python type checker in the editor. Not used at run time. |
| `VOICE_CONTROL_NOTES.md` | Your private notes on how the "Hey Asha" voice control works. |
| `clinical_extraction_schema.json` | The exact JSON shape the clinical summary must have. |
| `backend/` | The FastAPI server (section 2). |
| `frontend/` | The screens (sections 3 to 7). |
| `clinical_extraction/` | Step 5, the clinical summary from the small model (section 9). |
| `soap_generation/` | Step 6, the SOAP note writer (section 10). |
| `scripts/` | The earlier pipeline steps, plus tools run from the command line (section 11). |
| `prompts/` | The instructions given to the AI agents (section 12). |
| `models/` | Small models that run **on this computer**: the voice-command recogniser (and an unused speaker model) (section 13). |
| `tests/` | Automatic tests (section 14). |
| `docs/` | Two short technical documents: `architecture.md`, `output_schema.md`. |
| `data/` | **Your test set**: doctors, patients, 20 scenarios and 20 recordings (section 15). |
| `scenarios/` | The earlier 20 scenarios (the first batch) used to build the first recordings. |
| `output/` | The earlier 20 generated recordings (folders `encounter_m3_01_...` to `_20`). |
| `finetune_slm/` | **All the model-training work**: experiments, datasets, evaluation, documents (section 16). |
| `PROJECT_DOCUMENTATION_AND_PRESENTATION/` | Written reports and speaking notes from the earlier phase. |
| `explanation/` | This folder. |

Folders that **appear on your computer but are not in git** (created while running):

| Folder | Why it exists |
|---|---|
| `local_data/` | The SQLite fallback database (`webapp.db`), local copies of every visit (`encounters/`), and backups from the reset script. |
| `offline_recordings/` | WAV files from the microphone ("Hey Asha, start recording"). |
| `extraction_data/`, `soap_data/` | One folder per clinical-summary job and per SOAP job (`job.json`, results). This is what the admin "AI monitoring" page reads. |
| `speaker_data/` | A saved voice print from the old voice-lock feature (not used by the current code). Personal, never committed. |
| `.tts_cache/` | Cache of speech Azure already generated, so the same line is not paid for twice. |
| `.venv/`, `frontend/node_modules/` | Installed Python and JavaScript packages. |

---

## 2. `backend/app/`: the server

Start the server with `python -m uvicorn backend.app.main:app`. Everything starts in **`main.py`**.

| File | What it does |
|---|---|
| `main.py` | Creates the FastAPI app. Registers every router (web app, extraction, SOAP). Defines the **pipeline** routes (`/api/pipeline/...`), the **voice** routes (`/api/wake/...`, including the WebSocket that carries microphone audio) and `/api/health`. At start-up it creates database tables and the admin account. |
| `pipeline.py` | **The recording-to-transcript pipeline** (about 900 lines). Uploads the audio to Azure Blob, calls Azure Speech, calls the Foundry agent for "who said what", saves the final transcript. Also contains the guard that refuses to re-run a recording that already failed (the error you saw). |
| `progress.py` | Keeps the live progress of each run (percent, stage, messages) in memory. The visit page polls this. |
| `wakeword.py` | **"Hey Asha"**. Receives microphone audio, runs the small offline speech recogniser (Vosk), detects the wake word, starts and stops recording, saves WAV files, handles follow-up questions (which specialty? routine or urgent?). |
| `voice_commands.py` | The **list of spoken commands** ("show appointments", "how many patients are left"), their alternative wordings, and the partial-matching logic added last. Plain text in, action out. |

### 2a. `backend/app/webapp/`: the web app's server code

| File | Role | URL prefix |
|---|---|---|
| `models.py` | **The database tables** (section 2c). | n/a |
| `db.py` | Connects to Azure SQL (or the SQLite fallback), creates tables, adds missing columns on start. | n/a |
| `security.py` | Password hashing (argon2) and the signed session cookie. | n/a |
| `auth.py` | Sign-in, sign-out, "who am I", change password, and the guards other routes use (`current_user`, `require_role`). Creates the admin from `.env` on first start. | `/api/auth` |
| `permissions.py` | The **role permissions** the admin can switch (view audio, export notes, ...) and the staff ID numbers (DOC-001, REC-001, ADM-001). | n/a |
| `admin.py` | Admin: list, create, disable users; issue one-time temporary passwords. | `/api/admin` |
| `admin_ops.py` | Admin workspace: dashboard numbers, permissions, patient list, duplicates and **merge**, deactivate, demographics fix, consent records, referral approve/reject/reassign. | `/api/admin` |
| `admin_audit.py` | Admin: **audit log** (who did what, when) with filters and CSV export, and **AI monitoring** (sessions, transcripts, summaries, SOAP notes, failures). | `/api/admin` |
| `frontdesk.py` | Receptionist: register a patient, search, insurance check, consent, appointments. | `/api` |
| `frontdesk_ops.py` | Receptionist workspace: dashboard with waiting room and doctor availability, **check-in / arrival** (including walk-ins), consent overview. | `/api/frontdesk` |
| `doctor.py` | Doctor core: today's patients, the chart, **visits (encounters)**, attaching the pipeline run, transcript, extraction, SOAP, **edit and sign** the note, cancel, export. | `/api/doctor` |
| `doctor_extra.py` | Doctor extras: dashboard and live queue, active visits, history, referrals, tasks, analytics. | `/api/doctor` |
| `suggest.py` | "Suggested corrections" for a SOAP draft (the model proposes exact replacement text, the server checks each suggestion). |
| `archive.py` | **Where a visit's files are saved**: one Azure container per patient (`patient-100001`), one folder per visit (`enc-20261129-e9695d08`), plus a local mirror in `local_data/`. |
| `consent_text.py` | The wording and **version** of the recording consent. Change the version here and everyone must sign again. |
| `gate.py` | Optional lock: makes recording and model routes available only to a signed-in doctor (`PIPELINE_REQUIRES_LOGIN=1`). |
| `runtime.py` | A small box of handles (the progress tracker, the voice recorder, the extraction and SOAP services) filled in by `main.py`. |
| `seed.py` | Optional demo data (11 fake patients). Not used for your clean test set. |

### 2b. How a request travels (so you can find the code for any button)

```
Button in a React page ──► frontend/src/app/api.ts ──► /api/<prefix>/... ──► route in a backend/app/webapp file
                                                                          ──► checks sign-in + role + permission (auth.py, permissions.py)
                                                                          ──► reads or writes tables (models.py) in Azure SQL
                                                                          ──► writes a line to the audit log
```

### 2c. The database tables (`models.py`)

| Table | Holds |
|---|---|
| `users` | Admins, receptionists, doctors: name, e-mail, role, specialty, staff code, password hash, "must change password". |
| `patients` | Registration data, MRN (`PAT-100001`), insurance, representative, active or merged. |
| `consents` | Recording consent: version, signed date, expiry, withdrawn, who collected it. |
| `appointments` | Booked and walk-in visits and their status (scheduled, checked in, in room, completed, cancelled, no show). |
| `patient_doctor_access` | Which doctors may open which patient (primary doctor, or shared after an approved referral). |
| `encounters` | One doctor visit: status, linked pipeline run, extraction and SOAP job ids, the note, edits, signature and fingerprint. |
| `referrals` | Doctor-to-doctor referrals and the admin's decision. |
| `doctor_tasks` | A doctor's to-do list. |
| `role_permissions` | The permission switches per role. |
| `activity_log` | **The audit trail.** Written by the server, never editable from the app. |

---

## 3. `frontend/`: the screens (overview)

| Item | What it is |
|---|---|
| `package.json` | JavaScript packages and the commands (`npm run dev`, `npm run build`). |
| `vite.config.ts` | Dev server settings: port 5173, forwards `/api` to the backend on port 8000, and the rule **`/` shows the sign-in page, `/previous` shows the earlier demo**. |
| `tailwind.config.js`, `postcss.config.js`, `tsconfig.json` | Styling and TypeScript settings. |
| `app.html` | **The page for the web app.** Loads `src/app/main.tsx`. Served at `/`. |
| `index.html` | The **earlier single-page demo**. Loads `src/main.tsx`. Served at `/previous`. |
| `mock.html` | A design preview (static mock screens, no real data). Loads `src/mock/`. |
| `public/favicon.svg` | The tab icon. |
| `src/` | All the code (sections 4 to 8). |

`src/` has four separate "programs" that share some pieces:

| Folder or file | Program | Used by |
|---|---|---|
| `src/app/` | **The web app** (login + three panels) | `/` |
| `src/App.tsx`, `src/main.tsx` | The **earlier demo** page | `/previous` |
| `src/mock/` | Design preview | `/mock.html` |
| `src/extraction/`, `src/soap/`, `ExtractionPanel.tsx`, `SoapPanel.tsx`, `VoiceAssistant.*` | **Shared pieces**: the clinical summary view, the SOAP note view, and the voice assistant. Both the earlier demo and the web app reuse them, so they were left untouched. | both |

---

## 4. `frontend/src/app/`: shared parts of the web app

| File | What it is |
|---|---|
| `main.tsx` | Starts React: wraps everything in the router and the sign-in provider. |
| `App.tsx` | **The route table.** `/login`, `/change-password`, `/doctor/*`, `/front-desk/*`, `/admin/*`. Sends each role to its own area. |
| `auth.tsx` | Who is signed in (`useAuth`), the home page per role, and `RequireRole` that blocks the wrong role. |
| `api.ts` | The one function every page uses to talk to the backend (adds cookies, turns errors into readable messages). |
| `components.tsx` | Shared building blocks: the **Modal** (pop-up), text and select fields, the "show once" secret box, spinner, error box, toast messages. |
| `lib.ts` | Date helpers (day ranges, time formatting). |
| `types.ts` | TypeScript shapes shared by panels (patient brief, consent, appointment). |
| `clinical-light.css` | The light clinical skin used inside visit pages. |
| `pages/LoginPage.tsx` | The sign-in screen. |
| `pages/ChangePasswordPage.tsx` | The forced new-password screen on first sign-in. |
| `pages/HomePlaceholder.tsx` | An old placeholder, kept for safety. Not used now. |

The **shell** (collapsible sidebar, top bar, ambient status) comes from `src/mock/ui.tsx` (`Shell`, `Card`, `Badge`, `Btn`, `Avatar`, `Waveform`). The design preview and the real app share one look.

---

## 5. The Admin panel: `frontend/src/app/admin/`

Sidebar items and the file that draws each one:

| Sidebar item | URL | File |
|---|---|---|
| Dashboard | `/admin` | `dashboard.tsx` (counts, today's activity, charts from `charts.tsx`) |
| User management | `/admin/users` | `users.tsx` (accounts, add doctor / receptionist / admin, role permissions) |
| Patient management | `/admin/patients` | `patients.tsx` (list, mapped doctors, deactivate, merge duplicates, correct demographics, consent) |
| Referral management | `/admin/referrals` | `referrals.tsx` (approve, reject, reassign) |
| Consent management | `/admin/consents` | `consents.tsx` (version, signed date, expiry, missing) |
| Audit logs | `/admin/audit` | `audit.tsx` (who / what / when, filters, export) |
| AI monitoring | `/admin/ai` | `ai.tsx` (sessions, transcripts, SOAP notes, failures) |

Helpers: `index.tsx` (the admin route list), `layout.tsx` (sidebar, attention badges, shared small components such as `ConsentBadge`, `StaffTag`), `parts.tsx` (confirm pop-up, edit form, doctor chips), `types.ts` (data shapes).
Their server side: `admin.py`, `admin_ops.py`, `admin_audit.py`.

---

## 6. The Front desk (receptionist) panel: `frontend/src/app/frontdesk/`

| Sidebar item | URL | File |
|---|---|---|
| Dashboard | `/front-desk` | `dashboard.tsx` (today's numbers, waiting queue, doctor busy / available) |
| Register patient | `/front-desk/register` | `register.tsx` (the registration form page and "Check in now" after saving) |
| Find patient | `/front-desk/patients` and `/patients/:id` | `patients.tsx` (search by ID or name, details, last visit, check-in buttons) |
| Check-in | `/front-desk/check-in` | `checkin.tsx` (arrival, assign doctor, walk-ins, consent gate) |
| Consent | `/front-desk/consents` | `consents.tsx` |
| Appointments | `/front-desk/appointments` | `board.tsx` (today, tomorrow, any date, status changes) |

Helpers: `forms.tsx` (the registration form itself and its checks), `shared.tsx` (badges, signature pad, doctor list), `actions.tsx` (appointment buttons), `schedule.tsx` (older schedule page, now redirected to Appointments), `layout.tsx`, `index.tsx` (routes).
Server side: `frontdesk.py`, `frontdesk_ops.py`.

---

## 7. The Doctor panel: `frontend/src/app/doctor/`

| Sidebar item | URL | File |
|---|---|---|
| Dashboard | `/doctor` | `dashboard.tsx` (live queue, tasks, numbers), also `today.tsx` (the day's list) |
| Patients | `/doctor/patients`, `/patients/:id` | `patients.tsx` (my patients, the chart) |
| **Active encounter** | `/doctor/active`, **`/doctor/visit/:id`** | `active.tsx` (open visits), **`visit.tsx`** (the main page: record or upload, progress, transcript, clinical summary, SOAP note, sign) |
| Notes to sign | `/doctor/notes` | `notes.tsx` |
| Encounter history | `/doctor/history` | `history.tsx` |
| Referrals | `/doctor/referrals` | `referrals.tsx` |
| Tasks | `/doctor/tasks` | `tasks.tsx` |
| Analytics | `/doctor/analytics` | `analytics.tsx` |
| Appointments | `/doctor/appointments` | `appointments.tsx` |

Helpers:
- `layout.tsx`: the doctor shell **and it mounts the voice assistant**; it turns spoken commands into page changes.
- `noteEdit.tsx`: the editor for correcting the SOAP note, with the model's suggested corrections.
- `shared.tsx`, `types.ts`, `index.tsx`.

`visit.tsx` is the page you spend the most time on in the demo. Inside it:
`RecordCard` (microphone clip, upload box, trash button), `ProcessingCard` (progress), `TranscriptCard`, `SignCard` (review and sign), and the clinical summary and SOAP panels it borrows from the shared folders below.
Server side: `doctor.py`, `doctor_extra.py`, `suggest.py`, `archive.py`.

---

## 8. The shared pieces and the earlier demo

| Path | What it is |
|---|---|
| `src/VoiceAssistant.tsx`, `.css` | **The "Hey Asha" component**: asks the browser for the microphone, sends audio to the backend over the WebSocket, shows status, plays spoken answers. |
| `src/ExtractionPanel.tsx` | Runs and shows the **clinical summary**. |
| `src/SoapPanel.tsx` | Runs and shows the **SOAP note** generation. |
| `src/extraction/` | The summary's building blocks: `sections.tsx` (vitals, symptoms, history, examination ...), `kit.tsx` (cards, badges, source links), `helpers.ts`, `types.ts`. |
| `src/soap/` | `NoteView.tsx` (the note drawn on screen), `types.ts`. |
| `src/App.tsx`, `src/main.tsx`, `src/index.css` | The **earlier single-page demo** (`/previous`). |
| `src/mock/` | The design preview (`MockApp`, `doctor.tsx`, `staff.tsx`, `ui.tsx` = shared look). |

---

## 9. `clinical_extraction/`: step 5, the clinical summary

Turns the compact transcript into a structured summary (symptoms, medicines, allergies, vitals ...), each fact with the sentence it came from.

| File | Role |
|---|---|
| `api.py` | Routes `/api/extraction/...` (start, status, events, result, evidence). |
| `service.py` | Runs jobs one at a time in the background. Uses the **Azure ML endpoint** if configured, otherwise the local model. |
| `remote_client.py` | Talks to the Azure ML endpoint (`EXTRACTION_ENDPOINT_URL/KEY`). The "endpoint could not be reached" error comes from here. |
| `h1_worker.py`, `inference_worker.py`, `setup_local_model.py` | The **local** model option (Qwen, run on this computer in a separate environment). |
| `postprocess.py` | Rule-based clean-up of mistakes the small model is known to make. |
| `evidence.py` | Matches each fact to the exact transcript segment it cites (`SEG0007`). |
| `safety_checks.py` | Warnings, e.g. an allergy the patient actually denied. |
| `compact.py`, `blob_source.py`, `blob_sink.py`, `job_store.py`, `config.py`, `cli.py` | Reading the input, saving the result, storing job folders, settings, command-line helper. |
| `tests/`, `README.md` | Tests and notes. |

## 10. `soap_generation/`: step 6, the SOAP note

| File | Role |
|---|---|
| `api.py` | Routes `/api/soap/...`. |
| `service.py` | The job: read summary, write note, check it, save it. |
| `prepare.py` | Builds the agent's input from the summary and flags known model mistakes. |
| `llm.py` | Calls the Foundry agent (or a deployed model) that writes the note. |
| `schema.py`, `guard.py`, `render.py` | Check the note's shape, check every number / medicine / allergy is traceable to the conversation, and produce the plain-text version. |
| `blob_io.py`, `config.py`, `tests/`, `README.md` | Storage, settings, tests, notes. |

---

## 11. `scripts/`: earlier pipeline steps and command-line tools

| File | Role |
|---|---|
| `upload_wav_to_blob.py` | Uploads WAV files to the audio container. |
| `transcribe_blob_recordings.py` | Speech to text, **standard** (Azure batch, slower). |
| `transcribe_foundry_fast.py` | Speech to text, **enhanced** (faster). |
| `process_transcripts.py`, `foundry_agent.py` | The "who said what" reconstruction with the Foundry agent. |
| `prepare_slm_input.py` | Builds the compact transcript for the small model. |
| `generate_soap.py`, `create_soap_agent.py` | Write one SOAP note from the command line; create the SOAP agent in Foundry. |
| `ambient_tts.py` | **Makes the practice recordings**: scenario text to a multi-speaker WAV with Azure voices. |
| `build_module3_scenarios.py` | Compiles hand-written scenario text into what `ambient_tts.py` reads. |
| `reset_test_data.py` | Empties the database except the admin (dry run unless `--yes`, makes a backup first). |
| `reset_password.py` | Gives a locked-out account a new temporary password. |

## 12. `prompts/`

| File | Role |
|---|---|
| `agent_instructions_v2.md` (and the older `agent_instructions.md`) | Instructions for the "who said what" agent. |
| `soap_agent_instructions_v1.md` | Instructions for the SOAP-writing agent. |

## 13. `models/` (these run on the computer, no internet)

| Folder | Role |
|---|---|
| `vosk-model-small-en-in-0.4` | The offline recogniser for "Hey Asha" and the voice commands (Indian-English). Chosen by `ASHA_VOICE_MODEL`. |
| `vosk-model-small-en-us-0.15` | An alternative US-English recogniser. |
| `spkrec-ecapa-voxceleb` | A speaker-recognition model left over from the **voice-lock** feature. The voice-lock code is no longer in this version of the project, so nothing uses these files now. |

The large fine-tuned clinical model is **not** here: it is hosted on Azure ML (see section 16).

## 14. `tests/`

Automatic checks (`python -m pytest tests -q`). Grouped by what they protect:
`test_webapp_*` (sign-in, admin, front desk, doctor), `test_voice_commands.py`, `test_wakeword.py` (voice), `test_backend_*` (pipeline, progress, upload), `test_foundry_*`, `test_prepare_slm_input.py`, `test_transcript_turn_boundaries.py`, `test_dialogue_parser.py`, `test_dataset_manifest.py`, `test_audio_validation.py` (recording tools).

## 15. `data/`: your test set for the demo

| Item | What it is |
|---|---|
| `01_staff_accounts.md` | The 7 doctors and 2 receptionists to create, with their specialties. |
| `02_patients.md` | The 12 patients (7 new, 5 existing) and the step-by-step order. |
| `03_scenarios.md` | Which recording belongs to which patient, and what to check in the note. |
| `scenarios_src/` | The 20 conversations as written text (editable). |
| `scenarios/` | The same, compiled for the voice generator. |
| `recordings/` | **The 20 WAV files** (`<scenario>/audio.wav`) you upload in the demo. |

## 16. `finetune_slm/`: the model-training work (about 50 GB locally)

This is the research side: how the small model was trained and chosen. The app does not need it to run.

| Folder | What it holds |
|---|---|
| `README.md`, `docs/` | **Start with `docs/00_INDEX.md`.** Numbered reports: project, datasets, models, training rounds 1 to 6, LLM-judge, live tests. |
| `data/` | Training data by round (`round1_synthetic` ... `round6_capped_counselling`) and evaluation inputs. |
| `experiments/` | The training runs: `qwen3_0.6b` (the deployed family) and `qwen3_1.7b_track`. |
| `deployment/` | Packaged models for Azure ML (`step400_round1` is the one deployed). |
| `evaluation/` | The judge-based comparison of models. |
| `runs/`, `direct_inference_baseline/`, `scripts/` | Logs, a baseline test and helper scripts. |
| `models/`, `archive/` | Large weights and old material (kept local, not in git). |

---

## 17. Finding the code behind anything you can click

1. **Know the screen?** Look in section 5, 6 or 7 for the page file.
2. **Find the call:** open that file and search for `api(` or `/api/`. It shows the URL.
3. **Find the server code:** the URL prefix tells you the file (`/api/admin` is `admin*.py`, `/api/frontdesk` is `frontdesk_ops.py`, `/api/doctor` is `doctor*.py`).
4. **Find the data:** the route reads or writes tables from `models.py`.
5. **Find who did what:** every important action writes a line to `activity_log` (visible in Admin, Audit logs).

## What comes next

Suggested order for the next documents (tell me if you want a different order):

1. `02` how a patient moves through the clinic (receptionist to doctor to admin) with the statuses
2. `03` the recording pipeline step by step (what happens after you click upload)
3. `04` the clinical summary and SOAP note, and why they can be trusted (evidence, guards, signing)
4. `05` security: sign-in, roles, permissions, consent, audit, per-patient storage
5. `06` the voice assistant "Hey Asha"
6. `07` the model: fine-tuning, deployment on Azure ML, results
7. `08` demo script and questions the authorities may ask
