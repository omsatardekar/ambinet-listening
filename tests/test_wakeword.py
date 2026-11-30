import json
import wave

from backend.app.wakeword import (
    FRAME_SAMPLES,
    SAMPLE_RATE,
    START_TRIM_SECONDS,
    STOP_TRIM_SECONDS,
    Token,
    WakeWordService,
    find_command,
    find_wake,
    tokens_from_result,
)

F = FRAME_SAMPLES


def _tokens(*items):
    """(word, start_frame_index, end_frame_index) in units of audio frames."""
    return [Token(word, start * F, end * F) for word, start, end in items]


def _service(tmp_path):
    service = WakeWordService(tmp_path / "offline_recordings")
    service._available = True
    return service


def _feed_frames(service, count):
    frame = bytes(F * 2)
    for _ in range(count):
        start = service._total_frames
        service._total_frames += F
        service._ring.append((start, frame))
        if service._writer is not None:
            service._writer.writeframesraw(frame)


def _wav_frames(service):
    saved = service.snapshot()["recordings"][0]
    with wave.open(str(service.audio_path(saved["session_id"])), "rb") as audio:
        assert (audio.getnchannels(), audio.getsampwidth(), audio.getframerate()) == (1, 2, SAMPLE_RATE)
        return audio.getnframes()


def test_tokens_skip_unknown_filler_and_use_absolute_frames():
    result = {"result": [
        {"word": "[unk]", "start": 0.0, "end": 0.1, "conf": 1.0},
        {"word": "hey", "start": 0.5, "end": 0.7, "conf": 0.9},
        {"word": "asha", "start": 0.7, "end": 1.0, "conf": 1.0},
    ]}
    tokens = tokens_from_result(result, offset_frame=1000)
    assert [t.word for t in tokens] == ["hey", "asha"]
    assert tokens[0].start == 1000 + 8000
    assert find_wake(tokens) == 1


def test_wake_needs_hey_and_enough_confidence():
    assert find_wake(_tokens(("asha", 0, 1))) == -1
    assert find_wake(_tokens(("hey", 0, 1), ("asha", 1, 2))) == 1
    weak = [Token("hey", 0, 1, 0.9), Token("asha", 1, 2, 0.2)]
    assert find_wake(weak) == -1


def test_commands_need_the_verb_directly_before_recording():
    tokens = _tokens(("start", 0, 1), ("recording", 1, 2), ("stop", 3, 4), ("recording", 4, 5))
    assert find_command(tokens, "start") == 1
    assert find_command(tokens, "stop") == 3
    assert find_command(_tokens(("recording", 0, 1), ("start", 1, 2)), "start") == -1


def test_start_recording_without_hey_asha_is_ignored(tmp_path):
    service = _service(tmp_path)
    service._handle_tokens(_tokens(("start", 0, 1), ("recording", 1, 2)))
    assert service.snapshot()["state"] == "listening"


def test_hey_asha_wakes_and_then_start_recording_starts(tmp_path):
    service = _service(tmp_path)
    service._handle_tokens(_tokens(("hey", 0, 1), ("asha", 1, 2)))
    assert service.snapshot()["state"] == "awake"
    service._handle_tokens(_tokens(("start", 10, 11), ("recording", 11, 12)))
    assert service.snapshot()["state"] == "recording"


def test_hey_asha_start_recording_in_one_breath(tmp_path):
    service = _service(tmp_path)
    service._handle_tokens(_tokens(("hey", 0, 1), ("asha", 1, 2), ("start", 3, 4), ("recording", 4, 5)))
    assert service.snapshot()["state"] == "recording"


def test_wake_window_expiry_requires_hey_asha_again(tmp_path):
    service = _service(tmp_path)
    service._handle_tokens(_tokens(("hey", 0, 1), ("asha", 1, 2)))
    service._armed_until = 0.0
    service._handle_tokens(_tokens(("start", 10, 11), ("recording", 11, 12)))
    assert service.snapshot()["state"] != "recording"


def test_saved_wav_starts_after_the_start_phrase(tmp_path):
    service = _service(tmp_path)
    _feed_frames(service, 20)
    # "start recording" ended at frame 10; the file must begin after the trim margin.
    service._handle_tokens(_tokens(("hey", 2, 4), ("asha", 4, 6), ("start", 7, 9), ("recording", 9, 10)))
    _feed_frames(service, 6)
    service._stop_cut = None
    service.stop_recording("button")
    first = 10 * F + int(START_TRIM_SECONDS * SAMPLE_RATE)
    first = -(-first // F)  # first whole frame at or after the trim point
    assert _wav_frames(service) == (26 - first) * F


def test_stop_needs_hey_asha_and_cuts_before_it(tmp_path):
    service = _service(tmp_path)
    service._handle_tokens(_tokens(("hey", 0, 1), ("asha", 1, 2), ("start", 2, 3), ("recording", 3, 4)))
    start_at = service._session_start_frame
    _feed_frames(service, 30)

    # "stop recording" alone must not stop the recording
    service._handle_tokens(_tokens(("stop", 40, 41), ("recording", 41, 42)))
    assert service.snapshot()["state"] == "recording"

    # "Hey Asha, stop recording": hey begins at frame 20
    service._handle_tokens(_tokens(("hey", 20, 21), ("asha", 21, 22), ("stop", 23, 24), ("recording", 24, 25)))
    assert service.snapshot()["state"] == "listening"
    cut = 20 * F - int(STOP_TRIM_SECONDS * SAMPLE_RATE)
    assert _wav_frames(service) == cut - start_at


def test_hey_asha_and_stop_recording_as_two_phrases(tmp_path):
    service = _service(tmp_path)
    service._handle_tokens(_tokens(("hey", 0, 1), ("asha", 1, 2), ("start", 2, 3), ("recording", 3, 4)))
    start_at = service._session_start_frame
    _feed_frames(service, 30)

    service._handle_tokens(_tokens(("hey", 20, 21), ("asha", 21, 22)))
    assert service.snapshot()["state"] == "recording"
    assert service.snapshot()["stop_armed"]
    service._handle_tokens(_tokens(("stop", 30, 31), ("recording", 31, 32)))

    assert service.snapshot()["state"] == "listening"
    assert _wav_frames(service) == 20 * F - int(STOP_TRIM_SECONDS * SAMPLE_RATE) - start_at


def test_button_start_and_stop_keep_all_audio(tmp_path):
    service = _service(tmp_path)
    assert service.start_recording("button")
    _feed_frames(service, 8)
    service.stop_recording("button")
    assert _wav_frames(service) == 8 * F


# ------------------------------------------------------------------ the listening session ("Hey Asha, start listening")
def _session_service(tmp_path):
    service = _service(tmp_path)
    service.set_directory([])
    return service


def _say(service, *words):
    service._handle_tokens(_tokens(*[(w, 10 + 2 * i, 11 + 2 * i) for i, w in enumerate(words)]))


def test_hey_asha_start_listening_then_commands_need_no_wake_word(tmp_path):
    service = _session_service(tmp_path)
    _say(service, "show", "appointments")                                # asleep: ignored
    assert service.snapshot()["intent"] is None
    _say(service, "hey", "asha", "start", "listening")
    snap = service.snapshot()
    assert snap["session"]["on"] and snap["state"] == "listening"
    _say(service, "show", "appointments")                                # no "Hey Asha" needed any more
    assert service.snapshot()["intent"]["target"] == "appointments"
    _say(service, "show", "my", "patients")                              # and again, and again
    assert service.snapshot()["intent"]["target"] == "patients"
    assert service.snapshot()["session"]["on"]


def test_stop_listening_ends_the_session_with_or_without_hey_asha(tmp_path):
    service = _session_service(tmp_path)
    service.start_session()
    _say(service, "stop", "listening")
    assert not service.snapshot()["session"]["on"]
    service.start_session()
    _say(service, "hey", "asha", "stop", "listening")
    assert not service.snapshot()["session"]["on"]
    _say(service, "show", "appointments")                                # asleep again
    assert service.snapshot()["intent"] is None


def test_session_pauses_while_recording_and_resumes_after_hey_asha_stop_recording(tmp_path):
    service = _session_service(tmp_path)
    service.start_session()
    _say(service, "start", "recording")                                  # allowed in a session: all commands work
    snap = service.snapshot()
    assert snap["state"] == "recording" and snap["session"]["on"] and snap["session"]["paused"]
    _feed_frames(service, 10)
    _say(service, "show", "appointments")                                # conversation: no command fires
    assert service.snapshot()["intent"] is None
    _say(service, "stop", "recording")                                   # stop still needs "Hey Asha"
    assert service.snapshot()["state"] == "recording"
    service._handle_tokens(_tokens(("hey", 20, 21), ("asha", 21, 22), ("stop", 23, 24), ("recording", 24, 25)))
    snap = service.snapshot()
    assert snap["state"] == "listening" and snap["session"]["on"] and not snap["session"]["paused"]
    assert snap["session"]["left"] > 100                                 # a fresh quiet-time allowance
    _say(service, "show", "my", "patients")
    assert service.snapshot()["intent"]["target"] == "patients"


def test_the_stop_button_also_resumes_the_session(tmp_path):
    service = _session_service(tmp_path)
    service.start_session()
    assert service.start_recording("button")
    assert service.snapshot()["session"]["paused"]
    _feed_frames(service, 4)
    service.stop_recording("button")
    assert service.snapshot()["session"]["on"] and not service.snapshot()["session"]["paused"]


def test_a_quiet_spell_ends_the_session_but_a_recording_never_does(tmp_path):
    service = _session_service(tmp_path)
    service.start_session()
    service._session_until = 0.0
    service._expire_wake_window()
    assert not service.snapshot()["session"]["on"]

    service.start_session()
    service.start_recording("button")
    service._session_until = 0.0                                         # long recording, nobody speaks a command
    service._expire_wake_window()
    assert service.snapshot()["session"]["on"] and service.snapshot()["session"]["paused"]


def test_every_command_gives_a_fresh_quiet_time(tmp_path):
    service = _session_service(tmp_path)
    service.start_session()
    service._session_until = 1.0                                         # almost used up (monotonic clock is far past this, so set a near value)
    import time as _t
    service._session_until = _t.monotonic() + 5
    _say(service, "show", "appointments")
    assert service.snapshot()["session"]["left"] > 100


def test_the_session_starts_from_the_button_and_the_window_after_hey_asha_still_works(tmp_path):
    service = _session_service(tmp_path)
    assert service.start_session("button")
    assert service.stop_session("button")
    _say(service, "hey", "asha")                                         # unchanged behaviour: one command per wake word
    _say(service, "show", "appointments")
    assert service.snapshot()["intent"]["target"] == "appointments"
    assert service.snapshot()["state"] == "listening"
    _say(service, "show", "my", "patients")
    assert service.snapshot()["intent"]["target"] == "appointments"      # second one ignored: no session


def test_grammar_in_a_session_is_the_command_list(tmp_path):
    service = _session_service(tmp_path)
    assert service._grammar_now() != service._command_grammar
    service.start_session()
    assert service._grammar_now() == service._command_grammar
    service.start_recording("button")
    assert service._grammar_now() != service._command_grammar           # recording uses the tiny list again


def test_the_idle_phrase_list_knows_the_listening_phrases(tmp_path):
    from backend.app.wakeword import GRAMMAR
    phrases = set(json.loads(GRAMMAR))
    assert "hey asha start listening" in phrases and "hey asha stop listening" in phrases
    assert "hey asha start recording" in phrases           # the neighbour it must not be confused with


def test_hey_asha_stop_listening_while_recording_keeps_recording(tmp_path):
    service = _session_service(tmp_path)
    service.start_session()
    _say(service, "start", "recording")
    _feed_frames(service, 6)
    _say(service, "hey", "asha", "stop", "listening")
    snap = service.snapshot()
    assert snap["state"] == "recording" and not snap["session"]["on"]      # the session ended, the recording did not
    service._handle_tokens(_tokens(("hey", 20, 21), ("asha", 21, 22), ("stop", 23, 24), ("recording", 24, 25)))
    assert service.snapshot()["state"] == "listening"


# ------------------------------------------------------------------ play / delete / cancel recording
def test_cancel_recording_stops_and_offers_to_delete_but_keeps_the_clip(tmp_path):
    service = _session_service(tmp_path)
    service.start_session()
    service.start_recording("button")
    session_id = service.snapshot()["current"]["session_id"]
    _feed_frames(service, 12)
    _say(service, "cancel", "recording")                                  # without "Hey Asha": ignored, still recording
    assert service.snapshot()["state"] == "recording"
    service._handle_tokens(_tokens(("hey", 20, 21), ("asha", 21, 22), ("cancel", 23, 24), ("recording", 24, 25)))
    snap = service.snapshot()
    assert snap["state"] == "listening" and snap["session"]["on"] and not snap["session"]["paused"]
    assert snap["intent"]["action"] == "recording" and snap["intent"]["do"] == "delete" and snap["intent"]["session_id"] == session_id
    assert service.audio_path(session_id) is not None                      # nothing is deleted until the doctor confirms


def test_cancel_recording_works_as_two_phrases(tmp_path):
    service = _session_service(tmp_path)
    service.start_recording("button")
    _feed_frames(service, 12)
    service._handle_tokens(_tokens(("hey", 20, 21), ("asha", 21, 22)))
    service._handle_tokens(_tokens(("discard", 30, 31), ("recording", 31, 32)))
    assert service.snapshot()["state"] == "listening" and service.snapshot()["intent"]["do"] == "delete"


def test_stop_recording_never_asks_to_delete(tmp_path):
    service = _session_service(tmp_path)
    service.start_recording("button")
    _feed_frames(service, 12)
    service._handle_tokens(_tokens(("hey", 20, 21), ("asha", 21, 22), ("stop", 23, 24), ("recording", 24, 25)))
    assert service.snapshot()["state"] == "listening" and service.snapshot()["intent"] is None


def test_play_and_delete_commands_reach_the_page_in_a_session(tmp_path):
    service = _session_service(tmp_path)
    service.start_session()
    _say(service, "play", "recording")
    assert service.snapshot()["intent"]["action"] == "recording" and service.snapshot()["intent"]["do"] == "play"
    _say(service, "remove", "recording")
    assert service.snapshot()["intent"]["do"] == "delete"


def test_cancel_recording_when_nothing_is_recording_just_says_so(tmp_path):
    service = _session_service(tmp_path)
    service.start_session()
    _say(service, "cancel", "recording")
    assert service.snapshot()["intent"]["action"] == "say" and "No recording" in service.snapshot()["intent"]["text"]


def test_a_dated_visit_reaches_the_page_with_its_id_and_day(tmp_path):
    service = _service(tmp_path)
    service._has_word = lambda w: True                                    # every word is known to the recogniser
    service.set_directory([{"id": "a", "name": "Priya Raman", "first": "Priya", "last": "Raman", "mrn": "PAT-100003", "detail": "",
                            "visits": [{"id": "va1", "date": "2026-11-30"}]}])
    service.start_session()
    _say(service, "show", "encounter", "of", "raman", "on", "thirtieth", "november")
    intent = service.snapshot()["intent"]
    assert intent["action"] == "patient" and intent["view"] == "visit" and intent["visit_id"] == "va1" and intent["when"] == "30 November" and intent["patient_id"] == "a"
    _say(service, "show", "latest", "encounter", "of", "raman")
    intent = service.snapshot()["intent"]
    assert intent["view"] == "latest" and "visit_id" not in intent


def _dated_service(tmp_path):
    service = _service(tmp_path)
    service._has_word = lambda w: True
    service.set_directory([{"id": "a", "name": "Priya Raman", "first": "Priya", "last": "Raman", "mrn": "PAT-100003", "detail": "",
                            "visits": [{"id": "va1", "date": "2026-11-30"}, {"id": "va2", "date": "2026-11-12"}]}])
    service.start_session()
    return service


def test_a_day_without_a_visit_is_not_forced_onto_the_nearest_day(tmp_path):
    service = _dated_service(tmp_path)
    service._read_day = lambda _from: "on twenty november"                                    # the second reading heard another day
    _say(service, "show", "encounter", "of", "raman", "on", "thirtieth", "november")      # what the phrase list forced it to
    intent = service.snapshot()["intent"]
    assert intent["action"] == "say" and "no visit on that day" in intent["text"] and "30 November" in intent["text"] and "12 November" in intent["text"]


def test_the_right_day_opens_the_visit(tmp_path):
    service = _dated_service(tmp_path)
    service._read_day = lambda _from: "on thirty november"
    _say(service, "show", "encounter", "of", "raman", "on", "thirtieth", "november")
    assert service.snapshot()["intent"]["visit_id"] == "va1"


def test_when_no_day_can_be_read_the_matched_visit_opens(tmp_path):
    service = _dated_service(tmp_path)
    service._read_day = lambda _from: ""                                                      # nothing to compare: trust the phrase
    _say(service, "show", "encounter", "of", "raman", "on", "thirtieth", "november")
    assert service.snapshot()["intent"]["visit_id"] == "va1"


def test_scroll_commands_reach_the_page_in_a_session_and_after_hey_asha(tmp_path):
    service = _session_service(tmp_path)
    _say(service, "scroll", "down")                                        # asleep: ignored
    assert service.snapshot()["intent"] is None
    _say(service, "hey", "asha", "keep", "scrolling")
    assert service.snapshot()["intent"] == {**service.snapshot()["intent"], "action": "scroll", "do": "keep"}
    service.start_session()
    _say(service, "stop", "scrolling")
    assert service.snapshot()["intent"]["do"] == "stop"
    _say(service, "scroll", "down")
    assert service.snapshot()["intent"]["do"] == "down"


def test_menu_commands_reach_the_page(tmp_path):
    service = _session_service(tmp_path)
    service.start_session()
    _say(service, "close", "menu")
    assert service.snapshot()["intent"]["action"] == "menu" and service.snapshot()["intent"]["do"] == "close"
    _say(service, "open", "menu")
    assert service.snapshot()["intent"]["do"] == "open"
