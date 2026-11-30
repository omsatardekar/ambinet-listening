"""Spoken commands after "Hey Asha": phrase list, name and number matching, and asking which patient when a name fits several."""
from __future__ import annotations

import json
import time

import pytest

from backend.app import voice_commands as vc
from backend.app.wakeword import Token, WakeWordService

PEOPLE = [
    {"id": "a", "name": "Priya Raman", "first": "Priya", "last": "Raman", "mrn": "PAT-100003", "detail": "34 F"},
    {"id": "b", "name": "Priya Nair", "first": "Priya", "last": "Nair", "mrn": "PAT-100004", "detail": "51 F"},
    {"id": "c", "name": "Tom Okafor", "first": "Tom", "last": "Okafor", "mrn": "PAT-100009", "detail": "60 M"},
]
KNOWN = {"priya", "raman", "nair", "tom", "okafor"}


def tokens(text: str, start: int = 0) -> list[Token]:
    out, at = [], start
    for w in text.split():
        out.append(Token(w, at, at + 3000))
        at += 4000
    return out


@pytest.fixture()
def svc(tmp_path, monkeypatch):
    s = WakeWordService(tmp_path)
    monkeypatch.setattr(s, "_has_word", lambda w: w in KNOWN or w in vc.DIGITS or w in vc.ORDINALS or w in ("number", "the", "one", "never", "mind", "cancel") or any(w in k.split() for k in vc.SPECIALTIES))
    s.set_directory(PEOPLE)
    s.events = []
    s.add_listener(lambda st: s.events.append(st))
    return s


def say(s, text):
    s._handle_tokens(tokens(text))


def wake(s):
    say(s, "hey asha")


def test_grammar_has_commands_names_and_numbers(svc):
    g = set(json.loads(svc._command_grammar))
    assert {"show appointments", "show summary of priya raman", "show history of raman", "start recording"} <= g
    assert "open patient one zero zero zero zero three" in g
    assert "show summary of patient zero zero three" in g          # the last three digits, when they are unique
    assert not any("okafor" in p and "priya" in p for p in g)


def test_unknown_names_are_left_out_so_nothing_is_guessed(tmp_path):
    s = WakeWordService(tmp_path)
    s._has_word = lambda w: w in ("raman", "show", "summary", "of", "open") or w in vc.DIGITS or w == "patient"
    s.set_directory(PEOPLE)
    g = set(json.loads(s._command_grammar))
    assert "show summary of raman" in g and "show summary of okafor" not in g
    assert "show summary of patient one zero zero zero one" not in g


def test_a_command_needs_hey_asha_first(svc):
    say(svc, "show appointments")
    assert svc._last_intent is None
    wake(svc)
    say(svc, "show appointments")
    assert svc._last_intent["action"] == "go" and svc._last_intent["target"] == "appointments"


def test_command_in_one_breath(svc):
    say(svc, "hey asha show my patients")
    assert svc._last_intent["target"] == "patients"


def test_a_unique_name_opens_that_patient(svc):
    wake(svc)
    say(svc, "show summary of raman")
    i = svc._last_intent
    assert (i["action"], i["view"], i["patient_id"], i["label"]) == ("patient", "summary", "a", "Priya Raman")


def test_patient_number_by_digits(svc):
    wake(svc)
    say(svc, "show history of patient one zero zero zero zero nine")
    assert svc._last_intent["patient_id"] == "c" and svc._last_intent["view"] == "history"


def test_shared_first_name_asks_which_patient_and_the_answer_picks_one(svc):
    wake(svc)
    say(svc, "show summary of priya")
    assert svc._last_intent is None and [o["name"] for o in svc._clarify_public()["options"]] == ["Priya Raman", "Priya Nair"]
    assert "nair" in json.loads(svc._grammar_now()) and "show appointments" not in json.loads(svc._grammar_now())     # only answers now
    say(svc, "nair")                                                        # no "Hey Asha" needed for the answer
    assert svc._last_intent["patient_id"] == "b" and svc._clarify_public() is None
    assert "show appointments" in json.loads(svc._command_grammar) and svc._clarify_grammar is None      # normal commands are back


def test_answer_by_position_and_cancel(svc):
    wake(svc)
    say(svc, "open priya")
    say(svc, "the second one")
    assert svc._last_intent["patient_id"] == "b"
    wake(svc)
    say(svc, "open priya")
    say(svc, "cancel")
    assert svc._last_intent["target"] == "stay" and svc._clarify_public() is None


def test_tapping_an_option_works_too(svc):
    wake(svc)
    say(svc, "show history of priya")
    svc.choose_option("a")
    assert svc._last_intent["patient_id"] == "a" and svc._last_intent["view"] == "history"


def test_unanswered_question_lapses(svc):
    wake(svc)
    say(svc, "open priya")
    svc._clarify["until"] = time.monotonic() - 1
    svc._expire_wake_window()
    assert svc._clarify_public() is None and svc._clarify_grammar is None


def test_commands_are_ignored_while_recording(svc):
    svc._writer = object()
    svc._state = "recording"
    say(svc, "hey asha show appointments")
    assert svc._last_intent is None


def test_the_old_start_and_stop_commands_still_work(svc, monkeypatch):
    started = []
    monkeypatch.setattr(svc, "start_recording", lambda source, trim_from_frame=None: started.append(source) or True)
    say(svc, "hey asha start recording")
    assert started == ["voice"]


def test_asha_near_neighbours_are_accepted(svc):
    say(svc, "hey asia")
    assert svc._state == "awake"


def test_a_quietly_decoded_hey_asha_still_wakes_the_assistant(svc):
    svc._handle_tokens([Token("hey", 0, 3000, 0.84), Token("asha", 4000, 7000, 0.43)])
    assert svc._state == "awake"
    svc._state = "listening"
    svc._handle_tokens([Token("hey", 0, 3000, 0.84), Token("asha", 4000, 7000, 0.1)])      # far too unsure: ignored
    assert svc._state == "listening"


def test_the_wake_word_is_always_decoded_from_the_small_list(svc):
    from backend.app.wakeword import GRAMMAR
    assert svc._grammar_now() == GRAMMAR                       # asleep: only the wake word and start / stop recording
    wake(svc)
    assert svc._grammar_now() == svc._command_grammar          # awake: the commands and the doctor's patients
    assert "show appointments" not in json.loads(GRAMMAR)


# ------------------------------------------------------------------ more commands, answers and the referral / task dialogue
def test_new_page_visit_and_question_commands_are_in_the_vocabulary(svc):
    g = set(json.loads(svc._command_grammar))
    assert {"show referrals", "show tasks", "show history", "show analytics", "show active encounter", "show pending notes", "show transcript", "show summary", "show soap note",
            "open suggested corrections", "apply suggestion one", "skip suggestion two", "apply all corrections", "who is waiting", "how many patients are left", "read my queue",
            "what is the next appointment", "create a referral", "add a task", "create a referral for raman", "add a task for raman"} <= g
    wake(svc)
    say(svc, "show referrals")
    assert svc._last_intent["target"] == "referrals"
    wake(svc)
    say(svc, "apply suggestion two")
    assert svc._last_intent == {**svc._last_intent, "action": "ui", "do": "apply", "n": 2}
    wake(svc)
    say(svc, "read my queue")
    assert svc._last_intent["action"] == "ask" and svc._last_intent["what"] == "queue"


def run_referral(svc):
    wake(svc)
    say(svc, "create a referral for raman")
    d = svc._dialog_public()
    assert d["step"] == "specialty" and d["patient"] == "Priya Raman" and "Cardiology" in d["options"]
    return d


def test_referral_is_built_one_question_at_a_time(svc):
    run_referral(svc)
    assert "cardiology" in json.loads(svc._grammar_now()) and "show appointments" not in json.loads(svc._grammar_now())
    say(svc, "cardiology")
    assert svc._dialog_public()["step"] == "urgency" and svc._dialog_public()["data"] == {"specialty": "Cardiology"}
    say(svc, "urgent")
    d = svc._dialog_public()
    assert d["step"] == "reason" and svc._grammar_now() is None                 # the reason is free speech
    say(svc, "chest pain on exertion for two weeks")
    assert svc._last_intent is None or svc._last_intent.get("action") != "referral_draft"      # not finished until the doctor pauses
    svc._dialog["last_speech"] -= 5
    svc._expire_wake_window()
    i = svc._last_intent
    assert (i["action"], i["patient_id"], i["specialty"], i["urgency"], i["reason"]) == ("referral_draft", "a", "Cardiology", "urgent", "Chest pain on exertion for two weeks")
    assert svc._dialog_public() is None


def test_referral_uses_the_open_patient_and_asks_for_one_when_there_is_none(svc):
    wake(svc)
    say(svc, "create a referral")
    assert svc._last_intent["action"] == "say" and svc._dialog_public() is None
    svc.set_context("c")
    wake(svc)
    say(svc, "create a referral")
    assert svc._dialog_public()["patient"] == "Tom Okafor"


def test_answers_can_be_tapped_or_typed_and_the_dialogue_can_be_cancelled(svc):
    run_referral(svc)
    svc.dialog_answer("Cardiology")
    svc.dialog_answer("Routine")
    assert svc._dialog_public()["step"] == "reason"
    svc.dialog_answer("Follow-up of the murmur")
    assert svc._last_intent["reason"] == "Follow-up of the murmur" and svc._last_intent["urgency"] == "routine"
    run_referral(svc)
    say(svc, "cancel")
    assert svc._dialog_public() is None and svc._last_intent["action"] == "say"


def test_a_task_needs_only_its_text_and_an_unanswered_question_lapses(svc):
    wake(svc)
    say(svc, "add a task for raman")
    d = svc._dialog_public()
    assert d["kind"] == "task" and d["step"] == "title" and d["patient"] == "Priya Raman"
    say(svc, "call her back about the blood test")
    svc._dialog["last_speech"] -= 5
    svc._expire_wake_window()
    assert svc._last_intent["action"] == "task_draft" and svc._last_intent["title"] == "Call her back about the blood test" and svc._last_intent["patient_id"] == "a"
    wake(svc)
    say(svc, "add a task")
    assert svc._dialog_public()["patient"] is None
    svc._dialog["until"] -= 100
    svc._expire_wake_window()
    assert svc._dialog_public() is None


# ---------------------------------------------------------------- partial and alternative phrases
@pytest.fixture()
def index():
    return vc.build_directory(PEOPLE, lambda w: True)[1]


@pytest.mark.parametrize("said, meaning", [
    ("open corrections", {"action": "ui", "do": "suggestions"}),
    ("corrections", {"action": "ui", "do": "suggestions"}),
    ("how many left", {"action": "ask", "what": "left"}),
    ("many patients left", {"action": "ask", "what": "left"}),
    ("how many patients remain", {"action": "ask", "what": "left"}),
    ("show who all is waiting", {"action": "ask", "what": "waiting"}),
    ("show who is waiting", {"action": "ask", "what": "waiting"}),
    ("whats next appointment", {"action": "ask", "what": "next"}),
    ("next appointment please", {"action": "ask", "what": "next"}),
    ("open the soap", {"action": "ui", "do": "tab", "tab": "note"}),
    ("hey asha open corrections", {"action": "ui", "do": "suggestions"}),
    ("open  [unk] corrections", {"action": "ui", "do": "suggestions"}),
])
def test_partial_and_alternative_wording_means_the_same_command(index, said, meaning):
    assert vc.lookup(index, said) == meaning


@pytest.mark.parametrize("said", ["next", "notes", "show", "open", "what is the next", "apply all", "banana", "show history of nobody", "show summary of zed"])
def test_unclear_or_risky_speech_does_nothing(index, said):
    assert vc.lookup(index, said) is None


def test_confirm_and_cancel_still_need_the_exact_word(index):
    assert vc.lookup(index, "confirm") == {"action": "ui", "do": "confirm"}
    assert vc.lookup(index, "please confirm it") is None and vc.lookup(index, "cancel everything") is None


def test_aliases_join_the_phrase_list_only_when_the_model_knows_the_words():
    known = lambda w: w in ("open", "corrections")          # noqa: E731
    grammar = set(json.loads(vc.build_directory(PEOPLE, known)[0]))
    assert "open corrections" in grammar and "show who all is waiting" not in grammar


def test_a_name_is_never_guessed(index):
    assert vc.lookup(index, "show summary of raman") == {"action": "patient", "view": "summary", "patients": ["a"]}


@pytest.mark.parametrize("said, expected", [
    ("who is waiting for me today", {"action": "ask", "what": "waiting"}),
    ("how many are waiting", {"action": "ask", "what": "left"}),
    ("could you show me the patients", {"action": "go", "target": "patients"}),
])
def test_question_words_and_show_words_keep_the_meaning(said, expected):
    _, idx = vc.build_directory([], lambda w: True)
    assert vc.lookup(idx, said) == expected


@pytest.mark.parametrize("said, do", [("start listening", "on"), ("keep listening", "on"), ("hey asha start listening", "on"), ("stop listening", "off"),
                                      ("go to sleep", "off"), ("hey asha stop listening", "off")])
def test_listening_session_phrases(index, said, do):
    assert vc.lookup(index, said) == {"action": "session", "do": do}


def test_listening_session_is_never_guessed(index):
    for said in ("listening", "listen to me", "sleep", "start", "session"):
        assert (vc.lookup(index, said) or {}).get("action") != "session"


@pytest.mark.parametrize("said, do", [("play recording", "play"), ("play the last recording", "play"), ("delete recording", "delete"), ("remove recording", "delete"),
                                      ("hey asha remove the recording", "delete"), ("discard recording", "delete"), ("cancel recording", "cancel")])
def test_recording_commands(index, said, do):
    assert vc.lookup(index, said) == {"action": "recording", "do": do}


def test_recording_commands_are_never_guessed(index):
    for said in ("recording", "play", "delete", "remove", "play something", "please delete the whole thing"):
        assert (vc.lookup(index, said) or {}).get("action") != "recording"


# ------------------------------------------------------------------ a patient's visits: history, the latest one, and one on a given day
VISITS = [
    {"id": "a", "name": "Priya Raman", "first": "Priya", "last": "Raman", "mrn": "PAT-100003", "detail": "34 F",
     "visits": [{"id": "va1", "date": "2026-11-30"}, {"id": "va2", "date": "2026-11-12"}]},
    {"id": "b", "name": "Priya Nair", "first": "Priya", "last": "Nair", "mrn": "PAT-100004", "detail": "51 F", "visits": [{"id": "vb1", "date": "2026-11-30"}]},
    {"id": "c", "name": "Tom Okafor", "first": "Tom", "last": "Okafor", "mrn": "PAT-100009", "detail": "60 M", "visits": []},
]


@pytest.fixture()
def visit_index():
    return vc.build_directory(VISITS, lambda w: True)[1]


@pytest.mark.parametrize("said, view", [
    ("open encounter history of raman", "history"), ("show encounter history of tom okafor", "history"), ("show visit history of okafor", "history"), ("show encounters of tom", "history"),
    ("show latest encounter of okafor", "latest"), ("open latest encounter of tom okafor", "latest"), ("show last encounter of raman", "latest"), ("open latest visit of okafor", "latest"),
    ("show latest encounter of patient one zero zero zero zero nine", "latest"),
])
def test_a_patients_history_and_latest_visit_by_name_or_number(visit_index, said, view):
    got = vc.lookup(visit_index, said)
    assert got["action"] == "patient" and got["view"] == view and got["patients"]


def test_a_visit_on_a_given_day(visit_index):
    got = vc.lookup(visit_index, "show encounter of okafor on thirtieth november")
    assert got is None                                                    # Tom has no visit that day: nothing can match
    got = vc.lookup(visit_index, "show encounter of raman on thirtieth november")
    assert got["view"] == "visit" and got["patients"] == ["a"] and got["visits"]["a"] == {"id": "va1", "when": "30 November", "date": "2026-11-30"}
    assert vc.lookup(visit_index, "open encounter of priya raman on november twelfth")["visits"]["a"]["id"] == "va2"
    assert vc.lookup(visit_index, "open encounter of raman on twelfth november")["visits"]["a"]["id"] == "va2"
    assert vc.lookup(visit_index, "show encounter of patient one zero zero zero zero three on thirty november")["visits"]["a"]["id"] == "va1"


def test_two_patients_with_a_visit_on_the_same_day_are_asked_which(visit_index):
    got = vc.lookup(visit_index, "show encounter of priya on thirtieth november")
    assert got["patients"] == ["a", "b"] and set(got["visits"]) == {"a", "b"}


def test_today_and_yesterday_are_understood(visit_index):
    from datetime import date, timedelta
    today = date.today()
    entries = [{**VISITS[0], "visits": [{"id": "x1", "date": today.isoformat()}, {"id": "x2", "date": (today - timedelta(days=1)).isoformat()}]}]
    index = vc.build_directory(entries, lambda w: True)[1]
    assert vc.lookup(index, "show encounter of raman today")["visits"]["a"]["id"] == "x1"
    assert vc.lookup(index, "show encounter of raman yesterday")["visits"]["a"]["id"] == "x2"


def test_visit_phrases_are_never_guessed(visit_index):
    for said in ("show encounter of raman", "show encounter of raman on the fifth", "open encounter history", "show latest encounter", "show latest encounter of nobody",
                 "encounter of raman on thirtieth november please"):
        assert (vc.lookup(visit_index, said) or {}).get("view") not in ("visit", "latest", "history")


def test_the_dated_phrases_stay_within_the_limit():
    many = [{"id": f"p{i}", "name": f"A{i} Raman", "first": f"a{i}", "last": "raman", "mrn": f"PAT-{100000 + i}", "detail": "",
             "visits": [{"id": f"v{i}{k}", "date": f"2026-11-{k + 1:02d}"} for k in range(3)]} for i in range(80)]
    index = vc.build_directory(many, lambda w: True)[1]
    assert sum(1 for m in index.values() if m.get("view") == "visit") <= vc.MAX_DATED_PHRASES
    assert "start visit with a3 raman" in index                            # the rest of the list is untouched


@pytest.mark.parametrize("said, month_day", [
    ("show encounter on thirty november", (11, 30)), ("show encounter of raman on november thirtieth", (11, 30)), ("on twenty november", (11, 20)),
    ("open encounter on twenty first of november", (11, 21)), ("on twelve november", (11, 12)), ("on the first of december", (12, 1)), ("show encounter on march second", (3, 2)),
    ("show encounter of rum and on november thirtieth", (11, 30)),
])
def test_the_day_said_in_free_speech_is_read(said, month_day):
    assert vc.heard_day(said) == month_day


@pytest.mark.parametrize("said", ["show encounter of raman", "show encounter today", "on the november", "twenty five fifty", "on thirty something"])
def test_no_day_when_none_was_said(said):
    assert vc.heard_day(said) is None


@pytest.mark.parametrize("said, do", [
    ("scroll down", "down"), ("scroll", "down"), ("page down", "down"), ("scroll down please", "down"), ("scroll up", "up"), ("page up", "up"),
    ("keep scrolling", "keep"), ("continue scrolling", "keep"), ("scroll slowly", "keep"), ("start scrolling", "keep"), ("hey asha keep scrolling", "keep"),
    ("stop scrolling", "stop"), ("stop scroll", "stop"), ("scroll to the top", "top"), ("go to the bottom", "bottom"), ("end of the page", "bottom"),
])
def test_scroll_commands(index, said, do):
    assert vc.lookup(index, said) == {"action": "scroll", "do": do}


def test_scroll_words_do_not_change_other_commands(index):
    assert vc.lookup(index, "show summary") == {"action": "ui", "do": "tab", "tab": "summary"}
    assert vc.lookup(index, "go back") == {"action": "go", "target": "back"}
    assert vc.lookup(index, "stop listening") == {"action": "session", "do": "off"}
    assert vc.lookup(index, "show my patients") == {"action": "go", "target": "patients"}


@pytest.mark.parametrize("said, meaning", [
    ("the stop listening", {"action": "session", "do": "off"}), ("um scroll down", {"action": "scroll", "do": "down"}), ("show appointments please", {"action": "go", "target": "appointments"}),
    ("hey asha the keep scrolling", {"action": "scroll", "do": "keep"}), ("so open corrections now", {"action": "ui", "do": "suggestions"}),
])
def test_stray_filler_words_around_a_command_are_ignored(index, said, meaning):
    assert vc.lookup(index, said) == meaning


def test_only_filler_is_not_a_command(index):
    for said in ("the", "please", "um", "the a an"):
        assert vc.lookup(index, said) is None


@pytest.mark.parametrize("said, do", [
    ("close menu", "close"), ("collapse menu", "close"), ("collapse the menu", "close"), ("hide menu", "close"), ("close the sidebar", "close"), ("close menu please", "close"),
    ("open menu", "open"), ("expand menu", "open"), ("show menu", "open"), ("open the menu", "open"), ("expand the sidebar", "open"), ("hey asha open menu", "open"),
])
def test_menu_commands(index, said, do):
    assert vc.lookup(index, said) == {"action": "menu", "do": do}


def test_menu_words_alone_or_with_a_patient_do_nothing_surprising(index):
    assert vc.lookup(index, "menu") == {"action": "menu", "do": "open"}    # a bare "menu" shows it (the harmless direction); closing needs close / hide / collapse
    assert vc.lookup(index, "open raman")["action"] == "patient"           # "open ..." still opens a patient
    assert vc.lookup(index, "show my patients") == {"action": "go", "target": "patients"}
