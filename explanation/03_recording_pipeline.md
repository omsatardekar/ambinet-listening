# 03 — The recording pipeline, step by step (what happens after you click "Prepare the note")

Read `01` (file map) and `02` (patient flow, statuses, sign-in) first. This document follows **one recording** from the microphone to the *review-ready transcript*. The next document (`04`) covers what comes after that: the clinical summary and the SOAP note.

**Golden rule of this project:** this pipeline (`backend/app/pipeline.py`, `progress.py`, the `scripts/` it calls) is the **original, approved pipeline and was not changed** when the web app was built. The doctor module only *calls* it and *remembers* which run belongs to which visit.

---

## 0. The pipeline in one picture

```
  ① CAPTURE            ② UPLOAD TO PIPELINE         ③ PIPELINE (runs in the background on the server)                 ④ BACK TO THE VISIT
  ─────────            ────────────────────         ──────────────────────────────────────────────                 ───────────────────
  "Hey Asha, start     POST /api/pipeline/start     Stage 1  audio_upload          0 →  15 %   audio → Blob  (01audio.wav)
   recording"           (WAV file)                  Stage 2  speech_transcription 15 →  55 %   Azure Speech → who said what (01transcript.json)
  or upload a WAV      validate, hash, queue        Stage 3  llm_reconstruction   55 →  80 %   Foundry agent cleans the conversation
  → offline_recordings                              Stage 4  final_transcript     80 → 100 %   rules check + save final + SLM input
  /<session>.wav       returns run_id               → status "completed", result = final transcript                POST …/run, …/transcript-ready
```

Three Azure services are involved in this part: **Blob Storage** (files), **Azure Speech** (or Foundry Fast Transcription) for speech-to-text, and a **Foundry agent** (GPT model with our instructions) for cleaning up the conversation. The clinical model (SLM on Azure ML) is used **after** this, in document 04.

---

## 1. Capturing the audio (before the pipeline)

Two ways to get a WAV file into a visit:

### 1a. Ambient recording with "Hey Asha, start recording"

| Piece | What it does | File |
|---|---|---|
| Browser microphone | `getUserMedia` → AudioContext → converts to **16 kHz, mono, 16-bit** in frames of **512 samples (32 ms)** and sends each frame to the server over a **WebSocket** `/api/wake/ws` | `frontend/src/VoiceAssistant.tsx` |
| Voice service | Receives frames in `accept_audio`, keeps a ring of the last ~5 seconds, detects speech/silence, decodes phrases with **Vosk** (a small offline speech model, `models/vosk-model-small-en-in-0.4`) to listen for "Hey Asha", "start recording", "stop recording" | `backend/app/wakeword.py` |
| Start | "Hey Asha, start recording" → `start_recording("voice")` opens a WAV in `offline_recordings/<date>-<time>-<random>.wav`, **starting just after the word "recording"** (so the command is not in the audio). The buttons use `POST /api/wake/recording/start` / `/stop` | `wakeword.py::start_recording` |
| Stop | "Hey Asha, stop recording" → the file is **cut just before "hey"** (so the stop command is not in the audio) and closed | `wakeword.py::stop_recording` |
| The saved clip | Appears in the visit as a "recording saved" card with play and **trash** buttons (`DELETE /api/wake/recordings/{id}`; a recording that is still running cannot be deleted) | `visit.tsx::RecordCard` |

Facts you can quote:
- The speech model for the wake word runs **locally and offline**; no audio leaves the computer until you press the button to send it.
- The session id looks like `20261130-101500-a1b2c3`; the doctor module only accepts ids that match this pattern (`^\d{8}-\d{6}-[a-f0-9]{6}$`) — it prevents path tricks.
- The recording is a normal WAV (RIFF header), so nothing special is needed to open it.

### 1b. Upload a WAV
The "Upload" box on the visit page accepts `.wav` files (the 20 demo recordings in `data/recordings/`). The file is sent as-is.

### 1c. Choosing the transcription service
If both services are configured, the doctor sees a picker:

| Name in the UI | Internal key | What it is |
|---|---|---|
| **Enhanced transcription** (default when available) | `foundry_fast` | Foundry **Fast Transcription**: synchronous, quick; limit **< 250 MB** |
| **Standard transcription** | `azure_speech` | Azure Speech **batch** transcription: slower (it polls), limit **1 GB** |

The choice is remembered in the browser (`localStorage: speechProvider`). Names shown to the client are deliberately non-technical.

---

## 2. Clicking the button: `POST /api/pipeline/start`

Code: `backend/app/main.py::start_pipeline` (called from `visit.tsx::submit`).

The browser sends `multipart/form-data` with `file` and `speech_provider`. The server, in order:

1. **File name** is cleaned (`_safe_filename`). Extension must be `.wav` → else **415** "Only WAV recordings are supported."
2. Speech provider must be known → else **422**.
3. **Configuration check** (`health()`): are the Azure settings present? Not configured → **503** "Processing is temporarily unavailable. Please ask your administrator…". (Messages to the user never name keys or services.)
4. The upload is streamed to a temp file in `backend/uploads/` in 1 MB pieces by `_save_upload`, while it is read it:
   - counts bytes → over the limit → **413** (1 GB, or 250 MB for fast transcription);
   - computes a **SHA-256 fingerprint** of the whole file;
   - rejects an **empty** file (400) and a file whose first 12 bytes are not `RIFF…WAVE` / `RF64` / `BW64` (415) — a renamed `.mp3` is refused.
5. **Duplicate guard #1 (memory):** `run_fingerprint = sha256(provider + file fingerprint)`. `ProgressManager.create()` looks it up; if the same file with the same service already has a run *in this server session*, it returns that run with `duplicate: true` and deletes the new temp file. (Restarting the backend clears this memory.)
6. Otherwise a new **run** is created (`run_id` = random 32-hex) and the job is submitted to a **thread pool of 2 workers** (`pipeline_executor`). So at most **two recordings are processed at the same time**; others wait in the queue.
7. The call returns immediately with **HTTP 202 Accepted**: `run_id`, `status`, and three URLs (`events_url`, `status_url`, `result_url`). The long work continues in the background — the doctor can keep using the screen.

Right after that the browser calls `POST /api/doctor/encounters/{id}/run` (document 02, step 7) to **link the run to the visit** (visit → `processing`).

> If a run failed earlier for the same audio, see §6 "duplicate guard #2" — this is the message you saw: *"This recording already has a prior pipeline run without a final transcript… Automatic resubmission is disabled."*

---

## 3. The four stages inside `run_pipeline` (`backend/app/pipeline.py`)

The pipeline reports to `ProgressManager` with these four stages (`progress.py::PIPELINE_STAGES`). The labels on the screen are intentionally plain:

| # | Internal stage | Shown as | Percent range |
|---|---|---|---|
| 1 | `audio_upload` | Recording received | 0 – 15 |
| 2 | `speech_transcription` | Speech transcription | 15 – 55 |
| 3 | `llm_reconstruction` | Conversation structure | 55 – 80 |
| 4 | `final_transcript` | Review-ready draft | 80 – 100 |

### Stage 1 — `audio_upload` (0 → 15 %)

1. Reads the settings from `.env` and checks that **four different containers** are configured:
   | Purpose | `.env` name | Example file kept there |
   |---|---|---|
   | Audio | `AZURE_AUDIO_CONTAINER` | `07audio.wav` |
   | Speech transcript | `AZURE_TRANSCRIPT_CONTAINER` | `07transcript.json` |
   | Reconstruction + final | `AZURE_STORAGE_OUTPUT_CONTAINER` | `07reconstruction.json`, `07final_transcript.json` |
   | SLM input | `AZURE_STORAGE_SLM_CONTAINER` | `07slm_input.json` (+ manifest) |
   If two of them have the same name the run stops (they must be distinct).
2. Connects, and checks that each container exists.
3. **Duplicate guard #2 (storage):** `_find_matching_audio` scans the audio blobs' **metadata** for `source_sha256 == this file's hash` and the same provider. Three outcomes:
   - **Already completed before** (the final transcript exists): all four stages are marked complete instantly ("Existing completed output found… not re-submitted") and the stored result is returned. *You do not pay for / wait for processing the same audio twice.*
   - Older layout (final only in the SLM container): it is migrated and reused.
   - **A previous attempt failed or stopped half-way:** the run is **refused** with the "Automatic resubmission is disabled" message, to avoid unintended duplicate billing/processing. (An administrator clears this by editing that audio blob's metadata; this is what was done for the Raman test.)
4. **Numbering:** `_next_recording_number` finds the first number `NN` not used in any of the four containers, so every conversation gets one number that is shared by all its files: `NNaudio.wav`, `NNtranscript.json`, … This number is the visit's `recording_no`. A lock (`_blob_allocation_lock`) makes sure two simultaneous runs never take the same number.
5. Uploads the audio as `NNaudio.wav` with `overwrite=False` and **metadata**: `source_sha256`, `pipeline_run_id`, `pipeline_status = processing`, `speech_provider`. The upload reports bytes so the bar moves 6 → 15 %. Then the stage is marked **completed**.

### Stage 2 — `speech_transcription` (15 → 55 %)

If `NNtranscript.json` already exists it is reused; otherwise:

**Path A — `foundry_fast` (Enhanced):**
1. `fast_speech_pipeline.transcribe_file()` sends the file to the Foundry Fast Transcription API and waits for the answer.
2. `normalize_result()` turns the answer into our standard shape.
3. The bar is moved smoothly 20 → 40 % while waiting (see "estimated progress" below).

**Path B — `azure_speech` (Standard, batch):**
1. A **SAS link** (time-limited read-only URL, 24 h) to the audio blob is created (`create_input_sas`).
2. `submit_transcription` posts a job to Azure Speech (`/speechtotext/transcriptions:submit`) with:
   - `locale` = `en-IN` (`SPEECH_LOCALE`),
   - **diarization enabled**, `maxSpeakers` = 4 (`SPEECH_MAX_SPEAKERS`) — this is how "who spoke" is estimated,
   - `punctuationMode` = `DictatedAndAutomatic`, `profanityFilterMode` = `None`, no word-level timestamps, `timeToLiveHours` = 48.
3. `wait_for_job` polls every **10 seconds** until the job succeeds (timeout 360 min by default).
4. The result is downloaded and `normalize_result()` simplifies it.

**The normalised transcript** (both paths) is a small JSON: `schema_version`, `recording_id` (= NN), `source_blob`, `speech_job_id`, `duration_seconds`, the full `transcript` text and a list of `segments`, each `{speaker_id, start_seconds, duration_seconds, text}`. Empty phrases are dropped; confidence values and the raw Azure response are not kept.

Finally it is uploaded as `NNtranscript.json` (42 → 55 %), the audio blob's metadata becomes `speech_completed`, and the stage is `completed`.

> **Speaker ids at this point are only guesses** ("Guest-1", "Guest-2"). Azure may split one person into two ids or merge two people into one. Fixing that is the next stage's job.

### Stage 3 — `llm_reconstruction` (55 → 80 %) — "Conversation structure"

Goal: turn the raw, fragmented ASR into a clean, ordered conversation with **named roles** (doctor, patient, …), while never inventing content.

1. Reads `NNtranscript.json`. If `NNreconstruction.json` already exists, it is reused.
2. Creates the **Foundry agent** `clinical-conversation-reconstruction` (`FOUNDRY_AGENT_NAME`) with the instructions in `prompts/agent_instructions_v2.md` (`transcript_processing.FoundryAgent`, `ensure_agent`). The prompt tells the model it is *conservative*: do not trust speaker ids blindly, preserve segment order and boundaries, never merge different speakers' turns, mark uncertain people as `UNKNOWN` / `PROVISIONAL`, keep negations and uncertainty, keep traceability to every original segment.
3. `compact_encounter()` prepares the input: segments with index, speaker, time and text, plus a **notice about diarization** — for example "only 2 speaker ids were produced; do not assume more people exist" — and the instruction not to invent roles.
4. `agent.reconstruct(...)` calls the model (timeout `REQUEST_TIMEOUT_SECONDS`=300 s, up to `MAX_RETRIES`=4 with growing waits, `MAX_OUTPUT_TOKENS`=12 000). Output: `speaker_registry` (who is who, with evidence and confidence) and `utterances` (each pointing at the source segments it came from).
5. Saved as `NNreconstruction.json` (70 → 80 %), audio metadata becomes `reconstruction_completed`.

### Stage 4 — `final_transcript` (80 → 100 %) — "Review-ready draft"

This stage is **plain code, not AI**: it checks the model's work (`transcript_processing.validate_and_finalize`):

| Check | What it does |
|---|---|
| Roles valid | role must be one of `DOCTOR, PATIENT, NURSE, CAREGIVER, FAMILY_MEMBER, PHARMACIST, INTERPRETER, OTHER_CLINICAL_STAFF, ADMINISTRATIVE_STAFF, OTHER, UNKNOWN`; anything else → `UNKNOWN` + review flag |
| Confidence | clamped to 0–1; status must be `CONFIDENT`, `PROVISIONAL` or `NEEDS_REVIEW` |
| Traceability | every utterance must point to real source segments; wrong index / no source → flagged |
| **Coverage** | any source segment the model **left out is put back** as an `UNKNOWN` utterance marked `NEEDS_REVIEW` ("Preserved from raw ASR because the agent did not include this source segment"); segments used twice are flagged |
| Speakers | a speaker used but not in the registry gets a registry entry flagged for review; unused entries are removed |
| Clean-up | dictated words are normalised (e.g. "slash" between words), and consecutive turns of the **same** speaker may be merged; utterances are sorted by time and renumbered `U0001…` |
| Verdict | `processing_status` = `COMPLETE` or **`NEEDS_REVIEW`** if anything was flagged; includes a notice: *"LLM text/context reconstruction only; not acoustic speaker verification or clinician approval."* |

Then:
1. Uploaded as `NNfinal_transcript.json` (88 → ~95 %).
2. `_upload_slm_outputs`: a **compact** version for the clinical model is produced by `prepare_slm_input.prepare_compact_transcript` and stored as `NNslm_input.json` plus a manifest. The original utterance text and boundaries are preserved.
3. Stage `completed` (100 %), audio metadata → `complete`, `progress.complete(run_id, final_result)`: the final transcript is now available from `GET /api/pipeline/{run_id}/result`.

**Why this design is defensible:** the AI proposes, the code verifies. Nothing from the speech service or the model is accepted without a check, anything uncertain is *flagged rather than hidden*, and every utterance can be traced back to the original recording segment.

---

## 4. How the browser follows the progress

Three endpoints, all in `main.py`, all backed by `ProgressManager` (an in-memory store with a lock):

| Endpoint | Used for |
|---|---|
| `GET /api/pipeline/{run_id}/events` | **Server-Sent Events** (a one-way live stream): every update is an event with a sequence number; keep-alive comment every 10 s; the browser can resume with `Last-Event-ID`; the stream ends when the run is completed or failed |
| `GET /api/pipeline/{run_id}/status` | the current state (percent, stage, message, per-stage status) — the doctor visit **polls this through** `GET /api/doctor/encounters/{id}` every 2.5 s while `processing` |
| `GET /api/pipeline/{run_id}/result` | the final transcript once `completed` (409 with the reason if `failed`) |

**The bar never goes backwards** (`state["percent"] = max(old, new)`).

**The smooth movement while waiting** (`_EstimatedProgress`): Azure Speech and the model do not report a percentage. While waiting, a helper thread moves the bar along an easing curve `start + span × (1 − e^(−elapsed/expected))` and **never lets it reach the end** (`end − 1`). Real completion of the step moves it on. So the bar is honest: it cannot claim more than has happened. The expected time is sized from the audio length (and the number of segments for the model step), adjustable with `PROGRESS_*` settings.

---

## 5. Back in the visit after the transcript is ready

Code: `visit.tsx` + `doctor.py` (document 02).

1. The page polls the visit every 2.5 s. `GET /api/doctor/encounters/{id}` runs `_sync_run`: when the run is `completed` and the visit has no number yet, it stores `recording_no` (the pipeline's `NN`) and `duration_s` (end of the last spoken line).
2. As soon as `recording_no` exists the page calls `POST …/transcript-ready`. A **background task** copies `final_transcript.json` and the audio into the patient's own storage container (`patient-100248/enc-…/`), so the visit does not wait for the copy.
3. The page then loads the transcript with `GET …/transcript` (logged as `TRANSCRIPT_VIEWED`) and shows it in the **Transcript** tab.
4. The **clinical summary** starts automatically (document 04), then the **SOAP note**, then the visit becomes `review`.

**If the pipeline fails:** `_sync_run` sees status `failed`, puts the visit **back to `in_progress`**, clears the run, and writes `RECORDING_FAILED` in the audit log. The doctor can send the recording again (subject to the duplicate guard in §6).

### 5b. Opening a visit on a different computer (the office-laptop case)

Two laptops can share one database (Azure SQL) and one storage account, but **not** the files each computer keeps for itself. What lives where:

| Part of a visit | Where it is read from |
|---|---|
| Visit, status, **SOAP note** (the draft and the signed text), edits, signature | the **shared database** — the same on every laptop |
| **Transcript** | the processing run in memory (lost on restart) → this computer's `local_data/encounters/<visit>/` → **Azure Storage** (added) |
| **Clinical summary** | this computer's `extraction_data/jobs/<job>/` → rebuilt from **Azure Storage** (added) |
| **Recording** (audio) | this computer's copy → **Azure Storage** (added) |

**What went wrong:** a visit recorded and processed on the home laptop showed its SOAP note on the office laptop, but an empty transcript and summary and a "404 not found" in the terminal. The data *was* in the Azure containers — it was being written there, but the app only ever read the local files (`local_data/` and `extraction_data/` are git-ignored and never leave the laptop that made them).

**The fix** (read-only towards storage; the pipeline is untouched):
- **Transcript:** if there is no run in memory and no local file, read `final_transcript.json` from the patient's own folder (`patient-100001/enc-…/`), else from the pipeline's final-transcript container (`07final_transcript.json`); a copy is then kept locally.
- **Clinical summary:** when the visit page opens and this computer has no job for it, rebuild the job from `07extraction.json` in the extraction container (else `clinical_summary.json` from the patient's folder, which has no evidence links). The normal summary panel then works unchanged, because it only asks the local job store. Storage is asked at most once a minute per visit.
- **Recording:** downloaded once from `audio.wav` in the patient's folder (else the pipeline's audio container) when someone presses play; the play button appears when the cloud copy was recorded as successful.

If a file is genuinely **not in storage** (for example the cloud copy failed, status `local_only`), the page behaves as before: no transcript / summary until that visit is processed again on a computer that has it.

---

## 6. What can go wrong and what it means

The user always sees a **safe, plain message**; technical detail goes only to the server log (`_safe_exception_detail` removes keys, SAS signatures and URLs before logging).

| Where | What the user sees | Real cause / what to do |
|---|---|---|
| Start | "Only WAV recordings are supported." (415) | wrong file type |
| Start | "The selected file is not a valid WAV recording." (415) | header is not RIFF/WAVE |
| Start | "The selected recording is empty." (400) | 0-byte file |
| Start | "Processing is temporarily unavailable…" (503) | Azure settings missing in `.env` |
| Start | "… is not configured for this workspace." (503) | the chosen speech service has no endpoint/key |
| Start | 413 | file over the limit |
| Run | "**Recording received could not be completed. Check the service logs or contact your administrator.**" | failure at the upload stage: storage unreachable, wrong container name, **or the duplicate guard** (see below) |
| Run | "Speech transcription could not be completed…" | Azure Speech error, quota, key, or timeout |
| Run | "Conversation structure could not be completed…" | Foundry agent error/timeout/invalid JSON |
| Run | "Review-ready draft could not be completed…" | validation or storage error |
| Visit | "This visit already has a recording. Start a new visit…" (409) | one recording per visit |
| Visit | "That recording already belongs to another visit." (409) | `run_in_use` |

**Duplicate guard #2 in plain words:** every audio file gets a fingerprint. If the same audio was already sent *and finished*, the system **reuses** the earlier result (fast, free). If it was sent *and failed half-way*, the system **refuses** to send it again automatically, because blindly resending can double-charge and confuse the numbering. Someone must decide: clear the stale marker (what we did for Raman) or use a different recording. This is a safety feature, not a bug — but say so before they ask.

**Which stage failed?** The server log line says it: `Pipeline run <id> failed during <stage> (<ErrorType>): <detail>`.

---

## 7. Files that exist after one run (use for the "where is my data?" question)

For recording number `07` and patient `PAT-100248`:

| Place | File | Content |
|---|---|---|
| Blob: audio container | `07audio.wav` (+ metadata hash / status) | the recording |
| Blob: transcript container | `07transcript.json` | speech-to-text with guessed speakers |
| Blob: output container | `07reconstruction.json` | the Foundry agent's cleaned conversation |
| Blob: output container | `07final_transcript.json` | **validated, review-ready** transcript |
| Blob: SLM container | `07slm_input.json` + manifest | compact input for the clinical model |
| Blob: patient container `patient-100248` | `enc-<date>-<visit>/audio.wav`, `final_transcript.json`, `encounter.json`, later `clinical_summary.json`, `soap_note.json/.md`, `signed_record.json` | **the patient's own copy** (document 02 §archive) |
| This computer | `offline_recordings/<session>.wav` | the original microphone clip |
| This computer | `local_data/encounters/<visit>/…` | local mirror of the patient copy |
| Server memory | the run state and events | lost on backend restart (the files above are not) |

The pipeline's own four containers **keep working exactly as before**; the per-patient folder is an *additional* copy.

---

## 8. Settings that matter (all in `.env`, never committed)

| Setting | Meaning |
|---|---|
| `AZURE_STORAGE_ACCOUNT_NAME` / `…_KEY` | Blob storage account |
| `AZURE_AUDIO_CONTAINER`, `AZURE_TRANSCRIPT_CONTAINER`, `AZURE_STORAGE_OUTPUT_CONTAINER`, `AZURE_STORAGE_SLM_CONTAINER` | the four pipeline containers (must be different) |
| `AZURE_SPEECH_ENDPOINT` / `AZURE_SPEECH_KEY` | Standard (batch) transcription |
| `AZURE_FOUNDRY_SPEECH_ENDPOINT` / `…_KEY` | Enhanced (fast) transcription |
| `SPEECH_LOCALE` (default `en-IN`), `SPEECH_MAX_SPEAKERS` (default 4) | language and the speaker limit |
| `FOUNDRY_*` (endpoint, key, model deployment, agent name, API version) | the reconstruction agent |
| `AGENT_PROMPT_FILE` (default `agent_instructions_v2.md`) | which instructions the agent uses |
| `MAX_OUTPUT_TOKENS`, `REQUEST_TIMEOUT_SECONDS`, `MAX_RETRIES`, `RETRY_BASE_SECONDS` | model call limits |
| `POLL_INTERVAL_SECONDS`, `JOB_TIMEOUT_MINUTES` | batch-transcription polling (the web app polls every 10 s) |
| `PROGRESS_*` | how fast the estimated progress bar moves |

---

## 9. Likely questions, with short answers

**"What exactly happens when I press the button?"** The WAV goes to the server, which checks and fingerprints it and answers at once with a run number; a background worker then uploads it to secure storage, transcribes it with Azure speech services, has an AI agent tidy the conversation, and a code check validates the result. The screen shows a live progress bar throughout.

**"How long does it take?"** Mostly waiting for Azure: the speech step scales with the recording length (the Enhanced service is much quicker), the model step is about 30 s plus about 1 s per segment as a rough guide. A 5–7 minute demo conversation takes a few minutes in total.

**"Is the patient's audio stored in the cloud?"** Yes, in Azure Blob Storage in our own storage account, plus a separate per-patient container; access is by account key held only on the server. The browser never talks to storage directly.

**"Who said what — how do you know?"** Azure's diarization gives a first guess. The AI agent then uses the conversation's context (greetings, questions, who is described) to assign roles with an evidence list. Uncertain people stay `UNKNOWN` / `NEEDS_REVIEW`. The notice in the output states it is *not* acoustic speaker verification.

**"What if the AI invents or drops something?"** The validation step re-inserts any dropped source segment and flags duplicates, wrong references and unregistered speakers. The doctor reviews the transcript and signs the final note.

**"What if two doctors upload at the same time?"** Up to two recordings are processed at once, the rest queue; recording numbers are allocated under a lock so they never collide.

**"What if the same file is uploaded twice?"** Finished earlier → reused instantly. Failed earlier → deliberately refused until someone clears the marker.

**"What if the internet drops mid-way?"** The run fails safely, the visit returns to "in progress" and the recording is still on the computer (`offline_recordings/`) and can be sent again.

**"Can the model see patient names?"** The transcript text is what was spoken, so names said aloud appear in it; the registration data (date of birth, phone, insurance) is **never** sent to the pipeline.

**"Is it real time?"** No. It is post-visit processing: record → process → review. (Live note-taking is a possible next step.)

---

## 10. Where to look in the code

| You want to show | Open |
|---|---|
| the upload endpoint, limits, WAV check, thread pool | `backend/app/main.py` (`start_pipeline`, `_save_upload`, `pipeline_executor`) |
| the four stages | `backend/app/pipeline.py` (`run_pipeline`) |
| progress, percent, events | `backend/app/progress.py` |
| Azure Speech (batch) | `scripts/transcribe_blob_recordings.py` |
| Foundry Fast Transcription | `scripts/transcribe_foundry_fast.py` |
| the agent, validation, merging, flags | `scripts/process_transcripts.py` |
| the agent's instructions | `prompts/agent_instructions_v2.md` |
| the compact input for the clinical model | `scripts/prepare_slm_input.py` |
| the microphone side | `frontend/src/VoiceAssistant.tsx`, `backend/app/wakeword.py` |
| the visit page that submits and follows | `frontend/src/app/doctor/visit.tsx` |

**Next document:** `04` — the clinical summary (the fine-tuned model on Azure ML) and the SOAP note, and why the output can be trusted: the checks, the flags, the suggested corrections, and the signature.
