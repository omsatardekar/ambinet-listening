# 04 — The clinical summary and the SOAP note, and why they can be trusted

Read `03` first (it ends with the *review-ready transcript*). This document starts there:

```
final transcript ─▶ [A] compact transcript ─▶ [B] clinical summary (fine-tuned small model, Azure ML)
                                              ─▶ [C] backend clean-up, evidence links, safety checks
                                              ─▶ [D] SOAP input  ─▶ [E] SOAP agent (Foundry, GPT) ─▶ [F] format + traceability guard
                                              ─▶ [G] doctor reviews, edits, signs  ─▶ locked, fingerprinted
```

There are **two different AI models** with two different jobs. Keep them apart in your head:

| | Clinical summary ("extraction") | SOAP note |
|---|---|---|
| Job | read the conversation and list **facts**: symptoms, medicines, allergies, vitals, history, plan… | turn those facts into a **readable note** in standard US SOAP format |
| Model | **our fine-tuned small model** (Qwen3-0.6B + LoRA, "step 400") hosted on **Azure ML** | a **Foundry prompt agent** (a general GPT model with our written instructions) |
| Input | the compact conversation (`NNslm_input.json`) | the clinical summary + the exact conversation passages behind each fact + quality flags |
| Code | `clinical_extraction/` | `soap_generation/` |
| Can it invent? | it can make mistakes (it is small) → we check it with code | it is told never to add anything → we check it with code |

> One sentence to remember: **the small model reads the conversation, the big model writes the note, and plain code checks both.**

---

## A. What goes into the small model: the compact transcript

The pipeline (document 03, stage 4) produced `NNslm_input.json` with `scripts/prepare_slm_input.py`. This is what the model gets — one JSON object, **no patient name, no date of birth, no registration data**:

```json
{
  "schema_version": "1.0",
  "encounter_id": "52",
  "segments": [
    {"segment_id": "SEG0001", "speaker_id": "person_1", "role": "CAREGIVER",
     "start_seconds": 0.64, "end_seconds": 8.96, "duration_seconds": 8.32,
     "text": "Mind the step, Edie, there's a little lip there. …"},
    {"segment_id": "SEG0002", "speaker_id": "person_2", "role": "PATIENT",
     "start_seconds": 9.92, "end_seconds": 12.88, "duration_seconds": 2.96,
     "text": "I'm not letting go. I'll fall."}
  ]
}
```

Facts about it:
- Each line of the conversation has a **stable id** `SEG0001`, `SEG0002`… (exactly `SEG` + 4 digits). Everything the model later claims can point to these ids.
- `role` comes from stage 3 of the pipeline (DOCTOR / PATIENT / CAREGIVER…).
- Before use, `clinical_extraction/compact.py::validate_compact` checks it **read-only**: it must be an object with `schema_version`, `encounter_id`, a non-empty list of segments, every segment has all 7 keys, ids look like `SEGnnnn`, no duplicates, no empty text. Broken structure → the job fails with a clear reason; a merely non-sequential id only adds a warning. It never changes ids, order or text.
- The saved file also has a **manifest**; if it says `slm_eligible: false` (the transcript had review flags) a warning is added but the extraction **still runs** — the doctor will see the warning.

---

## B. The clinical summary (extraction)

### B1. How the job runs (`clinical_extraction/service.py`)

1. The visit page starts it automatically: `POST /api/extraction/start` with `{run_id}` (or `{encounter_id}`).
   - The service finds the encounter number from the run, creates a **job** (stored in `extraction_data/jobs/<job_id>/job.json`) and puts it on a **queue**. **One worker thread** processes jobs one at a time.
2. States shown to the user: `queued → preparing_transcript → extracting → validating_output → resolving_evidence → completed` (or `completed_with_warnings`, or `failed`). There is **no fake percentage** during generation — it shows honest stage names.
3. The progress is streamed from `GET /api/extraction/{job_id}/events` (same live-stream method as the pipeline); the page also reads `…/status`, `…/result`, and `…/evidence`.
4. Which model runs is decided by `config.backend()`:
   - **`azure`** (default when `EXTRACTION_ENDPOINT_URL` and `EXTRACTION_ENDPOINT_KEY` are in `.env`) → the fine-tuned model on Azure ML. *This is what the demo uses.*
   - **`local`** → the same family of model on this computer through OpenVINO (a fallback; needs the local weights).

### B2. The exact request that goes to the model (Azure ML endpoint)

Code: `clinical_extraction/remote_client.py`. It is a small, stable **contract**. Every HTTP call is `POST <EXTRACTION_ENDPOINT_URL>` with header `Authorization: Bearer <EXTRACTION_ENDPOINT_KEY>` and a JSON body. Three actions:

```
1) {"action": "submit", "compact_transcript": { …the JSON from section A… }}
      → {"job_id": "…", "state": "queued"}            or {"error": "busy" | "model_not_ready"}
2) {"action": "status", "job_id": "…"}
      → {"state": "queued|running|completed|failed"}   or {"error": "unknown_job"}
3) {"action": "result", "job_id": "…"}
      → {"ok": true, "extraction": {…}, "metadata": {…}, "evidence": {…}}   or {"ok": false, "metadata": {…}}
```

There is a sample of the exact request in `finetune_slm/deployment/source/sample_request.json`.

How the client behaves (this is why a hiccup does not lose your work):
- **Submit**, then **poll every 10 s** (`EXTRACTION_ENDPOINT_POLL_SECONDS`). Each HTTP call has a 120 s timeout (Azure ML cuts at 180 s). The whole job may take up to **60 minutes** (`…_JOB_TIMEOUT_MINUTES`).
- Endpoint answers **busy** (it handles one extraction at a time) → waits 15 s and tries again, telling the user "The Azure-hosted model is busy… waiting".
- Endpoint answers **model_not_ready** (it is still loading weights after a restart) → waits and retries.
- Up to **6 consecutive network/5xx errors** are tolerated while polling; a **401/403** fails at once.
- If the endpoint **restarted and lost the job** (`unknown_job`) it resubmits **once**; a second loss → `remote_job_lost`.
- The key is read from the environment, **never logged**, and error messages never contain the response body (it could echo patient text).
- Azure ML double-encodes the answer as a JSON string; the client decodes both layers.

**Failure codes you may see** (stored in the job and shown in plain words): `endpoint_unreachable` (network, wrong URL, firewall, endpoint down — this is what happened when the "clinical summary failed"), `endpoint_auth_failed` (wrong key), `endpoint_http_error`, `endpoint_bad_response`, `endpoint_timeout`, `endpoint_rejected`, `remote_job_lost`, `truncated` (model ran out of tokens), `invalid JSON`.

### B3. What happens inside the endpoint (the scoring file)

File: `finetune_slm/deployment/source/score.py` (and the single-file deployment bundle for step 400). It wraps the model and adds its own protection:

| Step | What it does |
|---|---|
| Hash check | before serving, verifies the **SHA-256 of the prompt and of the weights** against `pinned_hashes.json` — so you can prove exactly which model and prompt produced an answer |
| Windows | a long conversation is cut into **windows of 14 000 characters** with **10 segments of overlap** (`chunking.py`), each window is processed separately, then merged |
| Prompt | a **short, fixed prompt** in the format the model was trained on (no timestamps) |
| Generation | max **4 096** new tokens, greedy (deterministic) |
| Guard | `json_guard.py`: parse → **deterministic repair of known malformed patterns** (every repair listed in the metadata and sets `needs_review`) → if still invalid, **one regeneration with light sampling** (temperature 0.3, top-p 0.9) → else the window is marked failed. A **valid output is never altered**. Output that hit the token limit is **never repaired**, only flagged. |
| Schema | validates against `clinical_extraction_schema.json` and reports `schema_validation.compliant` and violation counts |
| Status | `extraction_status` = **`ok`**, **`repaired`**, or **`partial`** (some windows failed); `needs_review` is set when anything was repaired or non-compliant |

The result's `metadata` records: model id, prompt hash, weights hash, device, window count, failed windows, input/output tokens, finish reason, attempts, guard notes, generation seconds. **Every answer carries its own audit trail.**

### B4. What the model returns

One JSON "extraction" with these sections (see `clinical_extraction_schema.json`): `chief_complaint`, `symptoms`, `negative_findings`, `medical_history`, `medications`, `allergies`, `vital_signs`, `physical_examination`, `review_of_systems`, `clinical_conditions`, `clinical_assessment`, `procedures_and_investigations`, `clinical_actions`, `follow_up`, `clinical_uncertainties`…

**Every fact carries `evidence_ids`** — the ids of the conversation lines it came from. Real example from a test run:

```json
"vital_signs": [{"name": "Blood pressure", "value": "128/73", "unit": "mmHg",
                 "reported_by": "doctor", "evidence_ids": ["SEG0057"]}]
"chief_complaint": {"value": "my periods have gone all over the place",
                    "normalized_value": "Irregular periods",
                    "reported_by": "patient", "evidence_ids": ["SEG0008"]}
```

That `evidence_ids` list is the key to trust: **every claim can be traced back to a line of the recording.**

---

## C. The backend's own checks on the model's answer (no AI involved)

After the model answers, the backend runs three code layers. They are deliberately **plain, readable rules**, each written against a mistake that was really observed in test runs (documented in `finetune_slm/docs/07` and `11`).

### C1. Text repair and clean-up (`service.py`, `postprocess.py`)

1. **Encoding repair:** the model learned `Â°C` from ~5 % of its training labels; the backend turns `Â°` back into `°`. Counted in the metadata.
2. The model's **original output is saved untouched** (`extraction_model_output.json`). Clean-up works on a *copy*.
3. **`postprocess.clean`** — only these patterns are touched, every change is listed in `metadata.postprocess`:

| Rule | What it does | Changes data? |
|---|---|---|
| `contradicted_negative` | removes "No asthma" when asthma is also recorded in the patient's history | yes — **and shows a warning** |
| `merged_duplicate_test` | merges a test written twice (as an investigation and as an action) | yes — recorded in metadata |
| `repeated_symptom` | merges "flushes" / "the flushes"; strips a leading "the/my/a"; if the copies disagree, **keeps the first and warns** | yes |
| `speech_wording` | **flags** a symptom that is a copied sentence ("I'm not a snappy person") | **no — warning only** |
| `chief_complaint_wording` | **flags** a reason for visit that is a remark, not a complaint | **no — warning only** |
| `medication_spelling` | **flags** a medicine name close to but not equal to a known drug ("Omprazole" → omeprazole) | **no — warning only** |

### C2. Evidence resolution (`evidence.py`) — "show me where it said that"

For **every fact**, the backend looks up each cited id in the transcript the model was given and builds a separate `evidence.json`:
- Only ids of the exact form `SEG0000` are accepted — **`SEG007` is not auto-corrected**. Invalid, missing, duplicate, empty or unusually large (> 6) lists are **flagged and kept visible, never dropped**.
- If the model cited nothing for a fact, the backend **matches the fact's words to the transcript** (text similarity; at least half of the fact's content words must occur; at most 3 segments) and labels the result clearly as *"Transcript segments matched by the backend (not cited by the model)"*.
- **Spoken numbers are understood:** "one twenty-four over seventy-nine" ↔ 124/79, "thirty-eight point three" ↔ 38.3.
- The label is honest by design: *"Model-cited transcript segments… An existing segment id does not mean the segment supports the fact; clinician review is required."* The system never calls it "proof".

The doctor can open the evidence of any fact: `GET /api/extraction/{job}/evidence?path=symptoms[0]`.

### C3. Safety checks (`safety_checks.py`) — three rules, warnings only

| Rule | Example it catches |
|---|---|
| `allergy_denied_in_source` | an allergy was recorded, but the cited line says *"No. Never. I have taken penicillin and everything."* (a line that also names a rash, hives, swelling is not flagged) |
| `allergy_vs_medicine` | a recorded penicillin allergy next to a planned **amoxicillin** (same drug family; list covers penicillin, cephalosporin, sulfonamide, NSAID, macrolide, fluoroquinolone, tetracycline, opioid) |
| `vital_not_in_source` | a vital sign whose number does **not appear** in the lines cited for it |

They **change nothing**; they write a ready-to-show warning ("…confirm the allergy history before prescribing; clinician review required"). They can raise a false alarm — that is the right direction for a safety check. The family list is short and hand-made (say so if asked).

### C4. The final status

After these steps the job ends as **`completed`** (no warnings) or **`completed_with_warnings`** — the warnings list collects: manifest said "needs review", schema violations, `partial` (some parts of the conversation could not be read), `repaired`, `needs_review`, token-limit stop, evidence problems, the safety findings, clean-up warnings.

Every warning ends with **"clinician review required"**. The result also carries a permanent notice (`DRAFT_NOTICE`): *"Unvalidated clinical draft produced by a small language model. It can miss or misstate facts and requires clinician review."*

The finished document (`NNextraction.json`, with the extraction, the metadata, the evidence and the notice) is saved in the **extraction container** in Blob Storage, and the job files stay in `extraction_data/` on this computer.

---

## D. Preparing the SOAP input (`soap_generation/prepare.py`)

The SOAP writer does **not** receive the whole conversation by default (`SOAP_INCLUDE_TRANSCRIPT=0`). It receives a **prepared package** built from the clinical summary. This is deliberate: *the quality of the note is decided by the quality of the verified facts*, and the writer cannot wander off into the raw text.

`build_input()` produces exactly this object (a real one is saved in `soap_data/jobs/<job>/input_payload.json`):

```json
{
  "encounter": {"encounter_id": "52", "date_of_service": null, "patient_age_sex": null,
                "note": "Date of service, age and sex are not provided."},
  "extraction": {
     "chief_complaint": [{"ref": "chief_complaint", "value": "…", "reported_by": "PATIENT"}],
     "symptoms":        [{"ref": "symptoms[0]", "name": "bruises", "status": "present", "body_site": "forearms", …}],
     "medications":     [{"ref": "medications[0]", "name": "…", "dose": "…", …}],
     "…": "every section; items get a `ref` address; helper fields are hidden"
  },
  "source_passages": {
     "symptoms[0]": [{"speaker": "Physician", "time": "9:25", "text": "…the exact sentences that mention it…"}]
  },
  "data_quality_flags": [
     {"ref": "allergies[0]", "issue": "the allergy has the same name as a listed medicine: possibly a medicine the patient takes, not an allergy"},
     {"ref": "medications[0]", "issue": "no supporting passage was found in the conversation"}
  ]
}
```

What each part is:
- **`extraction`** — the facts, each with a `ref` address like `symptoms[0]`. Internal fields (`evidence_ids`, confidence, normalised names) are hidden so the writer sees clean, flat facts. Date of service, age and sex are **deliberately null** — never invented.
- **`source_passages`** — for each fact, up to **3** resolved conversation lines (speaker role, time `m:ss`, text). A long line is shortened to **the sentences that mention the fact** (limit 650 characters, "[...]" marks cuts), keeping a preceding question with its answer — never just "the first N characters".
- **`data_quality_flags`** — plain-code detectors for the upstream model's known mistakes. Examples:
  - a "negative finding" that is also listed as a symptom;
  - the same phrase in 3+ different sections;
  - an **allergy with the same name as a medicine** (probably not an allergy);
  - an allergy with no stated reaction;
  - a fact with **no supporting passage**;
  - oxygen saturation with a wrong unit (e.g. mmHg), a "vital sign" that is really a price or a count of days;
  - the same dose and frequency copied across 3+ medicines;
  - a follow-up time that looks like a recording timestamp ("45 s");
  - a chief complaint that matches no symptom (probably a remark);
  - an assessment attributed to the *patient*, or an examination finding attributed to the patient;
  - a generic "date of consultation is uncertain" entry.

---

## E. The SOAP writer: what exactly is sent to the agent

Code: `soap_generation/llm.py`. There are two ways to call the writer; **agent mode is the default** and is "the same agent mechanism" as the pipeline's reconstruction step (Foundry `FoundryAgent`, signed in with the Azure CLI).

### E1. The agent

- A **Foundry prompt agent** named `clinical-soap-note` (`SOAP_AGENT_NAME`). It is created **once** with `scripts/create_soap_agent.py`, which uploads the instructions file `prompts/soap_agent_instructions_v1.md` and prints a **version number** (`SOAP_AGENT_VERSION` in `.env`). A Foundry prompt agent is addressed by **name + version**.
- **The agent holds the instructions** (the "system prompt"). So each request stays short and contains only the facts. (`SOAP_SEND_INSTRUCTIONS=1` would also send the instructions with every request; off by default.)
- To change the writing rules: edit the `.md` file → re-run `create_soap_agent.py` → restart the backend.
- Alternative mode `SOAP_BACKEND=model`: a direct call to a deployed model (Responses or Chat-Completions style, key in an `api-key` header) with the instructions as the system message.

### E2. The request (`build_request`)

The text sent to the agent is **one compact JSON string**:

```json
{
  "task": "Write the SOAP progress note for this encounter. Return only the JSON object described in the instructions.",
  "input": { …the object from section D: encounter, extraction, source_passages, data_quality_flags… }
}
```

- If the first answer cannot be used, the **second attempt** adds a field: `"correction": "Your previous answer could not be used: <exact reason>. Answer again with ONE valid JSON object that follows the output format exactly, and nothing else."` — at most **2 attempts**.
- `SOAP_INCLUDE_TRANSCRIPT=1` (experiments only) would also add `"conversation": [{speaker, time, text}…]`.
- Limits: `SOAP_MAX_OUTPUT_TOKENS` 16 000 (a reasoning model spends part on thinking), timeout 300 s.
- Patient text is **never written to logs or error messages** in this module — only the exception type.

### E3. The rules the agent is given (`prompts/soap_agent_instructions_v1.md`, version "soap-1")

The instructions say, in short — **read these before the demo; they are your answer to "can the AI make things up?"**:

1. **Source only.** Never add or complete age, sex, date, vitals, exam findings, results, doses, diagnoses, orders, referrals or follow-up. Unknown → empty (the application prints "Not documented").
2. **Verify before you write.** Check every item against its passages. If an item has no passage, contradicts it, is flagged, or looks like a known error → **leave it out of the body** and list it in `clinician_review.items_to_verify` with a reason. *(Narrow exception: a vital sign, planned test or follow-up interval whose only problem is "no supporting passage" is kept but visibly marked "Unverified".)* Allergies, diagnoses, history and negatives without support are **never** included.
3. **Allergies:** only what the conversation presents as an allergy; never turn a symptom, everyday medicine or supplement into one; status is `reported`, `none_reported` (only if someone said so) or `not_documented`.
4. **Medications:** only named ones; dose/route/frequency only if stated *for that medicine*, never copied; a medicine the clinician advised against is not "taking".
5. **Assessment:** only the impression the clinician **actually expressed**, with their level of certainty. No diagnosis stated → write exactly *"No diagnosis stated by the clinician."* and name the problem by its complaint. Never upgrade a symptom to a diagnosis, never invent a differential.
6. **Plan:** only what was said or agreed; no standard-of-care additions; a "takes two weeks to work" remark is not a follow-up visit.
7. **Objective = observed or measured**; patient-reported home readings stay in Subjective ("per patient").
8. **Attribution:** "per spouse", "per caregiver".
9. **Negatives** only if someone asked and the answer was no — **never from silence**.
10. **Safety statements always carried:** self-harm denial/concern, red flags, return precautions.
11. **No identifiers** invented. 12. Write as a clinician: **never mention** "extraction", "passage", "flag", "input", "upstream" — the note speaks of "the clinical summary" and "the conversation".
13. HPI elements (onset, character…) only from what the patient/informant said; the clinician's suspicions go to the Assessment. 14. Chief complaint = the reason the patient came, in their words.

Style: US documentation conventions (CC, HPI, ROS, PMH, BP, HR, SpO2, BID, PRN…), an HPI paragraph covering the OLDCARTS elements *as far as stated*, a numbered problem list with status/impression/reasoning, an optional **ICD-10 suggestion** (never final; `null` when unsure; R-codes when no diagnosis was stated), a plan organised **by problem number**, return precautions, care coordination, and a fixed **attestation**: *"Draft prepared from an ambient recording of the encounter. Requires review, editing and signature by the treating clinician before it becomes part of the medical record."*

### E4. The required answer shape

The agent must return **one JSON object and nothing else**, with exactly these top-level parts: `note_type`, `encounter`, `subjective` (chief complaint, HPI, HPI elements, review of systems positive/negative/not reviewed, PMH/PSH/FH/SH, medications, allergies), `objective` (vital signs, physical exam, diagnostics, comment), `assessment` (summary, numbered problems, differential), `plan` (by problem, return precautions, follow-up, care coordination), and `clinician_review` (items to verify, documentation gaps, attestation).

---

## F. After the agent answers: format guard and traceability guard

Code: `soap_generation/service.py::make_note`, `schema.py`, `guard.py`, `render.py`.

### F1. Format guard (`schema.py`)
1. `parse_json`: removes a code fence if present, finds the JSON object; not JSON / not an object → `NoteFormatError`.
2. `normalise`: **forces the exact template** — missing keys become empty values, wrong types are converted, **nothing is invented**; an answer missing three of the four SOAP sections is rejected (so the system asks once more with the `correction` text).
3. Consistency rules applied in code: allergy status must be one of three values; "reported" **with no allergy item** is reset to `not_documented` (and noted); problems are renumbered 1..n; plan items pointing at a non-existent problem number are re-pointed; the attestation is **always present**.
4. After two unusable answers the job fails with *"The note could not be put into the expected format. Please try again."*

### F2. Traceability guard (`guard.py`) — the key "can we trust it?" check
After the note exists, code builds a **haystack** = the clinical summary + all the conversation passages (spoken numbers converted to digits), and checks the *finished note*:
- **Every number** in Subjective / Objective / Assessment / Plan must occur in the haystack (a bare list number 1–5 in the plan is exempt). A number that cannot be found → *"Value '38'… could not be found in the conversation or the extracted findings. Please verify it."*
- **Every medicine** and **every allergy** named in the note must occur in the haystack (a close spelling is accepted because speech-to-text often misspells drug names).
- Anything not found is listed in `review.system_checks`. **The note is not changed** — it is *flagged*, so the doctor decides.

### F3. Output
The job writes `note.json`, `review.json` (`data_quality_flags` + `system_checks`), `note.md` (a Markdown rendering that prints "Not documented" for empty fields; header "SOAP NOTE (DRAFT FOR CLINICIAN REVIEW)") and the exact `input_payload.json` that was sent, into `soap_data/jobs/<job>/`, and saves the document to the **SOAP container** (`soap-output`, `NNsoap.json` + `NNsoap.md`). States: `queued → reading_summary → drafting_note → checking_note → saving → completed / completed_with_warnings / failed`.

Error codes: `agent_not_configured`, `agent_version_missing`, `agent_sdk_missing`, `agent_call_failed` (not signed in to Azure / wrong agent name), `empty_answer`, `note_format`, `no_findings` (the clinical summary has nothing to write from), `instructions_missing`.

> Exactly the same flow, using the visit's own `POST /api/soap/start`, `GET /api/soap/{job}/status|events|result`.

---

## G. The doctor's side: review, correct, sign

(Routes in document 02, step 8; here is **why each piece protects the patient**.)

1. **Three tabs**, in this order of the story: *Transcript* (what was said), *Clinical summary* (the facts, each with its evidence), *SOAP note* (the draft). The doctor can open the **evidence of any fact**.
2. **"Before you sign" panel** (`frontend/src/soap/NoteView.tsx`): lists everything the system could not stand behind — the agent's `items_to_verify` **plus** the guard's `system_checks` — before the Sign button. The note body already left those items out, so the doctor sees *what was withheld and why*.
3. **Suggested corrections:** while the doctor reads, `doctor.py::_background_suggest` asks the note-writing model (the SOAP model settings, or the workspace Foundry deployment, or the SOAP agent — first one available) for **exact word-level corrections** to the flagged points. They are *suggestions*: the doctor applies or skips each one. Voice: "open suggested corrections".
4. **Edits are logged:** each change is `{time, who, path, old text, new text}`; only text fields can be edited; the `encounter` and `clinician_review` parts are protected (422). **The AI's original note is kept next to the doctor's version** (`soap_note_ai.json`).
5. **Clinician comments:** the doctor's own additions, signed together with the note.
6. **Sign** (`POST …/sign`, requires `confirm: true`):
   - the server computes a **SHA-256 fingerprint** over: visit id, patient MRN, doctor id, the note text, the comments and the signing time;
   - stores `signed_at`, `signed_by`, `note_sha256`, sets status `signed`; the appointment becomes `completed`;
   - **from now on every write is refused (409)** — the note is locked;
   - writes `signed_record.json` to the patient's storage folder; logs `NOTE_SIGNED`.
7. **Export** (Markdown) of an unsigned note ends with *"DRAFT: not signed yet."*; of a signed one with *"Signed by <doctor> on <time> · fingerprint <sha>"*.

---

## H. Why it can be trusted — the argument in six lines

1. **Every fact has a source line.** The model must cite `SEG` ids; the backend resolves them and shows the actual sentences; if nothing was cited the backend says so and labels its own text-match as such.
2. **The AI is checked by code, not by more AI.** Clean-up rules, safety rules, quality flags, a format guard and a number/medicine/allergy traceability guard are all plain, auditable code.
3. **The writer is told to leave things out rather than guess.** Unsupported items are withheld from the note and listed under "Before you sign"; empty fields print "Not documented"; with no diagnosis stated, the note says "No diagnosis stated by the clinician."
4. **Uncertainty is shown, not hidden.** Warnings, `needs_review`, `partial`, `repaired`, "Unverified" marks, and a permanent "draft — requires clinician review" notice everywhere.
5. **A licensed clinician must read, edit and sign.** Nothing becomes part of the record without the doctor's confirmation; edits are logged; the AI's original is kept.
6. **Reproducible and tamper-evident.** Prompt and weights are hash-pinned; every answer stores its model, prompt hash, windows, tokens and repairs; the signed note carries a SHA-256 fingerprint; and the whole path is in the audit log.

### Honest limits (say them first)

- The clinical model is **small** (0.6 B parameters) and was trained on **synthetic, model-written and model-verified** data; no clinician has validated it. Its measured scores (precision/recall/hallucination, 20 scenarios) are in `finetune_slm/docs/07–10`; rounds 4 and 5 did not beat step 400, so **step 400 stays deployed**.
- The safety rules cover **only the mistakes seen so far** (e.g. a short hand-made drug-family list); they can give false alarms and cannot catch every error.
- Speaker roles come from AI context, not voice identification.
- A test of "5 real mistakes in a run" is not a clinical trial; this is a **decision-support draft**, not a medical device and not approved for real patient data.
- The consent wording is a draft for demonstration.

---

## I. Likely questions, with short answers

**"What exactly do you send to the model?"** Only the transcript text in a numbered, role-tagged JSON (section A) — no names, dates of birth or registration data. The SOAP agent receives only the verified facts, the sentences behind them and quality flags (section D/E2).

**"Is it a real fine-tuned model?"** Yes: Qwen3-0.6B with a LoRA adapter (round 1, step 400) merged and deployed on an Azure ML managed endpoint. Prompt and weights are hash-checked on every start.

**"Why two models?"** A small model is cheap and can be tuned for extraction; a larger general model writes better prose. Splitting the jobs lets us check the facts *before* they become prose.

**"What stops the AI inventing a medicine or a number?"** The writer's rule 1; the withheld-item mechanism; and the guard, which searches the conversation for every number, medicine and allergy in the final note and lists anything it cannot find.

**"What if the model is wrong about an allergy?"** Three separate defences: the writer is told never to turn a symptom or everyday medicine into an allergy; the flags catch "allergy = a listed medicine"; the safety checks catch "the cited line denies it" and "allergy vs a planned medicine of the same family". All end in a warning to the doctor.

**"What if the endpoint is down?"** The job fails safely with a plain reason, nothing is lost, and the doctor clicks "Regenerate summary". Network or key problems appear as `endpoint_unreachable` / `endpoint_auth_failed` in the log.

**"Can the doctor see why a fact was written?"** Yes — the evidence view shows the exact lines it came from.

**"Does the doctor have to edit the note?"** They have to **review and sign**. Edits are optional; each is logged with old and new text.

**"Can a signed note be altered?"** No. All writes are refused, and the stored fingerprint would no longer match any altered text.

**"Is patient data used to train the model?"** No. The model was trained only on synthetic scenarios; the app never feeds visit data back into training.

**"How long does it take?"** The fine-tuned model on CPU is the slow part (a test job took ~3.5 minutes for a 79-segment conversation: 208 s of generation, 214 s in total); the SOAP agent adds the time of one GPT call. (These are measured values from one test run, not a promise.)

**"What does 'completed with warnings' mean?"** The draft was produced, but the system noticed something the doctor must check; each warning is listed in plain words.

---

## J. Where to look in the code

| You want to show | Open |
|---|---|
| the job queue, states, remote path, final warnings | `clinical_extraction/service.py` |
| the exact endpoint contract and retries | `clinical_extraction/remote_client.py` |
| input validation | `clinical_extraction/compact.py` |
| backend clean-up rules | `clinical_extraction/postprocess.py` |
| evidence links, spoken numbers | `clinical_extraction/evidence.py` |
| the three safety checks | `clinical_extraction/safety_checks.py` |
| sample request / the endpoint's scoring code | `finetune_slm/deployment/source/sample_request.json`, `score.py`, `json_guard.py`, `chunking.py` |
| input to the SOAP writer, quality flags | `soap_generation/prepare.py` |
| the agent call and the request JSON | `soap_generation/llm.py` |
| the agent's rules | `prompts/soap_agent_instructions_v1.md` |
| creating/updating the agent | `scripts/create_soap_agent.py` |
| format guard, traceability guard, Markdown | `soap_generation/schema.py`, `guard.py`, `render.py` |
| the real inputs/outputs of a test job | `soap_data/jobs/<job>/input_payload.json`, `note.json`, `review.json` (local only) |
| doctor side: edit, suggestions, sign | `backend/app/webapp/doctor.py`, `frontend/src/app/doctor/visit.tsx`, `frontend/src/soap/NoteView.tsx` |
| scores and failure history of the model | `finetune_slm/docs/07` to `11` |

**Next document:** `05` — security, roles, consent, audit and storage (the full picture of who can see what, where data lives, and what to say about privacy).
