# 07 — The voice assistant "Hey Asha": how it works, end to end

This document explains the whole voice feature: which model listens, how the microphone audio travels, how a spoken sentence becomes a click on the screen, how the safe-guards work, and what to say when something goes wrong.

Main files:

| Layer | File |
|---|---|
| Browser: microphone, WebSocket, animation, speech output | `frontend/src/VoiceAssistant.tsx` (+ `VoiceAssistant.css`) |
| Browser: what to *do* with a command (navigate, answer, fill forms) | `frontend/src/app/doctor/layout.tsx` (`DoctorFrame`, `onIntent`, `useAshaUi`, `VoiceHelp`) |
| Server: listening, recognising, state machine, recording | `backend/app/wakeword.py` (`WakeWordService`) |
| Server: the list of commands, patient names, flexible matching | `backend/app/voice_commands.py` |
| Server: the routes and the WebSocket | `backend/app/main.py` (`/api/wake/*`) |
| Server: the patient list the assistant may recognise | `backend/app/webapp/doctor.py` (`/api/doctor/voice/directory`) |
| Tests | `tests/test_wakeword.py`, `tests/test_voice_commands.py` |

---

## 0. The idea in one picture

```
 BROWSER (doctor's laptop)                                         SERVER (same laptop, 127.0.0.1:8000)
 ─────────────────────────                                         ──────────────────────────────────────
 microphone                                                        WakeWordService  (backend/app/wakeword.py)
   │ getUserMedia (16 kHz, mono)                                      │
   ▼                                                                   │
 AudioContext → cut into frames of 512 samples (32 ms), 16-bit        ▼
   │                                                                voice-activity detector (is somebody talking?)
   │  WebSocket  /api/wake/ws   ── binary audio frames ──────────▶     │  phrase ends after 0.3 s of silence
   │                                                                   ▼
   │                                                                Vosk recogniser (offline, restricted to a list of phrases)
   │                                                                   │  text, word timings, confidence
   │                                                                   ▼
   │                                                                state machine:  listening → awake → (command) → listening
   │                                                                                       └─→ recording → listening
   │  ◀── JSON "state" messages (every change) + "meter" (20×/s) ──    │   command text → voice_commands.lookup() → an "intent"
   ▼
 VoiceAssistant.tsx: animation, "Heard …", countdown
   │  new intent (sequence number changed)
   ▼
 DoctorFrame.onIntent(intent) → navigate / read aloud / switch tab / open a form …
```

**Three facts to remember**
1. The recogniser is **Vosk, an offline speech model that runs on the laptop**. No audio is sent to any cloud service for commands.
2. The browser only **streams audio and displays state**. All understanding happens on the server. The browser then **acts** on a small, fixed set of intents.
3. A command is understood in **a few hundred milliseconds** because the recogniser is only allowed to choose from a short list of phrases.

---

## 1. The model: Vosk

| | |
|---|---|
| What | **Vosk** (a Kaldi-based speech recogniser), Python package `vosk==0.3.45` |
| Model file | `models/vosk-model-small-en-in-0.4` — "small", **English (India)**, about 55 MB. Chosen with `ASHA_VOICE_MODEL` in `.env`; if the folder is missing the server downloads it once from the Vosk website (`ensure_model`). |
| Where it runs | on the laptop's CPU, **inside the backend process**; loaded **once** when the server starts and kept in memory |
| Online or offline | **offline** — no internet needed for commands |
| Warm-up | at start-up one dummy decode is run (`_warm_up`) so the first real command is not slower than the others |
| Why "small, en-IN" | fast, light, and it suits the accent of the demo speakers; the larger "en-us" model is also on disk (`vosk-model-small-en-us-0.15`) but is not used by default |

**Grammar-constrained recognition (the key trick).** Vosk can be told: *"the speaker is saying one of these phrases (or something else = `[unk]`)"*. This is called a grammar. It makes recognition **very fast and very strict**, and makes false matches rare — it can only ever answer with a phrase on the list.

There are **four** different phrase lists. The server picks the right one **every time a new phrase starts** (`_grammar_now`):

| When | List used | Contains |
|---|---|---|
| Asleep (idle) or recording | `GRAMMAR` (tiny) | "hey asha" and look-alikes (hey/hay/hi/hello/okay × asha/asia/ashe/ash/asher), "start recording", "stop recording", "hey asha start/stop recording" |
| Awake (the ~10 s after "Hey Asha"), not recording | the **command grammar** (~200+ phrases) | every command, every alias, **the doctor's patient names and IDs**, plus start/stop recording and the wake phrases again |
| Asking "which patient?" | the **clarify grammar** | names of the options, "the first one", "second", "number two", "cancel" |
| Answering a referral/task question | the **dialog grammar**; for the free-text step **no list at all** (full vocabulary) | specialties, "routine/urgent", "cancel" — or free speech |

Why keep the idle list tiny? So "Hey Asha" is always recognised from the same small list that has always worked, and ordinary conversation in the room is not mistaken for commands.

---

## 2. From microphone to server: the audio path

### 2a. In the browser (`VoiceAssistant.tsx`, effect "Microphone")
1. `navigator.mediaDevices.getUserMedia({audio: {channelCount: 1, echoCancellation: true, noiseSuppression: false, autoGainControl: true}})` — asks the user for the microphone once. If blocked, the status says "Microphone blocked".
2. An `AudioContext` is created at **16 000 Hz** (if the browser cannot, it uses its own rate and the code resamples).
3. A `ScriptProcessorNode` receives small chunks, **resamples to 16 kHz** if needed, converts the floats to **16-bit integers** and cuts them into **frames of exactly 512 samples** (32 ms).
4. Each frame is sent as a **binary WebSocket message** to `ws://127.0.0.1:5173/api/wake/ws` (the Vite proxy forwards it to the backend on port 8000). 31 frames per second ≈ 32 KB/s. The audio is sent **continuously while the page is open**, not only after "Hey Asha".
5. **Muting while Asha talks:** when the browser *speaks* (text-to-speech), it sends **silence** instead of the microphone, so Asha never hears herself. This mute is capped at 6 seconds in case the speech engine misbehaves. *(See section 10: this was the reason the first command used to be lost after a spoken greeting; the greeting was removed.)*

### 2b. On the server (`main.py` → `wake_state_stream`)
- Only browsers from `localhost` / `127.0.0.1` ports 5173/8000 are accepted (the `Origin` header is checked; others are closed with code 1008).
- On connect it immediately sends the full **state snapshot**.
- Incoming binary data is **re-chunked** into exact 1024-byte frames (512 × 2 bytes) and handed to `voice_service.accept_audio` (a queue of up to 512 frames; the oldest is dropped if it is ever full). A message over 64 KB closes the socket (1009); a wrong-sized frame closes it (1003).
- The state stream goes the other way: a listener on the service broadcasts a **JSON `state`** message to every connected browser **whenever something changes** (`_emit`), and a small **`meter`** message every **50 ms** with the microphone level, the recording clock and whether audio is flowing (that drives the animated wave).
- If the socket drops, the browser **reconnects after 2 s** and asks `GET /api/wake/state` for the current state.

---

## 3. Inside the server: from frames to phrases (`wakeword.py`)

One background thread (`asha-voice-input`) takes frames from the queue and runs `_process_frame` for each:

1. **Level and noise:** compute the frame's loudness (peak and RMS). A running estimate of room noise is kept. A frame counts as *speech* if it is louder than `max(0.008, 3 × noise)`.
2. **Ring buffer:** the last ~5 seconds of frames are kept in memory (160 frames). This lets the server go **back in time** — for example to start a recording right after the words "start recording" — and to include the last 10 frames *before* speech was detected (pre-roll) so the first syllable is not lost.
3. **If a recording is open**, every frame is also written to the WAV file (section 6).
4. **Phrase segmentation** (`_segment`): when speech starts, a **fresh recogniser** is created with the right list (cheap, ~0.3 ms) and the pre-roll is fed in; frames keep being fed while the person talks. The phrase **ends** after **0.3 s of silence** (`END_SILENCE_SECONDS`) or at 12 s (`MAX_PHRASE_SECONDS`). Blips shorter than 3 frames (~100 ms) are ignored.
5. **Level boost:** quiet microphones recognise badly, so each frame is amplified up to 8× toward a usable level before it goes to the recogniser (`_gain`).
6. **Decode:** `FinalResult()` gives the text **and each word's start, end and confidence**. A typical decode takes 15–30 ms.
7. The log shows `Heard 'open corrections' (decoded in 16 ms)`.

If the **phrase was decoded with the command grammar but did not yield a usable command**, a **second pass** is made (added later): the same audio is decoded again with **no phrase list** and the flexible matching of section 5 is applied. The log shows `Heard again without the phrase list: '…'`.

---

## 4. The state machine: "Hey Asha", then a command

States (`self._state`): `listening` (idle), `awake`, `recording`, `unavailable`.

```
                 "Hey Asha"                                 any command understood
   listening  ───────────────▶  awake  (10 s window)  ───────────────────────────────▶ listening
       ▲                          │  "start recording"
       │                          ▼
       │      "Hey Asha, stop recording"                  (window runs out, 10 s)
       └────────────────────── recording                        awake ──────────────▶ listening
```

**Wake word** (`find_wake`): the words "hey/hay/hi/hello/okay" followed by "asha/asia/ashe/ash/asher" with a confidence of at least **0.25** (low on purpose: "Hey Asha" is a short phrase among near neighbours). When heard:
- state → `awake`, the browser animation opens, a **10-second** window (`COMMAND_WINDOW_SECONDS`) starts with a visible countdown;
- if a command follows **in the same breath** ("Hey Asha show appointments"), the server decodes the part after "asha" again with the command grammar (`_redecode_command`) so it works as one sentence.

**While awake**, the next phrase is decoded with the command grammar:
- "start recording" → a recording starts (section 6);
- anything else → `_dispatch(text)` → `voice_commands.lookup` → an **intent** (section 5).

**One command per "Hey Asha":** as soon as a command is understood (`_publish_intent`), the state goes back to `listening`; the next command begins with "Hey Asha" again. Answers to questions Asha is asking (dialogs, "which patient?") do not need a new "Hey Asha".

**Safety gates** (so conversation in the room cannot trigger things):
- "start recording" only works after "Hey Asha" (or in the same sentence).
- "stop recording" only works **together with "Hey Asha"** (in one sentence, or "Hey Asha" followed within 8 s by "stop recording"). A bare "stop recording" while recording is ignored and logged.
- Confidence thresholds: **0.45** for start/stop, **0.25** for the wake word.
- "start" and "recording" said as two separate phrases (a pause between them) are **joined** if within 2 s (`_carry`).

### 4b. The listening session ("Hey Asha, start listening")

So the doctor does not have to say "Hey Asha" before every command, there is an optional **listening session**. Everything else — the phrases, aliases, fuzzy matching, patient names, dialogs — is **unchanged**; the session only changes *when* Asha is listening for commands.

| You say | What happens |
|---|---|
| "Hey Asha, **start listening**" (also "keep listening", "continue listening", "stay with me") | the session starts: the command list stays active, and **every command works without "Hey Asha"** |
| (any command, one after another) | each command works as usual; **each one restarts the quiet-time clock** |
| "**stop listening**" (also "pause listening", "go to sleep"), with or without "Hey Asha" | the session ends; you are back to "Hey Asha" for each command |
| nothing said for **2 minutes** | the session ends by itself (`SESSION_IDLE_SECONDS = 120`) |
| "start recording" (in a session no "Hey Asha" is needed) | recording starts and the session **pauses** — conversation in the room can never fire a command |
| "**Hey Asha, stop recording**" (still required) or the Stop button | recording stops and the session **resumes automatically** with a fresh 2 minutes |
| "Hey Asha, stop listening" *while recording* | the session ends; the **recording keeps going** |

**Commands about the recording itself** (added with the session; the browser carries them out, they are never fuzzy):

| You say | What happens |
|---|---|
| "**play recording**" (also "play the last recording", "play it back") | the saved-recording card opens and **plays the latest clip**. The microphone is **muted while it plays**, so the playback is never mistaken for commands; stop it with the player's own button |
| "**delete recording**" / "**remove recording**" (also "delete the recording", "discard recording") | a card asks **"Delete this recording?"** — say "**confirm**" to delete (same as the trash icon: the file and the visit's clip are removed) or "**cancel**" / tap *Keep it*; it closes by itself after 20 s |
| "**Hey Asha, cancel recording**" (while recording) | the recording **stops and is kept**, and the same "Delete this recording?" question appears. Because a misheard "stop recording" must never lose a conversation, nothing is deleted without the confirmation |
| "cancel recording" with nothing recording | Asha says "No recording is running." |

Checked on real audio: "Hey Asha, stop recording" was never mistaken for "cancel recording" (4 of 4), and a bare "cancel recording" during a recording is ignored (it needs "Hey Asha", like stop).

**What the doctor sees:** a small glass pill, bottom-right by default, with an animated wave, the text **"Asha is listening"**, the last thing heard, the **time left** (with a thin bar), the hint *"say stop listening"* and a **×** button. It can be **dragged anywhere** (mouse, touch, or arrow keys when focused) and **remembers its place**. During a recording it turns into **"Paused while recording — resumes after Hey Asha, stop recording"**. The header status reads "Listening: say a command".

**How it is built:** a flag `_session_on` plus `_session_paused` and a deadline in `wakeword.py`. While the session is on and not paused, the server uses the **command grammar** (instead of the tiny wake list) and treats every phrase as if the wake word had just been said. `start_recording` sets *paused*; `stop_recording` clears it and restarts the clock; `_publish_intent` restarts the clock; the idle check runs in the same loop that expires the wake window. The state sent to the browser has a `session` object (`on`, `paused`, `left`, `idle_total`); the page counts down locally from it. Buttons: `POST /api/wake/session/start` and `/stop`.

**Tested on real audio** (synthetic speech through the real Vosk model): start listening → "open corrections", "how many left", "who is waiting" with no "Hey Asha" → "start recording" → "show schedule" *during* the recording is ignored → "Hey Asha, stop recording" → commands work again → "stop listening" → commands are ignored again. One bug was found and fixed this way: "Hey Asha, start listening" said in one breath was matched to the nearest phrase on the tiny list, "start recording"; the `listening` phrases were added to that list.

**Honest limits:** in a session the second listening pass and the flexible matching are the same as before, so ordinary conversation near the microphone *outside a recording* could occasionally match a command (words like "tasks", "referrals", "summary" are in the list). That is why the session ends after two quiet minutes, pauses during recordings, and is always visible. "Confirm" and "cancel" only do something when a form or dialog is open (no screen listens for them otherwise). A stricter mode (exact phrases only while in a session) is a simple option if it is ever needed.

---

## 5. From text to meaning: `voice_commands.py`

This module is plain Python — **no listening, no model** — which makes it easy to test (tests: `tests/test_voice_commands.py`, 58 pass).

### 5a. The command table (`NAV`)
Each spoken phrase maps to an **intent**, a small dictionary the browser understands:

| You say | Intent |
|---|---|
| "show appointments / schedule / today / my patients / notes / referrals / tasks / history / analytics / active encounter", "go home", "go back" | `{action: "go", target: …}` |
| "next patient", "start next visit" | `{action: "next_patient"}` |
| "open patient number two" | `{action: "queue", position: 2}` |
| "show transcript / summary / clinical summary / SOAP note" | `{action: "ui", do: "tab", tab: …}` |
| "open suggested corrections", "show suggestions" | `{action: "ui", do: "suggestions"}` |
| "apply suggestion one … five", "skip suggestion one … five", "apply all corrections" | `{action: "ui", do: "apply" | "skip" | "apply_all", n}` |
| "confirm", "cancel" | `{action: "ui", do: "confirm" | "cancel"}` |
| "who is waiting", "how many patients are left", "read my queue", "what is the next appointment" | `{action: "ask", what: "waiting" | "left" | "queue" | "next"}` |
| "create a referral", "add a task" / "create a task" | `{action: "dialog", kind: "referral" | "task"}` |
| "show summary of Raman", "show history of Raman", "open Raman", "start visit with Raman", "create a referral for Raman", "add a task for Raman" | `{action: "patient", view: …, patients: [ids]}` |

### 5b. Patient names (the directory)
- The browser sends `POST /api/doctor/voice/directory` when the workspace opens and **every 2 minutes**. The server returns nothing sensitive; it builds, for **this doctor's patients only** (up to **60**, today's and the next days' patients first), the spoken forms: *first + last name*, *first name*, *last name*, and *"patient one zero zero zero zero three"* (the record number digit by digit, plus the last three digits when unique).
- `set_directory` merges them into the command grammar and the lookup index. **It takes effect from the next phrase.**
- **Only words the Vosk model knows are added** (`vosk_model_find_word`). A name the model has never heard **cannot be recognised** — a real limitation for unusual names; the workaround is the patient ID, "open patient number two", or the on-screen search.
- Two patients with the same name → **"Which patient?"**: the options appear on screen (and are read aloud); you can say a name, "the second one", "number two", or tap. The answer list is its own small grammar.
- The open patient is sent to the server with `POST /api/wake/context` (`useContextPatient`), so "create a referral" needs no name when a chart or visit is open.

### 5c. Flexible matching (added so you do not have to repeat yourself)
`lookup(index, text)` tries, in order:
1. **Exact** phrase (after dropping `[unk]`, extra spaces, and a leading "hey asha").
2. **Alias** (`ALIASES`): about 150 other ways of saying the same command, e.g. "open corrections", "how many left", "show who all is waiting", "call next patient". Aliases are added to the recogniser's list too, but only if the model knows all their words.
3. **Fuzzy match** (`_fuzzy`): filler words ("show", "open", "please", "the", "how", "many"…) are removed, words are reduced to a stem ("corrections" ≈ "correction"), a few synonyms are joined ("remaining" = "left"), and the phrase with the best overlap score (F1) wins if the score is **at least 0.6** and **clearly better (by 0.12)** than the best phrase with a *different meaning*. A tie does nothing. Question words are respected ("who…" never becomes "how many…"); "show me the patients" asks for a screen, not an answer.

**What the flexible matching is allowed to do — and not:**

| Allowed to be fuzzy | **Never** fuzzy (exact wording only) |
|---|---|
| go to a page, ask a question, start a referral/task dialog, next patient, switch a tab, open the corrections | **confirm, cancel, apply / skip a suggestion, apply all**; **anything that names a patient** ("open Raman", "start visit with…") |

Risky actions need the exact phrase, and **a patient is never guessed**. This was a deliberate safety decision.

### 5d. A patient's visits: history, the latest one, and one on a given day

| You say | What opens |
|---|---|
| "**open encounter history of Raman**" (also "show encounter history of…", "show visit history of…", "show encounters of…") | the patient's chart, scrolled to the **Encounter timeline** |
| "**show latest encounter of Raman**" (also "open latest…", "show last encounter of…", "…visit of…") | the **newest visit** of that patient (open or signed); Asha says its date |
| "**show encounter of Raman on 30 November**" (also "on November thirtieth", "on thirty November", "open encounter of…") | **the visit on that day**; Asha says "Showing the visit of Raman Sharma on 30 November" |
| "show encounter of Raman **today**" / "**yesterday**" | the visit of today / yesterday, if there is one |

All of them work with the **patient's name** (first, last or both) **or ID** ("…of patient one zero zero zero zero one"). If two patients fit the name, Asha asks which one.

**How the days work.** The page's directory call (`POST /api/doctor/voice/directory`, every 2 minutes) now also carries each patient's **two newest visits** that this doctor may open (their own, and other doctors' signed visits under the same rule as the chart), with the local day of each. For those days only, the server adds the phrases ("show encounter of raman on thirtieth november", four ways of saying the day) to the command list — capped at 3 000 phrases, today's patients first, so recognition stays fast (setting up the list takes about 10–25 ms).

**A safeguard that was found by testing.** A phrase list can only choose what is on it, so a day the patient has **no** visit on ("…on twentieth November") was forced onto the nearest phrase (30 November) and opened the wrong visit. Now, after a dated phrase is matched, the server **re-reads just "on <day>"** from the same audio against a list of *every* day of the year (about 65 ms), and if the day said is not one of the patient's visit days it opens nothing and says, for example: *"Raman Sharma has no visit on that day. The visits are on 12 November and 30 November."* (Checked on real audio: five dated phrases opened the right visit; the day without a visit gave that answer.)

**Limits to state:** only the two newest visits of each patient have a dated phrase (older ones: "open encounter history of …" and pick it on screen); a very unusual name that the voice model does not know cannot be said (use the patient's ID); and the "last two visits" reach is the same as the chart's (see document 05).

---

## 6. Recording by voice (and by button)

- **Start:** "Hey Asha, start recording" → `start_recording("voice", trim_from_frame=…)`. A WAV file is opened in `offline_recordings/<yyyymmdd-hhmmss-xxxxxx>.wav` (16 kHz, mono, 16-bit). Because of the 5-second ring, the file begins **just after the word "recording"** (+0.1 s), so the command is not in the audio. State → `recording`.
- **While recording** every frame is appended to the file. The microphone is also still being listened to with the *tiny* list, only for "Hey Asha" / "stop recording".
- **Stop:** "Hey Asha, stop recording" → the file is closed and **truncated just before the word "hey"** (−0.08 s), so the stop command is also not in the audio. The clip joins the list (`recordings`), the browser shows "Recording saved", plays it, and offers it to the open visit.
- **Buttons do the same:** `POST /api/wake/recording/start` / `stop` (the fallback links on the visit page).
- **Delete:** `DELETE /api/wake/recordings/{id}` (the trash icon); a recording still in progress cannot be deleted.
- **Silence warning:** if the microphone sends silence for 5 seconds the server logs "Check the browser microphone selection and the Windows input device level" and the state shows `input_silent`.

**Privacy fact:** while idle the audio is only held in memory (the 5-second ring), decoded and **discarded**. It is written to disk **only during a recording session**. Nothing leaves the laptop until the doctor presses "Prepare the note from this recording" (document 03).

---

## 7. From an intent to the screen (how "open this" actually happens)

### 7a. How the browser learns about it
The server stores the last intent in its state: `intent: {seq: 17, action: "go", target: "appointments", heard: "show appointments"}`. `seq` increases by one for every command. The state message goes out over the WebSocket. In `VoiceAssistant.tsx` an effect compares `intent.seq` with the last one it handled; **if it is new, it calls `onIntent(intent)` exactly once**. (The first state after connecting is only remembered, never replayed — so reloading the page never repeats an old command.)

### 7b. What the doctor's page does (`DoctorFrame.onIntent`)
| Intent | What happens |
|---|---|
| `go` | `navigate("/doctor/appointments")` etc. (the React router changes page), and Asha says "Showing your appointments". `back` = browser history back |
| `patient` / `view: chart` | `navigate("/doctor/patients/<id>")`, "Opening Raman" |
| `patient` / `view: history` | the chart opened at the history section |
| `patient` / `view: summary` | loads the chart, finds the latest visit with a note and opens that visit ("Showing the latest note of …"); "has no signed visit yet" if none |
| `patient` / `view: start_visit` | **`POST /api/doctor/encounters`** (the normal start-visit API — consent and check-in rules apply!), "Visit opened for …", opens the visit page. If the server refuses (e.g. no consent), Asha reads the server's message |
| `next_patient` / `queue` | `GET /api/doctor/today`, picks the patient in the room or the first checked-in one (or the Nth in the list), then opens or starts the visit as above; "No one is waiting right now" if none |
| `ask` | `GET /api/doctor/dashboard`, then the answer is **worked out from the doctor's own day** and **spoken and shown as a toast**: who is waiting (with minutes), how many are left (`appointments − completed`, and how many are waiting), the queue in order ("Now seeing … Next … Then …"), the next appointment and its time |
| `ui` | dispatched as a browser event `asha-ui`; **the page that owns the thing listens** (`useAshaUi`): the visit page switches tab or opens the suggested corrections; the correction panel applies/skips the Nth suggestion or applies all; the referral and task forms **confirm** (save) or **cancel** |
| `referral_draft`, `task_draft` | navigate to the Referrals/Tasks page with a **pre-filled form** (patient, specialty, urgency, reason or title in the address); Asha says "Check it, then say confirm." **Nothing is saved until you say "confirm"** (or click Save) |
| `say` | just spoken, e.g. "Open a patient first, or say the patient's name…" or "Cancelled." |

All of these use the **same normal API calls and permissions** as clicking. The voice assistant has **no special powers**: if a click would be refused, so is the voice command.

#### How "go back" knows where you were (it does not keep a list)

Nothing in the voice code remembers pages. "Go back" is just `{"action": "go", "target": "back"}`, and the page handles it with one line: `navigate(-1)` (`layout.tsx`, in `onIntent`). That is **React Router asking the browser to go one step back in its own history** — exactly what the browser's Back button does.

- Every time a page is opened (by a click, or by a command such as "show appointments"), the browser pushes an entry on a **history stack**. Going back pops the top entry and shows the one under it.
- Example: *Dashboard → "show appointments" → "go back"* returns to the **Dashboard**, because that is the entry beneath Appointments. Saying it again keeps stepping back (Appointments → chart → visit → …).
- Page changes done as a **replace** (redirects such as the sign-in page, or after a visit is discarded) add no entry, so "back" skips them.
- With nothing earlier in the tab (for example right after signing in) "back" does nothing; a reload keeps the history, a new tab starts a new one.
- **"Go home" does not use history**: it always opens the Dashboard (`/doctor`).

#### Scrolling the page: "scroll down", "keep scrolling" (`app/doctor/pageScroll.ts`)

| You say | What happens |
|---|---|
| "**scroll down**" (also "scroll", "page down", "scroll down a bit", "go down") | the page moves down **three quarters of the screen**, smoothly, so the last lines stay in view; say it again for the next part |
| "**scroll up**" (also "page up", "go up") | the same, upwards |
| "**keep scrolling**" (also "scroll slowly", "continue scrolling", "start scrolling", "auto scroll") | a **slow, steady scroll** at a reading pace (about **45 pixels a second**) that goes on by itself |
| "**stop scrolling**" (also "stop scroll", "pause scrolling") | the steady scroll stops |
| "scroll to the top" / "scroll to the bottom" (also "go to the bottom", "end of the page") | jumps there, smoothly |

The steady scroll **stops by itself** when: it reaches the end of the page (a small "End of the page" message), the doctor **touches the page** (mouse wheel, touch, a key, a click), any **other voice command** is given, the doctor goes to another page, or five minutes have passed. To stop it *by voice*, say "Hey Asha, stop scrolling" — or just "stop scrolling" during a listening session. If a pop-up panel is open (a form, a dialog), that panel is the one that scrolls, not the page behind it.

The commands go through the same server path as every other command (`action: "scroll"`), and the same flexible matching (so "scroll down please" or "scrolling slowly" work). The scrolling itself runs in the browser; it was checked in a real Chrome: 528 of 704 pixels for one "scroll down", 44 px/s for the steady scroll, and it stopped on a wheel touch, on the stop command, and at the end of the page.

#### The menu on the left: "close menu" / "open menu"

| You say | What happens |
|---|---|
| "**close menu**" (also "collapse menu", "collapse the menu", "hide menu", "close the sidebar") | the side menu folds to its narrow icon strip, giving the page more room |
| "**open menu**" (also "expand menu", "show menu", "open the sidebar", or just "menu") | the menu opens to full width again |

How it works: the server turns the phrase into `{"action": "menu", "do": "close" | "open"}`; the page sends it as a browser event (`asha-menu`) and the shared page shell (`mock/ui.tsx`, `Shell`) folds or unfolds the menu — exactly what the "Collapse menu" button does, including **remembering the choice** for the next visit. A bare "menu" opens it (the harmless direction); closing always needs "close", "hide" or "collapse". Checked on real speech (7 phrasings, with and without "Hey Asha"); the fold itself was type-checked, not yet watched in a browser.

**Also added:** stray filler words around a command are ignored — a leading "the", "um", "please" and a trailing "please", so "the stop listening" or "show appointments please" work. (This was found when a larger phrase list made the model hear "the stop listening".)

---

### 7c. A full worked example — "Hey Asha, show appointments"
| Time | Where | What happens |
|---|---|---|
| 0 ms | doctor | says "Hey Asha" |
| ~50 ms | browser | frames stream out over the WebSocket the whole time |
| ~350 ms | server | 0.3 s of silence → phrase ends → Vosk (tiny list) → "hey asha" (confidence ok) |
| ~370 ms | server | state `awake`, 10-s window; broadcast → the Siri-style overlay opens |
| (pause) | doctor | says "show appointments" |
| +0.3 s | server | phrase ends → recogniser created with the **command list** → "show appointments" |
| +15 ms | server | `_dispatch` → `lookup` → `{go, appointments}`; `_publish_intent` seq 18; state → listening |
| +20 ms | browser | state arrives; seq changed → `onIntent` |
| +30 ms | browser | `navigate("/doctor/appointments")` + "Showing your appointments" (toast + spoken) |

Typical result: the page changes about half a second after you stop speaking.

### 7d. A multi-step example — "Hey Asha, create a referral for Raman"
1. `lookup` → `{patient, view: referral, patients: [id]}`. One patient → `begin_dialog("referral", entry)`.
2. Server state gets a `dialog` object; the browser shows a card "New referral · Raman Sharma — To which specialty?" with the specialties as buttons, and **speaks the question**.
3. Doctor says "cardiology" (decoded with the dialog list) → next question "Routine or urgent?" → "urgent" → next "What is the reason?" — **free speech** (full vocabulary, no list): the words are collected and the answer is finished after a **2.2-second pause** (or the doctor types it).
4. The server publishes `referral_draft`; the browser opens the Referrals page with the new-referral form filled in, says "Check it, then say confirm."
5. "Hey Asha, **confirm**" → the form saves via the normal `POST /api/doctor/referrals` (permission and "patient on my list" rules apply). "Hey Asha, **cancel**" closes it.
6. Time limits: 20 s per spoken question, 45 s for the free-text step, 15 s for "which patient?". Everything can be answered by tapping or typing instead (`POST /api/wake/dialog/answer`, `/dialog/cancel`, `/api/wake/clarify`).

---

## 8. What the doctor sees and hears

- **Header pill / "ambient" indicator** (from `onStatusChange`): "Asha is getting ready" → `Listening for "Hey Asha"` → "Listening for command" → "Recording"; or "Microphone blocked", "Waiting for microphone", "Asha offline", "Asha unavailable".
- **Overlay** (Siri-style): four layered coloured waves on a canvas, driven by the **live microphone level** (the 50 ms `meter` messages). Heading "Hey Asha" / "Recording" with a timer; the line "Heard "…"" shows the last recognised words (so the doctor can see what Asha understood — and that it was **not** exactly what was said, when it fails); a countdown bar for the 10-second window; **"Stop and save"** while recording; after stopping, "Recording saved" with a player and Download.
- **Voice help** (the wave icon in the top bar): the list of things to say, grouped: Record, Move around, Patients and visits, Inside a visit, Ask Asha, Create.
- **Spoken answers** use the browser's own text-to-speech (`speechSynthesis`), choosing an English (India) female voice when one is installed (names such as Neerja, Heera, Aria, Zira, "natural"), else any English voice.
- **There is no spoken greeting after "Hey Asha"** any more; the overlay opening is the acknowledgement (reason in section 10).

---

## 9. Where each limit comes from (for "why did it not understand?")

| Symptom | Likely cause | Where to look |
|---|---|---|
| The log says `Heard ''` | the phrase was only `[unk]` (not on the list, or too noisy/quiet) or the mic was muted while Asha spoke | `wakeword.py`, section 10 |
| It heard something close but did nothing | fuzzy score < 0.6, or a tie between two meanings | `voice_commands._fuzzy` |
| A patient name is never recognised | the name's words are not in the Vosk vocabulary, so they are left out of the list | `_entry_forms`, `_has_word` |
| "Which patient?" appears | two patients fit the same words (by design) | `clarify_grammar` |
| Nothing happens after "Hey Asha" for 10 s | the window expired (it re-arms with another "Hey Asha") | `COMMAND_WINDOW_SECONDS` |
| "Microphone blocked" | the browser permission, or the Windows input device | browser site settings |
| "Asha offline" | the backend is not running or `/api/health` fails | backend log |
| "Asha unavailable" | the Vosk model failed to load (missing folder, no internet for the first download) | `ensure_model`, backend log |
| It reacts to speech nearby | the wake-word confidence is deliberately low (0.25); a more distinctive wake word or a noise gate would help | `MIN_WAKE_CONFIDENCE` |

**Log lines to read** (`backend` terminal): `Heard '…' (decoded in N ms)` (every phrase), `Wake word heard`, `Heard again without the phrase list: '…'` (second pass), `Voice command: {…}` (the intent), `Start command heard`, `Recording started/saved`, `Voice directory: N patients, M phrases`, `Ignoring 'stop recording' without 'Hey Asha'`.

---

## 10. The fix for "I have to say it twice"

**Symptom:** after "Hey Asha" the assistant said "Yes, how can I help?" and the next command was ignored (`Heard ''`); it only worked the second time.

**Cause:** while the browser speaks, it **mutes the microphone** (it sends silence) so the assistant does not hear itself. The spoken greeting plus the speech engine's start-up delay lasted several seconds, and **anything said during that time was thrown away**.

**Fix (in this version):**
1. The spoken greeting was **removed** — the animation is the answer, so there is no dead time.
2. The mute is **capped at 6 seconds** and ends **0.2 s** after speech finishes (it used to be 0.35 s).
3. A **second listening pass** was added on the server (section 3): if the strict list gives no usable command, the same audio is decoded again without the list and matched flexibly.
4. The flexible matching now keeps question words and "show" words apart, and ignores time words like "today".

**Still true:** when Asha *answers aloud* (for example reading the queue), the microphone is muted until she finishes, so wait for her to stop before the next "Hey Asha".

### 10b. "She answered twice": Asha must never act on her own voice

**Symptom:** after "how many patients are left" Asha answered, and a few seconds later answered again (with the on-screen message and tick).

**What was found (by testing, not guessing):**
1. **Her own words can be a command.** "You have 3 patients left today, 1 of them waiting" was heard back by the voice model as *"three patients left today"* — which is the question "how many patients are left". So her answer could trigger the same answer again. (Checked on real speech: her answer sentences were fed to the model and this one triggered the command.)
2. **A real bug in the muting.** When a new answer starts, the speech engine cancels the old one, and the old one then reports "finished" *while the new one is still speaking*. The old code unmuted the microphone 200 ms after that report — in the middle of the new answer — so she heard herself.
3. **Two open tabs** would each stream the microphone and each speak the answer (one in the background, one in front).

**Fixes (all in the page, `frontend/src`):**
- `speechMute.ts` — the muting rules in one tested place: muted **from the moment she is asked to speak** (not when the sound starts), the **newest** answer owns the muting (a cancelled one can no longer unmute), a **450 ms tail** after she stops, never longer than 6 s, and muted while a saved recording plays.
- `speechEcho.ts` — a command that is **mostly her own last sentence** (at least two meaningful words, at least 75 % of them hers) heard within 1.5 s of her speaking is **ignored**. A single shared word is not enough, so a quick real follow-up such as "show my patients" still works. 15 sentence pairs were tested.
- `voiceTabs.ts` — tabs tell each other which one is in front (`BroadcastChannel`). A tab **behind another tab** neither streams the microphone nor answers. A lone tab in the background keeps working, so a recording is never cut.

**Limits to state:** the guard compares words, so if the microphone mangles her sentence beyond recognition it may still pass, and a real question that repeats her wording within 1.5 s of her finishing would be ignored (ask again). Headphones remove the problem completely. This was checked with unit tests and a real-speech replay, not yet with a real microphone and speakers in a room.

---

## 11. Likely questions, with short answers

**"Which model is it?"** Vosk, a Kaldi-based offline speech recogniser, with the small English-India model (about 55 MB). It runs on the laptop's CPU inside the backend. No cloud service is used for voice commands.

**"Is it listening all the time? Is it recording me?"** The browser streams microphone audio to the local backend while the page is open, but the backend only keeps the last 5 seconds in memory and discards them; it saves audio to disk only **during a recording session** started by "Hey Asha, start recording" or the button. Nothing leaves the laptop until the doctor presses the button to process a saved clip.

**"How does it understand 'open this' — is it AI?"** It is deliberately **not** a general AI. The recogniser picks from a list of known phrases; plain code maps the phrase to one of a few actions; the page performs that action with the same calls a click would use. This makes it fast, predictable and safe.

**"What if it hears wrongly — can it do something dangerous?"** Risky commands (confirm, cancel, apply or skip a correction) accept only the **exact** phrase; **patients are never guessed from partial words**; anything that changes data goes through the normal screen with the normal permissions, and forms like a referral wait for "confirm". Recordings need "Hey Asha" for both start and stop. And all of it is audited like a click (the usual audit entries).

**"Why do I sometimes have to say a command twice?"** The recogniser is small and sensitive to accent and room noise. The fixes in section 10 cover the common causes. When it still misses, the "Heard '…'" line on screen shows what it understood; sending those lines lets us add that wording.

**"Can it open any patient by name?"** Any of **this doctor's** patients (up to 60), if the name's words are in the model's vocabulary. Otherwise use the patient's ID digits, "open patient number N", or the search box.

**"Does it work offline?"** The voice part: yes. The rest of the application needs the Azure services.

**"What languages?"** English (India) model; other accents work to varying degrees. A different model can be selected with `ASHA_VOICE_MODEL`.

**"How accurate is it?"** In controlled tests with synthetic speech all tested commands (exact, partial and alternative wording) worked on the first try. Real-room accuracy depends on microphone, accent and noise; we have not measured a percentage, so do not quote one.

**"Can another person's voice trigger it?"** Yes — there is **no speaker verification** in this version (an earlier experiment with a voice lock exists in the repository history, but the code is not part of this system). Anyone in the room saying "Hey Asha" can issue a command; commands only reach the signed-in doctor's session and obey that doctor's permissions.

**"What does 'Hey Asha' do if two doctors are in the same room?"** Each laptop listens to its own microphone and acts only for its own signed-in doctor.

---

## 12. Where to look in the code (cheat sheet)

| You want to show | Open |
|---|---|
| the recogniser, the phrase lists, the state machine | `backend/app/wakeword.py` (`GRAMMAR`, `_grammar_now`, `_segment`, `_finish_phrase`, `_handle_tokens`) |
| second listening pass | `wakeword.py::_free_command` |
| the commands, aliases, flexible matching | `backend/app/voice_commands.py` (`NAV`, `ALIASES`, `lookup`, `_fuzzy`) |
| referral/task dialogs, "which patient?" | `wakeword.py` (`begin_dialog`, `_answer_dialog`, `_dispatch`), `voice_commands.py` (`dialog_grammar`, `clarify_grammar`) |
| the WebSocket and routes | `backend/app/main.py` (`wake_state_stream`, `/api/wake/*`) |
| the microphone code and the overlay | `frontend/src/VoiceAssistant.tsx` |
| what each intent does on screen | `frontend/src/app/doctor/layout.tsx` (`onIntent`, `answer`, `openPatient`, `useAshaUi`, `COMMANDS`) |
| screens that react to confirm / apply / tabs | `visit.tsx`, `noteEdit.tsx`, `referrals.tsx`, `tasks.tsx` |
| the patient directory sent to the assistant | `backend/app/webapp/doctor.py` (`voice_directory`) |
| tests | `tests/test_wakeword.py`, `tests/test_voice_commands.py` |

**Next documents** (proposed): `08` the model and fine-tuning story (training rounds, scores, Azure ML deployment), `09` the demo script with the full list of likely questions.
