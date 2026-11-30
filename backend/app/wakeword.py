"""Local voice control for the browser recorder.

Everything runs on this machine; no audio leaves the device.

    browser mic (16 kHz PCM frames over WebSocket)
        ├──► recording writer (only while a session is active) -> offline_recordings/<id>.wav
        └──► energy VAD ──► Vosk recognizer locked to a tiny command grammar ──► command state machine

Why this design is fast and strict
  * The recognizer is a streaming Vosk model restricted to a grammar of exactly the control phrases
    ("hey asha", "start recording", "stop recording"; everything else is ``[unk]``). It is loaded
    once when the server starts and kept in memory, so there is no per-command model load.
  * A phrase is decoded as soon as the speaker pauses for ``END_SILENCE_SECONDS`` (~0.3 s), not after
    a slow full-sentence transcription, so commands react in a few hundred milliseconds.
  * Commands are gated: "start recording" only works after "Hey Asha" (the assistant is awake), and
    "stop recording" only works together with "Hey Asha".
  * Vosk gives word timings, so the saved WAV starts right after "start recording" and ends right
    before "Hey Asha, stop recording": the control phrases are not part of the recording.
"""

from __future__ import annotations

import collections
import json
import logging
import os
import queue
import re
import secrets
import threading
import time
import urllib.request
import wave
import zipfile
from dataclasses import dataclass
from datetime import datetime
from pathlib import Path
from typing import Any, Callable

import numpy as np

from . import voice_commands

logger = logging.getLogger("ambient_demo.wakeword")

SAMPLE_RATE = 16000
FRAME_SAMPLES = 512
FRAME_SECONDS = FRAME_SAMPLES / SAMPLE_RATE
COMMAND_WINDOW_SECONDS = 10.0      # how long Asha waits for "start recording" after "Hey Asha"
STOP_WINDOW_SECONDS = 8.0          # "Hey Asha ... stop recording" may be said as two phrases
MAX_LISTED_RECORDINGS = 200
SILENCE_LEVEL = 0.003
SILENCE_WARNING_SECONDS = 5.0
END_SILENCE_SECONDS = 0.30         # pause that closes a phrase and triggers decoding
MAX_PHRASE_SECONDS = 12.0          # force a decode during long speech
MIN_SPEECH_FRAMES = 3              # ignore clicks shorter than ~100 ms
SESSION_IDLE_SECONDS = 120.0       # a listening session ends by itself after this long without a command
CLARIFY_SECONDS = 15.0             # how long Asha waits for the answer to "which patient?"
JOIN_GAP_SECONDS = 2.0             # "start" ... "recording" said as two phrases are joined if this close
PRE_ROLL_FRAMES = 10               # audio fed to the recognizer before the detected onset
RING_FRAMES = 160                  # ~5 s of recent audio kept for exact start trimming
START_TRIM_SECONDS = 0.10          # drop this much after "recording" so its tail is not saved
STOP_TRIM_SECONDS = 0.08           # cut this much before "hey" so its onset is not saved
MIN_CONFIDENCE = 0.45
MIN_WAKE_CONFIDENCE = 0.25         # "Hey Asha" is decoded from a short phrase among near neighbours (asia, ashe ...), so its confidence is naturally lower
SESSION_ID_PATTERN = re.compile(r"^\d{8}-\d{6}-[a-f0-9]{6}$")

MODEL_NAME = os.getenv("ASHA_VOICE_MODEL", "vosk-model-small-en-in-0.4")
MODEL_ROOT = Path(os.getenv("ASHA_MODEL_DIR", Path(__file__).resolve().parents[2] / "models"))
MODEL_URL = f"https://alphacephei.com/vosk/models/{MODEL_NAME}.zip"

HEY_WORDS = ("hey", "hay", "hi", "hello", "okay")
# "Asha" is easily heard as a near neighbour (especially with an accent).
ASHA_WORDS = ("asha", "asia", "ashe", "ash", "asher")  # all present in the en-in model vocabulary
RECORD_WORDS = {"recording", "record"}
GRAMMAR = json.dumps(
    [f"{hey} {asha}" for hey in HEY_WORDS for asha in ASHA_WORDS]
    + ["start recording", "stop recording", "cancel recording", "discard recording"]
    + [f"hey {asha} {verb} recording" for asha in ASHA_WORDS for verb in ("start", "stop", "cancel", "discard")]
    # "Hey Asha, start listening" / "stop listening" in one breath: without these the closest phrase on the list ("start recording") would win
    + [f"hey {asha} {verb} listening" for asha in ASHA_WORDS for verb in ("start", "keep", "continue", "stop", "pause")]
    + ["[unk]"]
)


@dataclass(frozen=True)
class Token:
    word: str
    start: int   # absolute frame index (across the whole service lifetime)
    end: int
    conf: float = 1.0


def tokens_from_result(result: dict[str, Any], offset_frame: int) -> list[Token]:
    """Words of a Vosk final result with absolute frame positions ([unk] filler is dropped)."""
    tokens: list[Token] = []
    for item in result.get("result") or []:
        word = str(item.get("word", "")).lower()
        if not word or word == "[unk]":
            continue
        tokens.append(
            Token(
                word,
                offset_frame + int(float(item.get("start", 0.0)) * SAMPLE_RATE),
                offset_frame + int(float(item.get("end", 0.0)) * SAMPLE_RATE),
                float(item.get("conf", 1.0)),
            )
        )
    return tokens


def find_wake(tokens: list[Token]) -> int:
    """Index of the 'asha' token in the first "<hey> asha" (or -1)."""
    for i in range(1, len(tokens)):
        if (
            tokens[i].word in ASHA_WORDS
            and tokens[i - 1].word in HEY_WORDS
            and min(tokens[i].conf, tokens[i - 1].conf) >= MIN_WAKE_CONFIDENCE
        ):
            return i
    return -1


def find_command(tokens: list[Token], verb: str, after: int = 0) -> int:
    """Index of the 'recording' token in "<verb> recording" at or after ``after`` (or -1)."""
    for i in range(max(1, after), len(tokens)):
        if (
            tokens[i].word in RECORD_WORDS
            and tokens[i - 1].word == verb
            and min(tokens[i].conf, tokens[i - 1].conf) >= MIN_CONFIDENCE
        ):
            return i
    return -1


def ensure_model(path: Path | None = None) -> Path:
    """Return the local Vosk model folder, downloading it once if it is not on disk yet."""
    target = path or MODEL_ROOT / MODEL_NAME
    if (target / "am").is_dir():
        return target
    target.parent.mkdir(parents=True, exist_ok=True)
    archive = target.parent / f"{MODEL_NAME}.zip"
    logger.info("Downloading the voice model once (%s) ...", MODEL_URL)
    urllib.request.urlretrieve(MODEL_URL, archive)
    with zipfile.ZipFile(archive) as bundle:
        bundle.extractall(target.parent)
    archive.unlink(missing_ok=True)
    if not (target / "am").is_dir():
        raise RuntimeError(f"The voice model was not found in {target} after download.")
    return target


class WakeWordService:
    """Voice-controlled recorder. Every recording is one WAV file in ``recordings_dir``."""

    def __init__(self, recordings_dir: Path):
        self._recordings_dir = Path(recordings_dir)
        self._carry: list[Token] | None = None     # a phrase that ended with "start"/"stop", waiting for "recording"
        # Two small vocabularies, so "Hey Asha" is always recognised from the same tiny list that has always worked:
        #   GRAMMAR            wake word, start / stop recording (used whenever the assistant is asleep or recording)
        #   _command_grammar   the commands and patient names (used only for the few seconds after "Hey Asha")
        self._command_grammar: str | None = None
        self._clarify_grammar: str | None = None
        self._dialog: dict[str, Any] | None = None             # a referral or task being created by voice, one question at a time
        self._context_patient: str | None = None               # the patient whose chart or visit is open on screen
        self._seg_audio: list[bytes] = []
        self._seg_command = False      # this phrase was decoded with the command vocabulary
        self._tokens_now: list[Token] = []   # the words of the phrase being acted on (with their positions)
        self._index: dict[str, dict[str, Any]] = {}
        self._directory: dict[str, dict[str, Any]] = {}
        self._clarify: dict[str, Any] | None = None
        self._session_on = False            # "Hey Asha, start listening": commands need no "Hey Asha" until "stop listening", a quiet spell, or a recording starts
        self._session_paused = False        # a recording is running: the session waits and resumes when it stops
        self._session_until = 0.0
        self._intent_seq = 0
        self._last_intent: dict[str, Any] | None = None
        self._lock = threading.RLock()
        self._listeners: list[Callable[[dict[str, Any]], None]] = []
        self._audio_queue: queue.Queue[bytes] = queue.Queue(maxsize=512)
        self._stop = threading.Event()
        self._model: Any = None
        self._vosk: Any = None
        self._worker: threading.Thread | None = None
        self._writer: wave.Wave_write | None = None
        self._session_id: str | None = None
        self._session_started_at: str | None = None
        self._session_started_mono = 0.0
        self._session_start_frame = 0
        self._total_frames = 0
        self._state = "listening"
        self._armed_until = 0.0
        self._stop_cut: int | None = None      # frame where a pending "Hey Asha" began (while recording)
        self._stop_cut_until = 0.0
        self._level = 0.0
        self._noise = 0.002
        self._speech_rms = 0.05
        self._last_audio_at = 0.0
        self._quiet_since: float | None = None
        self._input_silent = False
        self._last_command: str | None = None
        self._heard = ""
        self._heard_at = 0.0
        self._available = False
        self._loading = False
        self._error: str | None = None
        self._last_event = "starting"
        self._recordings = self._load_recordings()
        # phrase segmentation state (audio worker thread only)
        self._ring: collections.deque[tuple[int, bytes]] = collections.deque(maxlen=RING_FRAMES)
        self._recognizer: Any = None
        self._in_speech = False
        self._seg_offset = 0
        self._seg_frames = 0
        self._seg_speech_frames = 0
        self._seg_silence = 0

    # ── lifecycle ────────────────────────────────────────────────────

    def start(self) -> None:
        if self._worker is not None:
            return
        self._loading = True
        self._emit("loading")
        try:
            import vosk

            vosk.SetLogLevel(-1)
            self._vosk = vosk
            self._model = vosk.Model(str(ensure_model()))   # loaded once, kept for the process lifetime
            self._recognizer = self._new_recognizer()
            self._warm_up()
            self._recordings_dir.mkdir(parents=True, exist_ok=True)
            self._stop.clear()
            self._worker = threading.Thread(target=self._process_audio, name="asha-voice-input", daemon=True)
            self._worker.start()
            with self._lock:
                self._available = True
                self._loading = False
                self._error = None
                self._state = "listening"
            self._emit("ready")
            logger.info("Voice control is ready (%s, local only)", MODEL_NAME)
        except Exception as exc:
            logger.exception("Could not start voice control")
            with self._lock:
                self._available = False
                self._loading = False
                self._error = str(exc)
                self._state = "unavailable"
            self._emit("unavailable")

    def _new_recognizer(self) -> Any:
        return self._recognizer_for(self._grammar_now())

    def _grammar_now(self) -> str | None:
        with self._lock:
            if self._dialog is not None:
                return self._dialog["grammar"]               # None = free speech (the reason, the task text)
            if self._clarify is not None and self._clarify_grammar:
                return self._clarify_grammar
            awake = (self._state == "awake" and time.monotonic() <= self._armed_until) or (self._session_on and not self._session_paused)
            return self._command_grammar if (awake and self._command_grammar and self._writer is None) else GRAMMAR

    def _waiting_for_command(self) -> bool:
        with self._lock:
            window = (self._state == "awake" and time.monotonic() <= self._armed_until) or (self._session_on and not self._session_paused)
            return window and self._writer is None and self._dialog is None and self._clarify is None and bool(self._command_grammar)

    def _recognizer_for(self, grammar: str | None) -> Any:
        recognizer = self._vosk.KaldiRecognizer(self._model, SAMPLE_RATE, grammar) if grammar else self._vosk.KaldiRecognizer(self._model, SAMPLE_RATE)
        recognizer.SetWords(True)
        return recognizer

    def _warm_up(self) -> None:
        """Run one dummy decode so the first real command is not slower than the rest."""
        silence = bytes(FRAME_SAMPLES * 2)
        for _ in range(8):
            self._recognizer.AcceptWaveform(silence)
        self._recognizer.FinalResult()

    def shutdown(self) -> None:
        self._stop.set()
        if self._writer is not None:
            self.stop_recording("shutdown")
        if self._worker is not None:
            self._worker.join(timeout=3)
        self._worker = None
        with self._lock:
            self._available = False

    def add_listener(self, listener: Callable[[dict[str, Any]], None]) -> None:
        self._listeners.append(listener)

    def remove_listener(self, listener: Callable[[dict[str, Any]], None]) -> None:
        if listener in self._listeners:
            self._listeners.remove(listener)

    # ── state for the browser ────────────────────────────────────────

    def snapshot(self) -> dict[str, Any]:
        with self._lock:
            now = time.monotonic()
            elapsed = now - self._session_started_mono if self._writer is not None else 0.0
            armed_left = max(0.0, self._armed_until - now) if self._state == "awake" else 0.0
            return {
                "type": "state",
                "available": self._available,
                "loading": self._loading,
                "state": self._state,
                "wake_word": "Hey Asha",
                "current": (
                    {"session_id": self._session_id, "started_at": self._session_started_at}
                    if self._session_id else None
                ),
                "elapsed": round(elapsed, 1),
                "armed_seconds": round(armed_left, 1),
                "stop_armed": self._writer is not None and self._stop_cut is not None and now <= self._stop_cut_until,
                "level": round(self._level, 3),
                "audio_connected": now - self._last_audio_at < 3.0,
                "input_silent": self._input_silent,
                "last_command": self._last_command,
                "heard": self._heard,
                "heard_age": round(now - self._heard_at, 1) if self._heard_at else None,
                "intent": self._last_intent,
                "session": {"on": self._session_on, "paused": self._session_on and self._session_paused, "idle_total": SESSION_IDLE_SECONDS,
                            "left": round(max(0.0, self._session_until - now), 1) if (self._session_on and not self._session_paused) else (SESSION_IDLE_SECONDS if self._session_on else 0.0)},
                "clarify": self._clarify_public(),
                "dialog": self._dialog_public(),
                "recordings": list(self._recordings),
                "error": self._error,
                "event": self._last_event,
            }

    def health(self) -> dict[str, Any]:
        state = self.snapshot()
        return {"available": state["available"], "state": state["state"], "error": state["error"]}

    # ── recording ────────────────────────────────────────────────────

    def start_recording(self, source: str = "button", trim_from_frame: int | None = None) -> bool:
        """Open a new WAV. With ``trim_from_frame`` the file begins at that absolute frame
        (taken from the recent-audio ring) so the spoken "start recording" is left out."""
        with self._lock:
            if not self._available:
                raise RuntimeError("Voice recording is not available.")
            if self._writer is not None:
                return False
            self._recordings_dir.mkdir(parents=True, exist_ok=True)
            started = datetime.now().astimezone()
            session_id = started.strftime("%Y%m%d-%H%M%S-") + secrets.token_hex(3)
            writer = wave.open(str(self._path_for(session_id)), "wb")
            writer.setnchannels(1)
            writer.setsampwidth(2)
            writer.setframerate(SAMPLE_RATE)
            first_frame = self._total_frames
            if trim_from_frame is not None:
                for frame_start, frame_bytes in self._ring:
                    if frame_start >= trim_from_frame:
                        if first_frame == self._total_frames:
                            first_frame = frame_start
                        writer.writeframesraw(frame_bytes)
            self._writer = writer
            if self._session_on:
                self._session_paused = True          # the conversation is being recorded: no commands until it stops
            self._session_id = session_id
            self._session_started_at = started.isoformat(timespec="seconds")
            self._session_started_mono = time.monotonic()
            self._session_start_frame = first_frame
            self._armed_until = 0.0
            self._stop_cut = None
            self._state = "recording"
        self._emit(f"recording_started:{source}")
        logger.info("Recording started (%s)", source)
        return True

    def stop_recording(self, source: str = "button", cut_at_frame: int | None = None) -> dict[str, Any] | None:
        with self._lock:
            if self._writer is None or self._session_id is None:
                return None
            session_id = self._session_id
            started_at = self._session_started_at
            self._writer.close()
            self._writer = None
            self._session_id = None
            self._session_started_at = None
            self._state = "listening"
            self._armed_until = 0.0
            self._stop_cut = None
            if self._session_on and self._session_paused:        # listening resumes with a fresh quiet-time allowance
                self._session_paused = False
                self._session_until = time.monotonic() + SESSION_IDLE_SECONDS
            path = self._path_for(session_id)
            if cut_at_frame is not None:
                _truncate_wav(path, max(0, cut_at_frame - self._session_start_frame))
            duration = round(_wav_duration(path), 1)
            entry = self._entry(session_id, started_at, duration)
            self._recordings.insert(0, entry)
            del self._recordings[MAX_LISTED_RECORDINGS:]
        self._emit(f"recording_saved:{source}")
        logger.info("Recording saved: %s (%.1fs)", session_id, duration)
        return entry

    def audio_path(self, session_id: str) -> Path | None:
        if not SESSION_ID_PATTERN.fullmatch(session_id):
            return None
        path = self._path_for(session_id)
        return path if path.is_file() else None

    def delete_recording(self, session_id: str) -> bool:
        """Remove one saved microphone recording (the file and its place in the list)."""
        if not SESSION_ID_PATTERN.fullmatch(session_id):
            return False
        with self._lock:
            if self._state == "recording" and self._session_id == session_id:
                return False
            before = len(self._recordings)
            self._recordings = [r for r in self._recordings if r["session_id"] != session_id]
            found = len(self._recordings) != before
        path = self._path_for(session_id)
        try:
            if path.is_file():
                path.unlink()
                found = True
        except OSError:
            logger.warning("Could not remove recording %s", path.name)
            return False
        if found:
            self._emit("recording_deleted")
        return found

    # ── audio input (called from the WebSocket handler) ──────────────

    def accept_audio(self, frame: bytes) -> None:
        if len(frame) != FRAME_SAMPLES * 2:
            raise ValueError(f"Audio frames must contain exactly {FRAME_SAMPLES} PCM samples.")
        with self._lock:
            self._last_audio_at = time.monotonic()
        try:
            self._audio_queue.put_nowait(frame)
        except queue.Full:
            try:
                self._audio_queue.get_nowait()
                self._audio_queue.put_nowait(frame)
            except queue.Empty:
                pass

    # ── audio worker: frames -> recording file + phrase decoding ─────

    def _process_audio(self) -> None:
        while not self._stop.is_set():
            try:
                frame = self._audio_queue.get(timeout=0.1)
            except queue.Empty:
                self._expire_wake_window()
                continue
            try:
                self._process_frame(frame)
            except Exception:
                logger.exception("Voice processing failed for one audio frame")

    def _process_frame(self, frame: bytes) -> None:
        pcm = np.frombuffer(frame, dtype=np.int16)
        audio = pcm.astype(np.float32) / 32768
        peak = float(np.abs(pcm.astype(np.int32)).max()) / 32768
        rms = float(np.sqrt(np.mean(audio * audio)))
        with self._lock:
            self._level = max(peak, self._level * 0.82)
            start_frame = self._total_frames
            self._total_frames += pcm.size
            self._ring.append((start_frame, frame))
            if self._writer is not None:
                self._writer.writeframesraw(frame)
        self._track_silence(peak)
        self._segment(frame, rms, start_frame)
        self._expire_wake_window()

    def _segment(self, frame: bytes, rms: float, start_frame: int) -> None:
        is_speech = rms > max(0.008, self._noise * 3.0)
        if not self._in_speech:
            if not is_speech:
                self._noise = 0.97 * self._noise + 0.03 * rms
                return
            self._in_speech = True
            # A fresh recognizer per phrase (~0.3 ms) keeps its word timings relative to this phrase.
            self._seg_command = self._waiting_for_command()
            self._recognizer = self._new_recognizer()
            preroll = list(self._ring)[-(PRE_ROLL_FRAMES + 1):-1]
            self._seg_offset = preroll[0][0] if preroll else start_frame
            self._seg_frames = 0
            self._seg_speech_frames = 0
            self._seg_silence = 0
            self._seg_audio = []
            for _, pre_bytes in preroll:
                self._feed(pre_bytes)
        self._feed(frame)
        if is_speech:
            self._seg_speech_frames += 1
            self._seg_silence = 0
            self._speech_rms = 0.98 * self._speech_rms + 0.02 * rms
        else:
            self._seg_silence += 1
        if (
            self._seg_silence * FRAME_SECONDS >= END_SILENCE_SECONDS
            or self._seg_frames * FRAME_SECONDS >= MAX_PHRASE_SECONDS
        ):
            self._finish_phrase()

    def _feed(self, frame: bytes) -> None:
        self._seg_frames += 1
        self._seg_audio.append(frame)
        # Quiet microphones recognise poorly: bring the speech level to a usable range.
        self._recognizer.AcceptWaveform(self._gain(frame))

    def _finish_phrase(self) -> None:
        self._in_speech = False
        started = time.monotonic()
        result = json.loads(self._recognizer.FinalResult())
        if self._seg_speech_frames < MIN_SPEECH_FRAMES:
            return
        logger.info("Heard %r (decoded in %.0f ms)", result.get("text", ""), (time.monotonic() - started) * 1000)
        tokens = tokens_from_result(result, self._seg_offset)
        if self._seg_command and self._free_command(tokens):
            return
        # "start" / "stop" and "recording" can fall into two phrases when the speaker pauses between them: join them.
        carry, self._carry = self._carry, None
        if carry and tokens and tokens[0].word in RECORD_WORDS and 0 <= tokens[0].start - carry[-1].end <= JOIN_GAP_SECONDS * SAMPLE_RATE:
            tokens = carry + tokens
        if tokens and tokens[-1].word in ("start", "stop"):
            self._carry = tokens
        wake = find_wake(tokens)
        if wake >= 0 and self._writer is None and self._command_grammar and find_command(tokens, "start", after=wake + 1) < 0:
            spoken_after = len(self._seg_audio) * FRAME_SAMPLES - (tokens[wake].end - self._seg_offset)
            if spoken_after > 0.45 * SAMPLE_RATE:                      # "Hey Asha show appointments" in one breath: decode what follows with the command vocabulary
                self._handle_tokens(tokens[: wake + 1])
                self._redecode_command(tokens[wake].end - self._seg_offset)
                return
        self._handle_tokens(tokens)

    def _free_command(self, tokens: list[Token]) -> bool:
        """After "Hey Asha" the strict phrase list is used first. When it gave nothing usable (a partial phrase, another wording, a word it was not
        listening for), decode the same audio again without the list and let the flexible matching decide. True when a command was found and carried out."""
        text = " ".join(t.word for t in tokens)
        if find_wake(tokens) >= 0 or find_command(tokens, "start") >= 0 or voice_commands.lookup(self._index, text) is not None:
            return False                          # a phrase with "Hey Asha" is handled by the wake-word path (which reads what follows it)
        free = self._free_text()
        if free is None:
            return False
        logger.info("Heard again without the phrase list: %r", free)
        words = free.split()
        while len(words) >= 2 and words[0] in HEY_WORDS and words[1] in ASHA_WORDS:       # "hey asha show appointments" said in one go
            words = words[2:]
        free = " ".join(words)
        if not free or voice_commands.lookup(self._index, free) is None:
            return False
        with self._lock:
            self._heard, self._heard_at = free, time.monotonic()
        self._emit("heard")
        self._dispatch(free)
        return True

    def _free_text(self) -> str | None:
        """The phrase just heard, decoded again with no phrase list (None when that is not possible)."""
        return self._decode_again(None, 0)

    def _read_day(self, from_sample: int) -> str | None:
        """Only what follows an absolute sample position ("on twentieth november"), decoded with the list of every day of the year: short, so quick."""
        return self._decode_again(voice_commands.date_grammar(), max(0, (from_sample - self._seg_offset) // FRAME_SAMPLES - 4))

    def _decode_again(self, grammar: str | None, first_frame: int) -> str | None:
        if not self._seg_audio or self._vosk is None:
            return None
        frames = self._seg_audio[first_frame:]
        try:
            recognizer = self._recognizer_for(grammar)
            for frame in frames:
                recognizer.AcceptWaveform(self._gain(frame))
            return json.loads(recognizer.FinalResult()).get("text", "").replace("[unk]", " ").strip()
        except Exception:
            logger.exception("Second listening pass failed")
            return None

    def _day_is_right(self, visits: dict[str, dict[str, str]]) -> bool:
        """A day is only ever matched to the days a patient really has a visit on, so a day without a visit would be forced onto the nearest one. The words are
        therefore read again against every day of the year: when a different day was said, nothing is opened (the doctor is told which days exist instead)."""
        tokens = self._tokens_now
        starts = [t.start for t in tokens if t.word == "on"]
        if not starts:
            return True                                                  # "today" / "yesterday": no day to compare
        free = self._read_day(starts[-1])                                  # only "on thirtieth november" is read again, against every day of the year
        heard = voice_commands.heard_day(free) if free else None
        if heard is None:
            return True                                                  # nothing to compare ("today", "yesterday") or no second reading
        logger.info("Day said: %s", heard)
        return any((int(v["date"][5:7]), int(v["date"][8:10])) == heard for v in visits.values() if v.get("date"))

    def _gain(self, frame: bytes) -> bytes:
        gain = min(8.0, max(1.0, 0.06 / max(self._speech_rms, 1e-4)))
        if gain <= 1.05:
            return frame
        samples = np.frombuffer(frame, dtype=np.int16).astype(np.float32) * gain
        return np.clip(samples, -32768, 32767).astype(np.int16).tobytes()

    def _redecode_command(self, from_sample: int) -> None:
        recognizer = self._recognizer_for(self._command_grammar or GRAMMAR)
        first = max(0, from_sample // FRAME_SAMPLES - 1)
        for frame in self._seg_audio[first:]:
            recognizer.AcceptWaveform(self._gain(frame))
        text = json.loads(recognizer.FinalResult()).get("text", "").replace("[unk]", "").strip()
        logger.info("Heard after the wake word: %r", text)
        if text:
            with self._lock:
                self._heard, self._heard_at = f"hey asha {text}", time.monotonic()
            self._dispatch(text)

    # ── command state machine ────────────────────────────────────────

    def _handle_tokens(self, tokens: list[Token]) -> None:
        """Act on one decoded phrase. Tokens carry absolute frame positions."""
        if not tokens:
            return
        self._tokens_now = tokens
        with self._lock:
            self._heard = " ".join(token.word for token in tokens)
            self._heard_at = time.monotonic()
        self._emit("heard")

        now = time.monotonic()
        with self._lock:
            recording = self._writer is not None
            awake = (self._state == "awake" and now <= self._armed_until) or (self._session_on and not self._session_paused and not recording)
            pending_cut = self._stop_cut if now <= self._stop_cut_until else None

        if not recording and (self._answer_dialog(tokens) or self._answer_clarification(tokens)):
            return
        wake = find_wake(tokens)
        if recording:
            stop = find_command(tokens, "stop")
            cancel = max(find_command(tokens, "cancel"), find_command(tokens, "discard"))
            end = stop if stop >= 0 else cancel
            if end >= 0:
                if 0 <= wake < end:
                    cut = tokens[wake - 1].start
                elif pending_cut is not None:
                    cut = pending_cut
                else:
                    logger.info("Ignoring 'stop recording' without 'Hey Asha'")
                    return
                self._set_command("stop")
                logger.info("Stop command heard" if stop >= 0 else "Cancel command heard")
                entry = self.stop_recording("voice", cut_at_frame=max(0, cut - int(STOP_TRIM_SECONDS * SAMPLE_RATE)))
                if stop < 0 and entry is not None:       # "cancel recording": the clip is kept until the doctor confirms deleting it, so a misheard word never loses a conversation
                    self._publish_intent({"action": "recording", "do": "delete", "session_id": entry["session_id"], "heard": "cancel recording"})
            elif wake >= 0:
                rest = voice_commands.lookup(self._index, " ".join(t.word for t in tokens[wake + 1:])) if len(tokens) > wake + 1 else None
                if rest is not None and rest.get("action") == "session":          # "Hey Asha, stop listening" while recording: the recording goes on
                    if rest["do"] == "on":
                        self.start_session("voice")
                    else:
                        self.stop_session("voice")
                    return
                with self._lock:
                    self._stop_cut = tokens[wake - 1].start
                    self._stop_cut_until = now + STOP_WINDOW_SECONDS
                self._set_command("wake")
                self._emit("stop_armed")
            return

        if wake >= 0:
            self._set_command("wake")
            logger.info("Wake word heard")
            with self._lock:
                self._state = "awake"
                self._armed_until = now + COMMAND_WINDOW_SECONDS
            self._emit("wake_detected")
            start = find_command(tokens, "start", after=wake + 1)
            if start >= 0:
                self._begin_voice_recording(tokens[start])
            elif len(tokens) > wake + 1:
                self._dispatch(" ".join(t.word for t in tokens[wake + 1:]))
            return

        if awake:
            start = find_command(tokens, "start")
            if start >= 0:
                self._begin_voice_recording(tokens[start])
            else:
                self._dispatch(" ".join(t.word for t in tokens))

    # ── spoken navigation ("show appointments", "show summary of Raman") ─

    def _has_word(self, word: str) -> bool:
        try:
            return self._model is not None and self._model.vosk_model_find_word(word) != -1
        except Exception:
            return False

    def set_directory(self, entries: list[dict[str, Any]]) -> None:
        """The doctor's patients (id, name, first, last, mrn, detail), so their names and numbers can be said. Takes effect from the next phrase."""
        grammar, index = voice_commands.build_directory(entries, self._has_word)
        with self._lock:
            self._directory = {e["id"]: e for e in entries[: voice_commands.MAX_PATIENTS]}
            self._index = index
            self._command_grammar = grammar
        logger.info("Voice directory: %d patients, %d phrases", len(self._directory), len(index))

    def _dispatch(self, text: str) -> None:
        meaning = voice_commands.lookup(self._index, text)
        if meaning is None:
            return
        if meaning["action"] == "recording" and meaning["do"] == "cancel":
            self._publish_intent({"action": "say", "text": "No recording is running.", "heard": text})
            return
        if meaning["action"] == "session":
            if meaning["do"] == "on":
                self.start_session("voice")
            else:
                self.stop_session("voice")
            return
        if meaning["action"] not in ("patient", "dialog"):
            self._publish_intent({**meaning, "heard": text})
            return
        if meaning["action"] == "dialog":
            self.begin_dialog(meaning["kind"], None)
            return
        options = [self._directory[i] for i in meaning["patients"] if i in self._directory]
        visits = meaning.get("visits") or {}                 # a visit on a given day, per patient
        if visits and not self._day_is_right({pid: v for pid, v in visits.items() if pid in self._directory}):
            days = sorted({v["when"] for pid, v in self._all_visits(options).items()} if options else set())
            names = options[0]["name"] if len(options) == 1 else "These patients"
            self._publish_intent({"action": "say", "text": f"{names} has no visit on that day." + (f" The visits are on {' and '.join(days)}." if days else ""), "heard": text})
            return
        if len(options) == 1:
            self._patient_chosen(meaning["view"], options[0], text, visits.get(options[0]["id"]))
        elif len(options) > 1:
            grammar, answers = voice_commands.clarify_grammar(options, self._has_word)
            with self._lock:
                self._clarify = {"view": meaning["view"], "options": options, "answers": answers, "visits": visits, "until": time.monotonic() + CLARIFY_SECONDS}
                self._clarify_grammar = grammar
            self._emit("clarify")

    def _all_visits(self, options: list[dict[str, Any]]) -> dict[str, dict[str, str]]:
        """Every visit day the assistant knows of for these patients (so the doctor can be told which days exist)."""
        out: dict[str, dict[str, str]] = {}
        for o in options:
            for v in o.get("visits") or []:
                out[v["id"]] = {"when": voice_commands._pretty_day(v["date"])}
        return out

    def _answer_clarification(self, tokens: list[Token]) -> bool:
        with self._lock:
            pending = self._clarify
        if pending is None:
            return False
        text = " ".join(t.word for t in tokens)
        if text not in pending["answers"]:
            return False
        choice = pending["answers"][text]
        self._end_clarification()
        if choice is not None:
            chosen = pending["options"][choice]
            self._patient_chosen(pending["view"], chosen, text, (pending.get("visits") or {}).get(chosen["id"]))
        else:
            self._publish_intent({"action": "go", "target": "stay", "heard": text})
        return True

    def _patient_chosen(self, view: str, entry: dict[str, Any], heard: str, visit: dict[str, str] | None = None) -> None:
        if view in ("referral", "task"):
            self.begin_dialog(view, entry)
        else:
            extra = {"visit_id": visit["id"], "when": visit["when"]} if visit else {}
            self._publish_intent({"action": "patient", "view": view, "patient_id": entry["id"], "label": entry["name"], "heard": heard, **extra})

    # ── creating a referral or a task by voice ───────────────────────

    def set_context(self, patient_id: str | None) -> None:
        with self._lock:
            self._context_patient = patient_id

    def begin_dialog(self, kind: str, entry: dict[str, Any] | None) -> None:
        """Start asking: a referral goes patient -> specialty -> urgency -> reason; a task goes (patient) -> its text."""
        entry = entry or (self._directory.get(self._context_patient or "") if self._context_patient else None)
        if kind == "referral" and entry is None:
            self._publish_intent({"action": "say", "text": "Open a patient first, or say the patient's name, for example: create a referral for Raman."})
            return
        step = "specialty" if kind == "referral" else "title"
        with self._lock:
            self._dialog = {"kind": kind, "patient": entry, "data": {}, "buf": [], "last_speech": 0.0}
        self._dialog_step(step)

    def _dialog_step(self, step: str) -> None:
        grammar, answers = voice_commands.dialog_grammar(step, self._has_word)
        with self._lock:
            d = self._dialog
            if d is None:
                return
            d.update(step=step, grammar=grammar, answers=answers, buf=[], last_speech=0.0, until=time.monotonic() + (45.0 if grammar is None else 20.0))
        self._emit("dialog")

    def _dialog_public(self) -> dict[str, Any] | None:
        d = self._dialog
        if d is None:
            return None
        options = sorted({v for v in d["answers"].values() if v != "__cancel__"}) if d["step"] == "specialty" else (["Routine", "Urgent"] if d["step"] == "urgency" else [])
        return {"kind": d["kind"], "step": d["step"], "prompt": voice_commands.PROMPTS[d["step"]], "patient": d["patient"]["name"] if d["patient"] else None,
                "data": dict(d["data"]), "options": options, "heard": " ".join(d["buf"]), "left": round(max(0.0, d["until"] - time.monotonic()), 1)}

    def _answer_dialog(self, tokens: list[Token]) -> bool:
        with self._lock:
            d = self._dialog
        if d is None:
            return False
        text = " ".join(t.word for t in tokens)
        if d["grammar"] is None:                                           # free speech: collect it, finish after a pause
            if text in ("cancel", "never mind") and not d["buf"]:
                self.dialog_cancel()
                return True
            with self._lock:
                d["buf"].append(text)
                d["last_speech"] = time.monotonic()
                d["until"] = max(d["until"], time.monotonic() + 10.0)
            self._emit("dialog")
            return True
        value = d["answers"].get(text)
        if value is None:
            return False
        self._dialog_answered(value)
        return True

    def _dialog_answered(self, value: str) -> None:
        with self._lock:
            d = self._dialog
        if d is None:
            return
        if value == "__cancel__":
            self.dialog_cancel()
        elif d["step"] == "specialty":
            d["data"]["specialty"] = value
            self._dialog_step("urgency")
        elif d["step"] == "urgency":
            d["data"]["urgency"] = value
            self._dialog_step("reason")

    def dialog_answer(self, text: str) -> None:
        """An answer tapped or typed on screen instead of spoken."""
        with self._lock:
            d = self._dialog
        if d is None:
            return
        text = text.strip()
        if d["grammar"] is None:
            if text:
                d["buf"] = [text]
                self._finish_dialog()
            return
        key = text.lower()
        value = d["answers"].get(key) or next((v for v in d["answers"].values() if v.lower() == key and v != "__cancel__"), None)
        if value:
            self._dialog_answered(value)

    def dialog_cancel(self) -> None:
        with self._lock:
            had = self._dialog is not None
            self._dialog = None
        if had:
            self._emit("dialog_cancelled")
            self._publish_intent({"action": "say", "text": "Cancelled."})

    def _finish_dialog(self) -> None:
        with self._lock:
            d, self._dialog = self._dialog, None
        if d is None:
            return
        text = " ".join(d["buf"]).strip()
        text = text[:1].upper() + text[1:]
        if d["kind"] == "referral":
            self._publish_intent({"action": "referral_draft", "patient_id": d["patient"]["id"], "label": d["patient"]["name"], "specialty": d["data"].get("specialty"), "urgency": d["data"].get("urgency", "routine"), "reason": text})
        else:
            self._publish_intent({"action": "task_draft", "title": text, "patient_id": d["patient"]["id"] if d["patient"] else None, "label": d["patient"]["name"] if d["patient"] else None})

    def _end_clarification(self) -> None:
        with self._lock:
            self._clarify = None
            self._clarify_grammar = None

    def _clarify_public(self) -> dict[str, Any] | None:
        c = self._clarify
        if c is None:
            return None
        return {"view": c["view"], "left": round(max(0.0, c["until"] - time.monotonic()), 1),
                "options": [{"id": o["id"], "name": o["name"], "detail": o.get("detail", "")} for o in c["options"]]}

    def _publish_intent(self, intent: dict[str, Any]) -> None:
        with self._lock:
            self._intent_seq += 1
            self._last_intent = {"seq": self._intent_seq, **intent}
            if self._state == "awake":                  # the command was understood: the turn is over, the next one starts with "Hey Asha" (unless a session is on)
                self._state, self._armed_until = "listening", 0.0
            if self._session_on and not self._session_paused:
                self._session_until = time.monotonic() + SESSION_IDLE_SECONDS
        logger.info("Voice command: %s", {k: v for k, v in intent.items() if k != "heard"})
        self._emit("intent")

    # ── the listening session ("Hey Asha, start listening" ... "stop listening") ─────

    def start_session(self, source: str = "voice") -> bool:
        with self._lock:
            if not self._available:
                return False
            self._session_on = True
            self._session_paused = self._writer is not None
            self._session_until = time.monotonic() + SESSION_IDLE_SECONDS
            if self._state == "awake":                  # the wake word did its job
                self._state, self._armed_until = "listening", 0.0
        logger.info("Listening session started (%s)", source)
        self._emit(f"session_started:{source}")
        return True

    def stop_session(self, source: str = "voice") -> bool:
        with self._lock:
            was = self._session_on
            self._session_on = self._session_paused = False
            self._session_until = 0.0
            if self._state == "awake":
                self._state, self._armed_until = "listening", 0.0
        if was:
            logger.info("Listening session stopped (%s)", source)
            self._emit(f"session_stopped:{source}")
        return was

    def choose_option(self, patient_id: str) -> None:
        """The doctor tapped one of the options instead of saying it."""
        with self._lock:
            pending = self._clarify
        if pending is None:
            return
        for o in pending["options"]:
            if o["id"] == patient_id:
                self._end_clarification()
                visit = (pending.get("visits") or {}).get(o["id"])
                extra = {"visit_id": visit["id"], "when": visit["when"]} if visit else {}
                self._publish_intent({"action": "patient", "view": pending["view"], "patient_id": o["id"], "label": o["name"], "heard": "tapped", **extra})
                return

    def _begin_voice_recording(self, last_word: Token) -> None:
        self._set_command("start")
        logger.info("Start command heard")
        self.start_recording("voice", trim_from_frame=last_word.end + int(START_TRIM_SECONDS * SAMPLE_RATE))

    def _set_command(self, command: str) -> None:
        with self._lock:
            self._last_command = command

    # ── helpers ──────────────────────────────────────────────────────

    def _track_silence(self, peak: float) -> None:
        now = time.monotonic()
        if peak >= SILENCE_LEVEL:
            self._quiet_since = None
            if self._input_silent:
                self._input_silent = False
                logger.info("Microphone input is active again")
            return
        if self._quiet_since is None:
            self._quiet_since = now
        elif not self._input_silent and now - self._quiet_since >= SILENCE_WARNING_SECONDS:
            self._input_silent = True
            logger.warning(
                "Microphone input has been silent for %.0fs. Check the browser microphone "
                "selection and the Windows input device level.",
                SILENCE_WARNING_SECONDS,
            )

    def _expire_wake_window(self) -> None:
        with self._lock:
            d = self._dialog
            timed_out = d is not None and time.monotonic() > d["until"]
            done_talking = d is not None and d["grammar"] is None and bool(d["buf"]) and time.monotonic() - d["last_speech"] > 2.2
        if done_talking:
            self._finish_dialog()
        elif timed_out:
            with self._lock:
                self._dialog = None
            self._emit("dialog_expired")
        with self._lock:
            lapsed = self._clarify is not None and time.monotonic() > self._clarify["until"]
        if lapsed:
            self._end_clarification()
            self._emit("clarify_expired")
        with self._lock:
            expired = self._state == "awake" and time.monotonic() > self._armed_until
            if expired:
                self._state = "listening"
        if expired:
            self._emit("wake_window_expired")
        with self._lock:                                 # a quiet spell ends the session (not while a recording, a question or a dialog is open)
            idle = (self._session_on and not self._session_paused and self._dialog is None and self._clarify is None and self._writer is None
                    and time.monotonic() > self._session_until)
            if idle:
                self._session_on = False
                self._session_until = 0.0
        if idle:
            logger.info("Listening session ended after a quiet spell")
            self._emit("session_expired")

    def _path_for(self, session_id: str) -> Path:
        return self._recordings_dir / f"{session_id}.wav"

    def _entry(self, session_id: str, started_at: str | None, duration_s: float) -> dict[str, Any]:
        return {
            "session_id": session_id,
            "started_at": started_at,
            "duration_s": duration_s,
            "audio_url": f"/api/wake/recordings/{session_id}/audio",
        }

    def _emit(self, event: str) -> None:
        with self._lock:
            self._last_event = event
        state = self.snapshot()
        for listener in tuple(self._listeners):
            try:
                listener(state)
            except Exception:
                logger.exception("Voice state listener failed")

    def _load_recordings(self) -> list[dict[str, Any]]:
        entries: list[dict[str, Any]] = []
        if not self._recordings_dir.is_dir():
            return entries
        for path in self._recordings_dir.glob("*.wav"):
            session_id = path.stem
            if not SESSION_ID_PATTERN.fullmatch(session_id):
                continue
            try:
                duration = round(_wav_duration(path), 1)
                started = datetime.strptime(session_id[:15], "%Y%m%d-%H%M%S").astimezone()
            except (OSError, EOFError, wave.Error, ValueError):
                logger.warning("Skipping unreadable recording %s", path.name)
                continue
            entries.append(self._entry(session_id, started.isoformat(timespec="seconds"), duration))
        entries.sort(key=lambda item: item["session_id"], reverse=True)
        return entries[:MAX_LISTED_RECORDINGS]


def _wav_duration(path: Path) -> float:
    with wave.open(str(path), "rb") as reader:
        rate = reader.getframerate() or SAMPLE_RATE
        return reader.getnframes() / rate


def _truncate_wav(path: Path, keep_frames: int) -> None:
    """Cut a mono 16-bit WAV to ``keep_frames`` samples in place (no rewrite of the audio)."""
    with wave.open(str(path), "rb") as reader:
        keep = min(keep_frames, reader.getnframes())
        width = reader.getsampwidth() * reader.getnchannels()
    data_bytes = keep * width
    with open(path, "r+b") as handle:
        handle.truncate(44 + data_bytes)       # the stdlib writer emits a canonical 44-byte header
        handle.seek(4)
        handle.write((36 + data_bytes).to_bytes(4, "little"))
        handle.seek(40)
        handle.write(data_bytes.to_bytes(4, "little"))
