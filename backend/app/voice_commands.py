"""Spoken commands after "Hey Asha" (besides start / stop recording).

The recogniser only knows a fixed list of phrases (a grammar), which is what keeps it fast and strict. This module builds that list from
the doctor's own patients (so a name can be said) and turns a recognised phrase back into an action. Nothing here listens or decodes:
it is plain text in, plain data out, so it is easy to test.

    "show appointments" / "show my patients" / "show notes" / "go back" / "next patient"
    "show summary of Priya Raman"   -> the latest signed note of that patient
    "show history of Raman"         -> the patient's chart with past visits
    "open patient one zero zero zero zero three"   (a patient number, said digit by digit)
    "start visit with Raman"

When a name fits more than one patient the assistant asks which one (see ``clarify_grammar``) and the doctor answers the same way.
"""
from __future__ import annotations

import json
import re
from typing import Any, Callable

DIGITS = "zero one two three four five six seven eight nine".split()
ORDINALS = ["first", "second", "third", "fourth", "fifth"]
MAX_PATIENTS = 60                 # the phrase list grows with every patient, so only the doctor's most relevant patients are included
PREFIX = "hey asha"               # a command can also be said in one breath: "hey asha show appointments"

NAV: dict[str, dict[str, Any]] = {
    "show appointments": {"action": "go", "target": "appointments"},
    "show my appointments": {"action": "go", "target": "appointments"},
    "show schedule": {"action": "go", "target": "appointments"},
    "show today": {"action": "go", "target": "today"},
    "go home": {"action": "go", "target": "today"},
    "show my patients": {"action": "go", "target": "patients"},
    "show patients": {"action": "go", "target": "patients"},
    "show notes": {"action": "go", "target": "notes"},
    "show notes to sign": {"action": "go", "target": "notes"},
    "go back": {"action": "go", "target": "back"},
    "next patient": {"action": "next_patient"},
    "start next visit": {"action": "next_patient"},
    # more pages
    "show referrals": {"action": "go", "target": "referrals"},
    "show my referrals": {"action": "go", "target": "referrals"},
    "show tasks": {"action": "go", "target": "tasks"},
    "show my tasks": {"action": "go", "target": "tasks"},
    "show history": {"action": "go", "target": "history"},
    "show encounter history": {"action": "go", "target": "history"},
    "show analytics": {"action": "go", "target": "analytics"},
    "show active encounter": {"action": "go", "target": "active"},
    "show pending notes": {"action": "go", "target": "notes"},
    # inside a visit
    "show transcript": {"action": "ui", "do": "tab", "tab": "transcript"},
    "show summary": {"action": "ui", "do": "tab", "tab": "summary"},
    "show clinical summary": {"action": "ui", "do": "tab", "tab": "summary"},
    "show soap note": {"action": "ui", "do": "tab", "tab": "note"},
    "show note": {"action": "ui", "do": "tab", "tab": "note"},
    "open suggested corrections": {"action": "ui", "do": "suggestions"},
    "show suggestions": {"action": "ui", "do": "suggestions"},
    "apply all corrections": {"action": "ui", "do": "apply_all"},
    "confirm": {"action": "ui", "do": "confirm"},
    "cancel": {"action": "ui", "do": "cancel"},
    # questions Asha answers aloud
    "who is waiting": {"action": "ask", "what": "waiting"},
    "how many patients are left": {"action": "ask", "what": "left"},
    "read my queue": {"action": "ask", "what": "queue"},
    "what is the next appointment": {"action": "ask", "what": "next"},
    # things Asha asks follow-up questions for
    "create a referral": {"action": "dialog", "kind": "referral"},
    "add a task": {"action": "dialog", "kind": "task"},
    "create a task": {"action": "dialog", "kind": "task"},
}
for _n in range(1, 6):
    NAV[f"apply suggestion {DIGITS[_n]}"] = {"action": "ui", "do": "apply", "n": _n}
    NAV[f"skip suggestion {DIGITS[_n]}"] = {"action": "ui", "do": "skip", "n": _n}
for _n in range(1, 10):
    NAV[f"open patient number {DIGITS[_n]}"] = {"action": "queue", "position": _n}
VERBS = {"show summary of": "summary", "show history of": "history", "open": "chart", "start visit with": "start_visit", "create a referral for": "referral", "add a task for": "task"}

SPECIALTIES = {"cardiology": "Cardiology", "dermatology": "Dermatology", "endocrinology": "Endocrinology", "ent": "ENT", "e n t": "ENT", "gastroenterology": "Gastroenterology",
               "general surgery": "General surgery", "neurology": "Neurology", "ophthalmology": "Ophthalmology", "orthopedics": "Orthopedics", "orthopaedics": "Orthopedics",
               "physiotherapy": "Physiotherapy", "psychiatry": "Psychiatry", "pulmonology": "Pulmonology", "radiology": "Radiology", "urology": "Urology"}
URGENCY = {"routine": "routine", "normal": "routine", "not urgent": "routine", "urgent": "urgent", "urgently": "urgent"}
CANCEL = {"cancel": "__cancel__", "never mind": "__cancel__", "stop": "__cancel__"}
PROMPTS = {"specialty": "To which specialty?", "urgency": "Routine or urgent?", "reason": "What is the reason?", "title": "What is the task?"}


def dialog_grammar(step: str, has_word: Callable[[str], bool]) -> tuple[str | None, dict[str, str]]:
    """What may be said at one step of a referral or task. ``None`` means free speech (the reason or the task text), which is decoded with the full vocabulary."""
    if step == "specialty":
        answers = {k: v for k, v in SPECIALTIES.items() if all(has_word(w) for w in k.split())}
    elif step == "urgency":
        answers = dict(URGENCY)
    else:
        return None, {}
    answers.update(CANCEL)
    return json.dumps(sorted(answers) + ["[unk]"]), answers


def spoken_digits(value: str) -> str:
    return " ".join(DIGITS[int(c)] for c in value if c.isdigit())


def _entry_forms(entry: dict[str, Any], has_word: Callable[[str], bool]) -> list[str]:
    words = lambda s: all(has_word(w) for w in s.split())     # noqa: E731  (names the model has never heard cannot be recognised)
    first, last = entry["first"].lower(), entry["last"].lower()
    forms = []
    if words(f"{first} {last}"):
        forms.append(f"{first} {last}")
    if words(first):
        forms.append(first)
    if words(last):
        forms.append(last)
    return forms


def build_directory(entries: list[dict[str, Any]], has_word: Callable[[str], bool]) -> tuple[str, dict[str, dict[str, Any]]]:
    """(grammar JSON, phrase -> meaning) for the doctor's patients. Entries: id, name, first, last, mrn, detail."""
    entries = entries[:MAX_PATIENTS]
    index: dict[str, dict[str, Any]] = {p: dict(m) for p, m in NAV.items()}
    by_form: dict[str, list[str]] = {}
    last3: dict[str, list[str]] = {}
    for e in entries:
        digits = re.sub(r"\D", "", e["mrn"])
        for form in _entry_forms(e, has_word) + [f"patient {spoken_digits(digits)}"]:
            by_form.setdefault(form, []).append(e["id"])
        last3.setdefault(digits[-3:], []).append(e["id"])
    for tail, ids in last3.items():
        if len(ids) == 1 and tail:
            by_form.setdefault(f"patient {spoken_digits(tail)}", []).append(ids[0])
    for form, ids in by_form.items():
        for verb, view in VERBS.items():
            index[f"{verb} {form}"] = {"action": "patient", "view": view, "patients": sorted(set(ids))}
    # Used only for the seconds after "Hey Asha". The wake phrases stay in it, so saying "Hey Asha" again while it is listening still works.
    phrases = list(index) + ["start recording", "stop recording"] + [f"{h} {a}" for h in ("hey", "hay", "hi", "hello", "okay") for a in ("asha", "asia", "ashe", "ash", "asher")]
    return json.dumps(sorted(set(phrases)) + ["[unk]"]), index


def lookup(index: dict[str, dict[str, Any]], text: str) -> dict[str, Any] | None:
    text = text.strip().lower()
    if text.startswith(PREFIX + " "):
        text = text[len(PREFIX) + 1:]
    return index.get(text)


def clarify_grammar(options: list[dict[str, Any]], has_word: Callable[[str], bool]) -> tuple[str, dict[str, int | None]]:
    """What the doctor may say to choose between patients that fit the same words: a name, "the second one", or "cancel"."""
    answers: dict[str, int | None] = {"cancel": None, "never mind": None}
    for i, word in enumerate(ORDINALS[: len(options)]):
        answers[f"the {word} one"] = i
        answers[word] = i
        answers[f"number {DIGITS[i + 1]}"] = i
    for part in ("first", "last"):
        counts: dict[str, list[int]] = {}
        for i, o in enumerate(options):
            counts.setdefault(o[part].lower(), []).append(i)
        for word, idx in counts.items():
            if len(idx) == 1 and has_word(word):
                answers.setdefault(word, idx[0])
    for i, o in enumerate(options):
        full = f"{o['first']} {o['last']}".lower()
        if all(has_word(w) for w in full.split()):
            answers.setdefault(full, i)
    return json.dumps(sorted(answers) + ["[unk]"]), answers
