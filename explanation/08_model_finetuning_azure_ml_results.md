# 08 — The model: fine-tuning, deployment on Azure ML, and the results

This is the last document of the series. It tells the **whole story of the clinical model** in one place: why we built it, how it was trained, how it is deployed on Azure ML, how the application talks to it, what the results are, and — just as important — what the results do **not** prove.

It is a guided summary. Every number here is taken from the project's own reports in `finetune_slm/docs/` (documents 00–11, which are the detailed, reviewer-grade versions). Each section says which report to open for more.

> **The one-sentence version:** *We took a small open model (Qwen3-0.6B), taught it with 2,856 synthetic consultations to read a doctor–patient conversation and list the clinical facts as structured data, ran it as a CPU endpoint on Azure ML, and measured it against an AI judge; it is far better than the untrained model, it is not perfect, and every output is a draft that a clinician must review and sign.*

---

## 0. Where the model sits in the product

| Module | What it does | Where |
|---|---|---|
| 1 | hands-free recording ("Hey Asha"), upload of WAV recordings | `backend/`, `frontend/` (docs 03, 07) |
| 2 | speech-to-text, speaker separation, roles → `final_transcript.json`, `slm_input.json` | `backend/app/pipeline.py`, `scripts/` (doc 03) |
| **3** | **clinical extraction: transcript in → structured facts out. This is the model we fine-tuned.** | `clinical_extraction/`, `finetune_slm/` |
| 4 | SOAP note written by a Foundry agent from the Module 3 output | `soap_generation/` (doc 04) |

Module 4 reads only Module 3's output (a project decision, 2026-11-20), so **the quality of the SOAP note is bounded by the quality of the extraction.** That is why Module 3 is the part that was trained.

---

## 1. What the model receives and returns

**Input** (one consultation): a list of segments, each with `segment_id` (`SEG0001`), `speaker_id`, `role` (DOCTOR, PATIENT, NURSE, CAREGIVER, FAMILY_MEMBER, CLINICAL_STAFF, UNKNOWN) and `text`. The model sees one line per segment, **without timestamps**:

```
[SEG0001] person_1 (DOCTOR): Good morning, what brings you in today?
[SEG0002] person_2 (PATIENT): My foot has a sore that will not heal.
```

**Output**: one JSON object — chief complaint, symptoms, negative findings (things denied), medical history, medications (name, dose, route, frequency, status), allergies, vital signs, physical examination, review of systems, clinical assessment, procedures and investigations, clinical actions (the plan), follow-up, clinical uncertainties, quality checks. **Each item says who reported it and cites the segment ids that support it.**

**Rules it is taught** (they are in a 313-token prompt *and* in the training data): use only what is said; leave a section empty when nothing was said; a denied finding is a negative finding, never a symptom; a doctor's question is not a fact; a medicine the patient takes is not an allergy; a stopped medicine is not current; keep both statements when speakers disagree and describe the doubt.

---

## 2. Why a small model, and why Qwen3-0.6B

| | Qwen3-0.6B | Qwen3-1.7B |
|---|---|---|
| Family | Qwen3 (dense, decoder-only) | same |
| Layers / hidden size / MLP | 28 / 1,024 / 3,072 | 28 / 2,048 / 6,144 |
| Peak memory seen | about **3.1 GB** | needed an 8 GiB free-memory gate |
| Speed on a laptop | minutes per encounter | 17–19 min per record (30 records ≈ 8–9 hours) |
| Role | **the final track** (chosen by the project mentor); **the one we fine-tuned** | prompting-only comparison, **never fine-tuned** |

Reasons for small: it runs on **CPU** (cheap hosting, no GPU endpoint needed), it is fast enough, memory is small, and fine-tuning a small model on exactly our task can close the gap to much larger ones. The price: a small model makes more mistakes than a large one **when only prompted** — which is exactly what fine-tuning addresses.

*Detail: `finetune_slm/docs/01` and `03`.*

---

## 3. Before fine-tuning: what we tried and what was wrong

Hardware for these experiments: an Intel i7-8665U laptop (Intel UHD 620 GPU), OpenVINO FP16.

| Experiment | What | Result |
|---|---|---|
| EXP_001 | CPU baseline, long prompt, Hugging Face | micro-F1 0.030, ~1.5 tokens/s, 634 s per encounter — smoke test only |
| EXP_002–003 | convert to OpenVINO FP16, run on the Intel GPU | judge-F1 0.177 (100 encounters) — baseline "P00" |
| EXP_004 | prompt engineering P01–P05 | P02 best on development data |
| EXP_005 | deterministic repair of structure (no model) | fixes structure only, not clinical content |
| EXP_006–007 | simplified output formats | no real gain; one variant best plain 0.6B prompt |
| **EXP_008 "H1"** | hybrid prompt: full schema + "write only what is said" discipline + no literal examples (**2,359 tokens**) | 30/30 parsed; **judge-F1 0.352, hallucination 0.262, critical-error 0.120** → this became **the baseline** and the model first deployed |

**What H1 did wrong** (found by six live runs on scripted consultations, read line by line; 32 failure classes F1–F32 in `MODULE3_FINETUNING_FOCUS.md`):
- an **invented allergy** (a normal medicine or supplement recorded as an allergy) — 5 of 6 runs;
- **wrong polarity** (a present symptom filed as absent, or a stray sentence as a denial);
- one phrase **copied into many sections**; a **stopped medicine recorded as taken**; disagreements recorded as settled;
- **safety-critical denials dropped**; sections filled although nothing was said; incomplete lists; no evidence ids.

Conclusion: *prompting a small model is not enough → teach it the behaviour by fine-tuning.*

---

## 4. The training data (all synthetic)

**No real patient data and no real recording was used anywhere.** No clinician reviewed any label.

| Data | Size | Made by | Used for |
|---|---|---|---|
| Round-1 corpus (Batches 1–9) | **4,200** encounters | program templates, hand-written drafts, scenario profiles | train 2,856 · validation 250 · locked test 973 · reserve 121 |
| Natural round-2 data | 529 written, 304 accepted | one language model wrote, a *different* one checked | round-2 training and validation |
| 20 hand-written scenarios | 20 consultations of ~11 minutes | written by hand | **realism test only, never trained on** |
| 30-encounter baseline subset | 30 | inside Test A | the only before/after comparison with H1 |

Important design choices:
- **Split by scenario group, not randomly.** Many encounters share a scenario with different names/wording; a random split would put near-twins in training and test and inflate the score. Measured word 5-gram overlap of the test set with training: median 0.06, max 0.115. The locked test ids and file hashes are stored in `test/TEST_LOCK.json`.
- **Shorter prompt, no timestamps, compact output.** Prompt 2,359 → **313 tokens**; removing timestamps saved **692 tokens per example (18%)**; the model writes a *compact* JSON (empty fields left out) and a codec `expand()` restores the full structure **losslessly** before the application sees it.
- **Rare cases repeated once** (628 extra lines: no vital signs, no social history, unnamed medicine, disputed allergy, unidentified speaker…), so the model learns to leave sections empty and to flag real doubts.
- **Honest weakness:** most of the dialogue is **template-driven** — correct and regular, but not what real speech sounds like (fewer interruptions, corrections, numbers said oddly). This is why the template-test score is much higher than the natural-speech score.

*Detail: `finetune_slm/docs/02`.*

---

## 5. How it was trained (round 1 — the model in production, "step 400")

| Item | Value |
|---|---|
| Method | **LoRA** supervised fine-tuning (base weights frozen, small adapter trained) |
| Why LoRA | fits one 16 GB GPU, does not overwrite base knowledge, adapter is only ~160 MB and is merged before deployment |
| Hardware | Azure VM `NC4as_T4_v3`, one **NVIDIA T4 (16 GB)**, Ubuntu 22.04 |
| Code | `scripts/to_gpu_vm/train_lora.py` (plain PyTorch + transformers + peft) |
| LoRA rank / alpha / dropout | **64 / 128 / 0.05** |
| Targets | q, k, v, o, gate, up, down in all 28 layers (196 matrices) |
| Trainable parameters | **40,370,176** (about 7% of the model) |
| Optimiser | AdamW; learning rate **1e-4** with 3% warm-up then cosine decay to 1e-5; gradient clip 1.0 |
| Batch | micro-batch 1 × accumulation 16 = **16 examples per update** |
| Epochs / steps | **3 epochs = 654 steps** (218 per epoch) |
| Data | 3,484 training lines (2,856 encounters + 628 repeats) |
| Loss | on the **answer tokens only** (prompt and transcript are masked) |
| Precision | fp16 base, fp32 LoRA, autocast; peak GPU memory 8.4 of ~15 GiB |
| Time / speed | **18.4 hours**, ~503 tokens/s |
| Cost | ~**Rs 1,070** for this run; ~Rs 2,300–2,600 across all rounds (an estimate — the portal holds the exact figure) |
| Seed | 20261127 |
| Decoding at evaluation/deployment | **greedy**, thinking off, up to 4,096 new tokens (same input → same output) |

**Choosing the checkpoint** (validation only, never the test set; rule written in advance): validation loss on *unseen* scenarios fell until **step 400 (0.0322, lowest)** and then rose slightly while training loss kept falling — mild overfitting. Generated-quality check on 60 unseen encounters: step 400 = 0.903, step 654 = 0.908 (not a real difference) → **step 400 chosen** (the earlier, less overfit one).

**No hyper-parameter search** was done; the values are standard LoRA practice limited by the T4. We say so openly.

*Detail: `finetune_slm/docs/04`.*

---

## 6. The results (read the caveats next to each number)

All scoring uses an **LLM judge** (gpt-5.4 in Azure AI Foundry) with a frozen rubric whose prompt hashes are stored with every result. Metrics: **precision** = share of written facts the judge found supported by the transcript; **recall** = share of expected facts captured; **hallucination** = share unsupported or contradicted; **critical** = share flagged as dangerous (wrong medicine/dose/allergy, flipped negation); **judge-F1** = harmonic mean of precision and recall.

### 6a. Before and after (same 30 encounters)

| | Before: base model + H1 prompt | After: fine-tuned step 400 |
|---|---|---|
| Judge-F1 (lenient) | 0.352 | **0.939** |
| Judge-F1 (strict) | 0.239 | **0.903** |
| Precision / recall | 0.568 / 0.255 | 0.956 / 0.923 |
| Hallucination | 0.262 | **0.014** |
| Critical-error rate | 0.120 | **0.005** |
| Prompt length | 2,359 tokens | 313 tokens |

### 6b. The locked test set (973 encounters, scored once)

Precision **0.945**, recall **0.921**, judge-F1 **0.933** (strict 0.897), hallucination **0.024**, critical **0.008**, valid JSON as generated **967/973 (99.4%)**. The 6 invalid outputs all involved a conflict or doubt between speakers; the later JSON guard repairs all six. Lowest by source: the **hand-written natural dialogue (batch 3): 0.866**. Weakest sections: clinical actions, physical examination, clinical uncertainties.

### 6c. The realistic test — 20 hand-written natural scenarios

| | Valid | Precision | Recall | Hallucination | Critical |
|---|---|---|---|---|---|
| Base model + H1 prompt | 19/20 | 0.515 | 0.272 | 0.325 | 0.159 |
| **Step 400 (deployed)** | **20/20** | **0.762** | **0.558** | **0.168** | **0.048** |

In plain words: *on natural conversations about **76% of the written facts were supported and about 17% were not**; it captured about **56%** of the facts we designed into the conversations.*

### 6d. The numbers you must NOT overstate
- **0.933 is not "93% accurate".** It is a judge score on **synthetic, template-style** data that is scenario-disjoint from training but built from the same families. The realistic figures are in 6c.
- **Recall against the 20 scenarios is a floor**: the reference is a short human "design" summary, not an exhaustive label.
- **Judge-F1 is not clinical accuracy.**

*Detail: `finetune_slm/docs/10` (all tables, per-scenario results, paired comparisons).*

---

## 7. Everything that was tried after round 1 — and why step 400 still stays

Each later round had a **success bar written before testing**. All failed. Reporting negative results honestly is a strength to show.

| Round | Idea | Result (20 scenarios, windowed unless noted) | Used? |
|---|---|---|---|
| **2** | continue from step 400 with **natural-speech** data (226 natural + 600 replayed = 826 examples); step 156 | recall up (**0.675**, 52 facts per consultation vs 30), precision down (0.710), hallucination 0.213; **repetition loops** that loss never showed; needed a JSON guard and windows; not run on the 973 test | packaged as an alternative; **not deployed** |
| 3 | only the cleanest labels (112), very low learning rate, from step 156; bar: precision ≥ 0.74 and recall ≥ 0.65 | precision fell (0.683 / 0.664) | no |
| 4 | **targeted data** built from the live-test mistakes (250 + 350 replay) from step 400; step 114 | recall 0.651 but precision 0.691, hallucination 0.237, critical 0.070; only 10/20 finished on full text | no |
| 5 | cleaned natural + round-1 data (2,668 lines) **trained once from the base model**, 220 steps | recall 0.621, precision 0.639, hallucination 0.288, critical 0.080; 16 of 44 windows hit the token limit | no |
| 6 | round-5 step 220 + 50 steps with **counselling lists capped at 4** | precision 0.621, recall 0.614, hallucination 0.303, critical 0.078; 12 of 44 windows did not finish | no |

**The pattern (an honest finding):** every attempt to add recall (more natural data, targeted data) **raised recall and lowered precision** — the model started writing plausible facts that were not said. For a clinical product that feeds a note, **a low rate of invented facts matters more**, so **step 400 was kept** and the remaining known mistakes are handled by the **backend safeguards** (document 04, section C), not by more training.

**Two safeguards built along the way** (they run in the deployed scoring file):
- **JSON guard** (`json_guard.py`): parse → deterministic repair of known malformed patterns (every repair listed in the metadata, flags `needs_review`) → one regeneration with light sampling → else the window is marked failed. Valid output is never altered.
- **Windowed extraction** (`chunking.py`): long consultations are cut into windows of **14,000 characters with 10 segments of overlap**, results merged. All 20 test scenarios (10,835–12,654 characters) fit in one pass. (A smaller 7,000-character window cost precision and once caused a real error — a conflicting smoking entry — in a live test.)

*Detail: `finetune_slm/docs/05`–`09`.*

---

## 8. The conversion: from PyTorch to the deployed model

1. **Merge** the LoRA adapter into the base model (Hugging Face format; `scripts/to_gpu_vm/merge_adapter.py`).
2. **Convert to OpenVINO FP16** (Intel's CPU runtime; **no quantisation**) — 11 model files (`openvino_model.xml/.bin`, tokenizer and detokenizer files, `config.json`, `tokenizer.json`, `chat_template.jinja`, …) under `deployment/step400_round1/model_files/`.
3. **Check parity** through the real scoring pipeline on the 30 baseline encounters: 30/30 valid JSON; 22 of 30 outputs identical to the PyTorch text; the other 8 differ after some point in a long greedy generation (floating-point differences between runtimes, same number of facts); **judge-F1 0.940 vs 0.939** for the PyTorch outputs → conversion does not change accuracy at this level of measurement.
4. **Package the scoring file** (`score.py`) with pinned hashes.

---

## 9. Deployment on Azure ML

| Item | Value |
|---|---|
| Service | **Azure Machine Learning managed online endpoint**, CPU, region West US 3 |
| Endpoint name | `qwen3-p02-extraction` |
| Current deployment | `qwen3-0-6b-step400` (the fine-tuned model) |
| Rollback | the earlier **H1 baseline deployment** is kept (`deployment/h1_baseline/`), and `deployment/step156_round2/` is packaged too |
| Runtime | OpenVINO FP16 on CPU (`OV_DEVICE` default CPU) |
| What the application knows | only **`EXTRACTION_ENDPOINT_URL`** and **`EXTRACTION_ENDPOINT_KEY`** in `.env` |

**Swapping models needs no application change.** A new model is added as a **new deployment on the same endpoint**; the URL and key stay the same. That is how the H1 baseline was replaced by step 400.

**What the scoring file (`finetune_slm/deployment/source/score.py`) does:**
- On start, **checks the SHA-256 of the weights and of the prompt** against `pinned_hashes.json` — so we can prove which model and prompt produced an answer.
- Implements the contract the application uses — `submit` / `status` / `result` (document 04, section B2). One extraction at a time; a second request while busy gets `busy`; while the weights are still being hashed it answers `model_not_ready`.
- Builds the prompt: the pinned 313-token short prompt + one line per segment `[SEG0001] person_1 (DOCTOR): text`. **Timestamps are not sent** (the model was trained without them).
- Cuts long input into windows (14,000 chars / 10 overlap), generates greedily (max 4,096 new tokens), runs the **guard**, **expands** the compact output to the full structure, validates against the schema, and returns `extraction`, `metadata` and `evidence`.
- `metadata` records model id, prompt hash, weights hash, windows, failed windows, tokens, finish reason, attempts, guard notes, generation seconds, `extraction_status` (`ok` / `repaired` / `partial`) and `needs_review`.

**Pinned hashes (step 400):** prompt `38db19cd…`, weights `627d2b16…` (these are in `deployment/source/code_bundle_step400/pinned_hashes.json`).

**What the application then does** (document 04, section C): repairs the known text-encoding glitch (`Â°` → `°`), cleans and merges known duplicate patterns, links every fact to its transcript lines, runs three safety checks, and shows warnings. The model's own output is always kept untouched next to the cleaned version.

**Live speed on the Azure CPU endpoint (step 400)**

| Test | Windows | Seconds |
|---|---|---|
| 4-turn sample request | 1 | 24.6 |
| m3_14, first run (7,000-char windows) | 2 | 193 |
| m3_14, second run (14,000-char windows) | 1 | 272 |
| m3_15 (two runs) | 1 | 213–215 |

The application's own "Prepared in" figure for the whole extraction step was **3 min 18 s – 4 min 38 s**. These are a handful of measurements, not a benchmark.

---

## 10. Live tests in the application and what they showed (2026-11-26)

Two scenarios (m3_14 fever after travel, m3_15 irregular periods) were run through the **whole application** and read against the dialogue — single examples, not measurements. Roughly **five mistakes per consultation** appeared, for example: a flipped negation, a duplicated test, a smoking status error, an invented plan item, a joke taken as the reason for the visit, idioms recorded as symptoms.

**What was done about it — with no retraining:**
1. Contradicted negative removed ("No asthma" beside asthma in history)
2. Duplicate test merged
3. Repeated symptom merged ("flushes" / "the flushes")
4. Symptom written as a copied sentence is flagged
5. Reason for visit written as a remark is flagged
6. A medicine name close to a known drug but not equal is flagged ("Omprazole")

…plus three **safety checks against the cited conversation** (allergy denied in its own passage; allergy vs a planned medicine of the same drug family; a vital sign whose number is not in its passage). Then the SOAP stage's "Before you sign" list catches many of the rest. *(All in document 04.)*

---

## 11. What the evidence supports — and what it does not

**Supports**
- Fine-tuning **works**: judge-F1 on the same 30 encounters 0.352 → 0.939; hallucination 0.262 → 0.014; critical 0.120 → 0.005. On natural speech: precision 0.515 → 0.762, hallucination 0.325 → 0.168.
- The format and the rules were **learned** (99.4% valid JSON on the locked test; 100% parseable with the guard).
- Windowing plus the guard make output usable at any consultation length.
- Several natural-data rounds could **not** beat it — step 400 is a reasoned, evidence-based choice.

**Does not support**
- A claim of "93%" or any accuracy figure on **real** speech, real accents or **speech-recognition errors**.
- Any **clinical-safety** claim. **No clinician reviewed any label or output.**
- That step 156 or later rounds are better than step 400 on template data (not tested there) — or worse on recall (they are better there).

**Limits to state to any reviewer**
1. Everything is **synthetic**; labels are program- or model-written and checked automatically or by a second model.
2. **One judge**, one rubric, not calibrated against a human (a second judge agreed on 83% of precision verdicts, kappa 0.74, and 90% of recall verdicts, kappa 0.81 on a 98-pair sample — consistency, not correctness; it was **not** run on the fine-tuned results). The judge's `critical` flag is noisy; treat it as an upper estimate.
3. Run-to-run variance of the judge is unmeasured; a single training seed per round; no hyper-parameter search.
4. The natural scenarios use clean text, **not** speech-recognition output.
5. The drug-family safety list is short and hand-made, not a pharmacy database.

**Before a real release (not yet done)** — from the project's own list: run step 156 windowed on a stratified part of the locked test; measure Azure CPU speed more widely; run the second judge on the fine-tuned results and **calibrate the judge against a clinician on ~40 encounters**; have a clinician review a sample of the 20 scenarios (especially allergy, negation, medication fields); test with real, approved, speech-recognised transcripts.

---

## 12. What to say — and what not to say

**Say**
- "The model reads a consultation and lists symptoms, history, medicines and plan, each linked to the words that were said."
- "On our 20 natural test conversations about 76% of the written facts were supported and about 17% were not; it captured about 56% of the facts we designed into them. On the template-style locked test the unsupported rate was 2.4%. No clinician has reviewed these numbers."
- "It still makes mistakes — we saw about five per consultation — so every note is a **draft**. The note ends with a 'Before you sign' list pointing the clinician at what to check, and every item cites the quote it came from, so a clinician can verify it in seconds."
- "We tried five more training rounds; none beat the first on the measure that matters most, fewer invented facts, so we kept the first and added rule-based safeguards instead. We report those negative results."

**Do not say**
- "93% accurate" or "70% accurate".
- "100% linked means 100% correct" — a linked quote only shows where the model looked; a wrong item can still have one.
- "The model understands the conversation."
- Anything implying clinical validation or approval for real patients.

---

## 13. Likely questions, with short answers

**"Which model is it?"** Qwen3-0.6B (an open model from Alibaba), fine-tuned by us with LoRA; 0.6 billion parameters; runs on CPU.

**"Why not just use GPT?"** The extraction is a narrow, repetitive task; a small tuned model is cheaper, faster to host, can run on CPU, keeps patient text inside our Azure subscription, and — on our measurements — went from 0.35 to 0.94 on the benchmark after tuning. (The *note writer* does use a large model, because writing prose benefits from it.)

**"What data did you train on?"** 2,856 synthetic consultations (plus smaller natural-style sets in later rounds), made by templates, by hand and by language models, with labels checked by rules and a second model. No real patient data.

**"How do you know it works?"** An AI judge scored it against a frozen rubric, on a locked test set the model never saw (973 encounters) and on 20 hand-written natural conversations; before/after on the same 30 encounters against the untrained model.

**"How accurate is it?"** On natural conversations: about 76% of written facts supported, about 17% not, about 56% of designed facts captured. We do not claim a single accuracy figure, and we do not claim performance on real speech.

**"What if it is wrong?"** The output is a draft: every fact is linked to its source lines; backend rules and safety checks warn; the SOAP step withholds unsupported items and lists them for review; the doctor edits and signs.

**"Did you try to make it better?"** Yes — five more training rounds. None met the pre-set bar; each raised recall at the cost of precision. We kept the best-measured model and added deterministic safeguards.

**"How long does it take?"** About **3–5 minutes** for the extraction step on the Azure CPU endpoint for a ~10–12 minute consultation (193–272 s in measured runs).

**"How is it hosted and secured?"** An Azure ML managed online endpoint in our subscription, called over HTTPS with a key held only in the server's `.env`. The weights are hash-pinned; the application never logs patient text or the key.

**"Can you change the model without changing the app?"** Yes. Add a new deployment on the same endpoint; URL and key stay the same. The previous deployments remain for rollback.

**"What would you do next?"** Clinician review of outputs and a human-calibrated judge; real speech-recognition transcripts; more natural-style data checked by clinicians; per-section tuning for the weakest sections (clinical actions, examination, uncertainties); a GPU or faster endpoint if latency matters.

**"What did it cost?"** About Rs 1,070 for round 1 and about Rs 2,300–2,600 for all six rounds on a T4 VM (an estimate; the exact figure is in Azure Cost Management).

---

## 14. Where to look (map of the evidence)

| You want to show | Open |
|---|---|
| the reading guide and headline numbers | `finetune_slm/docs/00_INDEX.md`, `finetune_slm/README.md` |
| the project, the failure classes, glossary | `finetune_slm/docs/01_PROJECT_AND_MODULE3.md`, `MODULE3_FINETUNING_FOCUS.md` |
| every dataset and the split | `finetune_slm/docs/02_DATASETS.md` |
| earlier experiments (EXP_001–008, 1.7B track) | `finetune_slm/docs/03_MODELS_AND_EXPERIMENTS.md` |
| round-1 training, hyper-parameters, loss table | `finetune_slm/docs/04_TRAINING_ROUND1.md` |
| rounds 2–6 and why each was not used | `finetune_slm/docs/05`–`09` |
| the judge, every result table, final selection | `finetune_slm/docs/10_LLM_JUDGE_AND_FINAL_SELECTION.md` |
| live tests, backend safeguards, depo wording | `finetune_slm/docs/11_LIVE_TESTS_AND_DEPO_WORDING.md` |
| the training script | `finetune_slm/scripts/to_gpu_vm/train_lora.py` |
| the deployment package and scoring file | `finetune_slm/deployment/step400_round1/`, `finetune_slm/deployment/source/score.py`, `pinned_hashes.json`, `sample_request.json` |
| the application side that calls the endpoint | `clinical_extraction/remote_client.py`, `clinical_extraction/service.py` |
| the 20 hand-written scenarios | `scenarios/` |

> Large model weights (about 49 GB in `finetune_slm/`) are **not in Git**; the deployed model lives in Azure ML. Training outputs, adapters and the 11 OpenVINO files are kept on the original machine and registered in Azure ML.

---

## The series — how the eight documents fit together

| # | Document | Answers |
|---|---|---|
| 01 | `01_project_structure.md` | what is each file and folder, where is each panel's code |
| 02 | `02_patient_flow_auth_and_apis.md` | the patient's journey, statuses, API calls, sign-in and JWT, temporary passwords |
| 03 | `03_recording_pipeline.md` | microphone/upload → transcript, every stage and error |
| 04 | `04_clinical_summary_and_soap.md` | the extraction, the SOAP agent request, the guards, signing, trust |
| 05 | `05_referrals_and_data_sharing.md` | referrals, what another doctor can see, consent |
| 06 | `06_security_roles_audit_storage.md` | roles, permissions, audit, storage, privacy |
| 07 | `07_voice_assistant.md` | "Hey Asha": model, WebSocket, commands, fixes |
| 08 | **this document** | the model: training, Azure ML, results, honest limits |
