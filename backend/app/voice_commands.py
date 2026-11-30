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

# Other ways of saying the same thing. Each alias is added to the phrase list the recogniser may hear (when the model knows its words) and means exactly
# what the command on the right means. Risky commands (confirm, cancel, apply or skip a suggestion) have no aliases on purpose.
ALIASES: dict[str, list[str]] = {
    "who is waiting": ["show who is waiting", "show who all is waiting", "who all is waiting", "who is in the waiting room", "who is waiting now", "show waiting patients", "waiting patients",
                       "who is waiting for me", "show the waiting list", "waiting list", "show me who is waiting", "who is here"],
    "how many patients are left": ["how many patients left", "how many left", "how many patients do i have left", "how many more patients", "patients left", "how many patients remain",
                                   "how many patients are remaining", "how many are waiting", "how many patients are waiting", "patients remaining", "how many patients today", "how many more"],
    "read my queue": ["read the queue", "read queue", "read out my queue", "what is my queue", "show my queue", "tell me my queue", "read my list"],
    "what is the next appointment": ["what is my next appointment", "what is next appointment", "whats the next appointment", "next appointment", "when is the next appointment",
                                     "show next appointment", "tell me the next appointment", "who is my next appointment", "who is the next appointment"],
    "open suggested corrections": ["open corrections", "show corrections", "open suggestions", "suggested corrections", "show suggested corrections", "corrections", "suggestions",
                                   "show me suggestions", "open the suggestions", "review suggestions", "review corrections", "open the corrections", "see suggested corrections"],
    "show appointments": ["open appointments", "my appointments", "appointments", "show the appointments", "show todays appointments", "open my appointments"],
    "show schedule": ["show the schedule", "open schedule", "show my schedule", "my schedule"],
    "show today": ["go to today", "open today", "show my day", "show dashboard", "open dashboard", "go to dashboard", "show my dashboard"],
    "go home": ["home", "go to home", "take me home"],
    "show patients": ["open patients", "show all patients", "patients list", "show patient list", "open patient list", "my patients"],
    "show notes": ["open notes", "show all notes"],
    "show notes to sign": ["notes to sign", "open notes to sign", "show notes to be signed", "notes to be signed"],
    "show pending notes": ["pending notes", "open pending notes", "show unsigned notes", "unsigned notes"],
    "show referrals": ["open referrals", "my referrals", "referrals", "show the referrals"],
    "show tasks": ["open tasks", "my tasks", "tasks", "show the tasks", "show to do"],
    "show history": ["open history", "show visit history", "open visit history"],
    "show encounter history": ["encounter history", "open encounter history"],
    "show analytics": ["open analytics", "show my analytics", "analytics", "show statistics"],
    "show active encounter": ["open active encounter", "active encounter", "show current visit", "show current encounter", "open current visit"],
    "go back": ["back", "go back please", "take me back", "return"],
    "show transcript": ["open transcript", "transcript", "show the transcript", "open the transcript"],
    "show summary": ["open summary", "show the summary", "summary", "open the summary"],
    "show clinical summary": ["open clinical summary", "clinical summary", "show the clinical summary"],
    "show soap note": ["open soap note", "soap note", "show the soap note", "open the soap note", "show soap", "open soap"],
    "create a referral": ["new referral", "make a referral", "start a referral", "create referral", "add a referral"],
    "add a task": ["new task", "make a task", "add task", "start a task"],
    "start next visit": ["call next patient", "call the next patient", "start the next visit", "next visit", "bring in the next patient", "start next patient"],
}
_ALIAS_OF: dict[str, str] = {alias: canonical for canonical, many in ALIASES.items() for alias in many}

# Said in different words or only in part: "open corrections", "how many left", "show who all is waiting". Filler and verbs are dropped, words are
# reduced to a stem ("corrections" and "corrected" are one word), and the closest safe command is chosen. A tie between two different meanings does nothing.
_FILLER = set("""show open display view see list go to take me the a an my of please now can you could tell give i want need is are was be do does for on in
 it this that and or with all who what whats how many much more any some there here""".split())
_SAME = {"remaining": "left", "remain": "left", "upcoming": "next", "calendar": "schedule", "pending": "unsigned", "dashboard": "today", "stats": "analytics", "statistics": "analytics",
         "fix": "correct", "fixes": "correct", "edits": "correct", "edit": "correct", "todo": "task", "visit": "encounter", "encounters": "encounter"}
_SHOW_VERBS = {"show", "open", "display", "view", "see", "list"}
_ASK_STARTS = {"how", "who", "what", "whats", "when", "read", "tell"}
FUZZY_MIN = 0.6                    # how well the words must match (0 to 1)
FUZZY_MARGIN = 0.12                # how much better than the runner-up with a different meaning


def _stem(word: str) -> str:
    word = _SAME.get(word, word)
    for end in ("ions", "ion", "ings", "ing", "ed", "ses", "xes", "ches", "shes", "s"):
        if len(word) > len(end) + 2 and word.endswith(end):
            if end in ("ses", "xes", "ches", "shes"):
                end = "es"
            word = word[: -len(end)]
            break
    return _SAME.get(word, word)


def content_words(text: str) -> list[str]:
    return [_stem(w) for w in re.findall(r"[a-z]+", text.lower()) if w not in _FILLER]


def _safe_for_fuzzy(meaning: dict[str, Any]) -> bool:
    a = meaning.get("action")
    return a in ("go", "ask", "dialog", "next_patient") or (a == "ui" and meaning.get("do") in ("tab", "suggestions"))


def _fuzzy(index: dict[str, dict[str, Any]], text: str) -> dict[str, Any] | None:
    if text.startswith("open patient") or any(text.startswith(v + " ") for v in VERBS if v != "open"):
        return None                                   # a patient is named here: never guess one
    heard = content_words(text)
    if not heard:
        return None
    hs = set(heard)
    if len(hs) > 1:
        hs -= {"today", "currently", "tonight"}          # time words add nothing when a real subject is also said ("who is waiting today")
    said = set(re.findall(r"[a-z]+", text.lower()))
    asked = said & _ASK_STARTS
    wants_screen = bool(said & _SHOW_VERBS)              # "show me the patients" asks for a screen, not for a spoken answer such as "how many more patients"
    scored: list[tuple[float, str]] = []
    for phrase, meaning in index.items():
        if not _safe_for_fuzzy(meaning):
            continue
        first = phrase.split()[0]
        if first in _ASK_STARTS and (wants_screen or (asked and first not in asked)):      # "who ..." must not turn into a "how many ..." answer
            continue
        words = set(content_words(phrase))
        hit = len(hs & words)
        if not words or not hit:
            continue
        precision, recall = hit / len(hs), hit / len(words)
        scored.append((2 * precision * recall / (precision + recall), phrase))
    if not scored:
        return None
    scored.sort(reverse=True)
    best_score, best_phrase = scored[0]
    if best_score < FUZZY_MIN:
        return None
    best = index[best_phrase]
    for score, phrase in scored[1:]:
        if index[phrase] != best:
            if best_score - score < FUZZY_MARGIN:
                return None
            break
    return best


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
    for alias, canonical in _ALIAS_OF.items():
        if canonical in NAV and all(has_word(w) for w in alias.split()):
            index.setdefault(alias, dict(NAV[canonical]))
    for form, ids in by_form.items():
        for verb, view in VERBS.items():
            index[f"{verb} {form}"] = {"action": "patient", "view": view, "patients": sorted(set(ids))}
    # Used only for the seconds after "Hey Asha". The wake phrases stay in it, so saying "Hey Asha" again while it is listening still works.
    phrases = list(index) + ["start recording", "stop recording"] + [f"{h} {a}" for h in ("hey", "hay", "hi", "hello", "okay") for a in ("asha", "asia", "ashe", "ash", "asher")]
    return json.dumps(sorted(set(phrases)) + ["[unk]"]), index


def lookup(index: dict[str, dict[str, Any]], text: str) -> dict[str, Any] | None:
    text = re.sub(r"\s+", " ", text.replace("[unk]", " ")).strip().lower()
    if text.startswith(PREFIX + " "):
        text = text[len(PREFIX) + 1:]
    exact = index.get(text)
    if exact is not None:
        return exact
    canonical = _ALIAS_OF.get(text)
    if canonical in index:
        return index[canonical]
    return _fuzzy(index, text)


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
