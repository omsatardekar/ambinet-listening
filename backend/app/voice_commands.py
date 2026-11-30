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
from datetime import date, timedelta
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
    # a listening session: after "Hey Asha, start listening" commands need no "Hey Asha" until "stop listening" (handled by the voice service, never fuzzy)
    "start listening": {"action": "session", "do": "on"},
    "keep listening": {"action": "session", "do": "on"},
    "continue listening": {"action": "session", "do": "on"},
    "stay with me": {"action": "session", "do": "on"},
    "stop listening": {"action": "session", "do": "off"},
    "pause listening": {"action": "session", "do": "off"},
    "go to sleep": {"action": "session", "do": "off"},
    # moving through the page in front of the doctor (a long note, the transcript)
    "scroll down": {"action": "scroll", "do": "down"},
    "scroll up": {"action": "scroll", "do": "up"},
    "scroll to the top": {"action": "scroll", "do": "top"},
    "scroll to the bottom": {"action": "scroll", "do": "bottom"},
    "keep scrolling": {"action": "scroll", "do": "keep"},          # a slow, steady scroll that goes on until "stop scrolling", a touch of the page, or the end of the page
    "stop scrolling": {"action": "scroll", "do": "stop"},
    # the menu on the left: fold it away to give the page room, or bring it back
    "close menu": {"action": "menu", "do": "close"},
    "open menu": {"action": "menu", "do": "open"},
    # the recording that was just made (the page plays it, or asks before deleting it); never fuzzy
    "play recording": {"action": "recording", "do": "play"},
    "delete recording": {"action": "recording", "do": "delete"},
    "cancel recording": {"action": "recording", "do": "cancel"},      # while recording it is heard by the recorder itself (stops and offers to delete); here nothing is running
}
for _n in range(1, 6):
    NAV[f"apply suggestion {DIGITS[_n]}"] = {"action": "ui", "do": "apply", "n": _n}
    NAV[f"skip suggestion {DIGITS[_n]}"] = {"action": "ui", "do": "skip", "n": _n}
for _n in range(1, 10):
    NAV[f"open patient number {DIGITS[_n]}"] = {"action": "queue", "position": _n}
VERBS = {"show summary of": "summary", "show history of": "history", "open": "chart", "start visit with": "start_visit", "create a referral for": "referral", "add a task for": "task",
         # a patient's visits: the whole history, or the newest one ("latest" opens the newest visit, "history" the chart at the visit list)
         "open encounter history of": "history", "show encounter history of": "history", "open visit history of": "history", "show visit history of": "history",
         "show encounters of": "history", "open encounters of": "history",
         "show latest encounter of": "latest", "open latest encounter of": "latest", "show last encounter of": "latest", "open last encounter of": "latest",
         "show latest visit of": "latest", "open latest visit of": "latest", "show last visit of": "latest", "open last visit of": "latest"}
# a visit of a patient on a day the patient really had one ("show encounter of Raman on thirtieth November"); the days come from the page, so nothing else can match
DATED_VERBS = ("show encounter of", "open encounter of")
MAX_DATED_PHRASES = 3000                 # the phrase list must stay small: today's patients come first and fill it first
_CARD = ("zero one two three four five six seven eight nine ten eleven twelve thirteen fourteen fifteen sixteen seventeen eighteen nineteen".split())
_ORD = ("zeroth first second third fourth fifth sixth seventh eighth ninth tenth eleventh twelfth thirteenth fourteenth fifteenth sixteenth seventeenth eighteenth nineteenth".split())
_MONTHS = "january february march april may june july august september october november december".split()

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
    "scroll down": ["scroll", "scroll down please", "scroll down a bit", "scroll down a little", "scroll further", "page down", "go down", "move down", "scroll the page down"],
    "scroll up": ["scroll up please", "scroll up a bit", "scroll up a little", "page up", "go up", "move up", "scroll the page up"],
    "scroll to the top": ["go to the top", "scroll top", "back to the top", "top of the page", "scroll to top", "go to top"],
    "scroll to the bottom": ["go to the bottom", "scroll bottom", "bottom of the page", "end of the page", "scroll to bottom", "go to bottom"],
    "keep scrolling": ["continue scrolling", "start scrolling", "scroll slowly", "keep scrolling down", "scroll continuously", "auto scroll", "autoscroll", "scroll slowly down"],
    "stop scrolling": ["stop scroll", "stop the scrolling", "pause scrolling", "stop scrolling please"],
    "close menu": ["collapse menu", "close the menu", "collapse the menu", "hide menu", "hide the menu", "close sidebar", "collapse sidebar", "close the sidebar", "minimize menu", "fold menu"],
    "open menu": ["expand menu", "open the menu", "expand the menu", "show menu", "show the menu", "open sidebar", "expand sidebar", "open the sidebar", "unfold menu"],
    "play recording": ["play the recording", "play last recording", "play the last recording", "play my recording", "play this recording", "play it back"],
    "delete recording": ["remove recording", "delete the recording", "remove the recording", "delete last recording", "remove last recording", "delete this recording",
                         "remove this recording", "discard recording", "discard the recording"],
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
    return a in ("go", "ask", "dialog", "next_patient", "scroll", "menu") or (a == "ui" and meaning.get("do") in ("tab", "suggestions"))


def _fuzzy(index: dict[str, dict[str, Any]], text: str) -> dict[str, Any] | None:
    if text.startswith("open patient") or any(text.startswith(v + " ") for v in (*VERBS, *DATED_VERBS) if v != "open"):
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


def _day_words(day: int, ordinal: bool) -> str:
    if day < 20:
        return (_ORD if ordinal else _CARD)[day]
    tens, tens_ordinal = {2: ("twenty", "twentieth"), 3: ("thirty", "thirtieth")}[day // 10]
    if day % 10 == 0:
        return tens_ordinal if ordinal else tens
    return f"{tens} {(_ORD if ordinal else _CARD)[day % 10]}"


def spoken_dates(iso: str, today: date | None = None) -> list[str]:
    """The ways a day may be said: "thirtieth november", "november thirtieth", "thirty november", "november thirty", and "today" / "yesterday" when it is one."""
    try:
        d = date.fromisoformat(iso[:10])
    except ValueError:
        return []
    today = today or date.today()
    month, card, order = _MONTHS[d.month - 1], _day_words(d.day, False), _day_words(d.day, True)
    forms = [f"on {order} {month}", f"on {month} {order}", f"on {card} {month}", f"on {month} {card}"]
    if d == today:
        forms.append("today")
    elif d == today - timedelta(days=1):
        forms.append("yesterday")
    return forms


_DAY_WORDS = {w: n for n, w in enumerate(_CARD) if n} | {w: n for n, w in enumerate(_ORD) if n} | {"twenty": 20, "twentieth": 20, "thirty": 30, "thirtieth": 30}


def _parse_day(words: list[str]) -> int | None:
    """"thirtieth" -> 30, "twenty first" -> 21, "twelve" -> 12; anything else None."""
    if not words or any(w not in _DAY_WORDS for w in words):
        return None
    if len(words) == 1:
        return _DAY_WORDS[words[0]]
    if len(words) == 2 and words[0] in ("twenty", "thirty") and _DAY_WORDS[words[1]] < 10:
        day = _DAY_WORDS[words[0]] + _DAY_WORDS[words[1]]
        return day if day <= 31 else None                          # "thirty eight" is not a day
    return None


def heard_day(text: str) -> tuple[int, int] | None:
    """(month, day) said in free speech ("... on twenty november", "november thirtieth", "twenty first of november"), or None when no day was said."""
    words = re.findall(r"[a-z]+", text.lower())
    for i, w in enumerate(words):
        if w not in _MONTHS:
            continue
        month = _MONTHS.index(w) + 1
        before = words[max(0, i - 3):i]
        if before and before[-1] == "of":
            before = before[:-1]
        for n in (2, 1):                                           # "twenty first" before "twenty"
            if len(before) >= n and (day := _parse_day(before[-n:])):
                return month, day
        for n in (2, 1):
            if (day := _parse_day(words[i + 1:i + 1 + n])):
                return month, day
    return None


_date_grammar: str | None = None


def date_grammar() -> str:
    """Every day of the year said the ways above, as a recogniser phrase list: used to read again just "on <day>", so a day the patient has no visit on is
    still recognised as that day (and not forced onto the nearest day that has one)."""
    global _date_grammar
    if _date_grammar is None:
        phrases = {p for month in range(1, 13) for day in range(1, 32) for p in spoken_dates(f"2024-{month:02d}-{day:02d}") if p.startswith("on ")}
        _date_grammar = json.dumps(sorted(phrases) + ["[unk]"])
    return _date_grammar


def _pretty_day(iso: str) -> str:
    d = date.fromisoformat(iso[:10])
    return f"{d.day} {_MONTHS[d.month - 1].capitalize()}"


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
    by_id = {e["id"]: e for e in entries}
    dated_forms = set()                                                                                          # not the short "last three digits" forms
    for e in entries:
        dated_forms.update(_entry_forms(e, has_word))
        dated_forms.add("patient " + spoken_digits(re.sub(r"\D", "", e["mrn"])))
    dated = 0
    for form, ids in by_form.items():
        if form not in dated_forms:
            continue
        days: dict[str, dict[str, dict[str, str]]] = {}
        for pid in sorted(set(ids)):
            for visit in (by_id[pid].get("visits") or [])[:2]:
                for when in spoken_dates(visit["date"]):
                    if all(has_word(w) for w in when.split()):
                        days.setdefault(when, {})[pid] = {"id": visit["id"], "when": _pretty_day(visit["date"]), "date": visit["date"][:10]}
        for when, visits in days.items():
            for verb in DATED_VERBS:
                if dated >= MAX_DATED_PHRASES:
                    break
                index[f"{verb} {form} {when}"] = {"action": "patient", "view": "visit", "patients": sorted(visits), "visits": visits}
                dated += 1
    # Used only for the seconds after "Hey Asha". The wake phrases stay in it, so saying "Hey Asha" again while it is listening still works.
    asha = ("asha", "asia", "ashe", "ash", "asher")
    session = [p for p, m in NAV.items() if m["action"] == "session"]
    phrases = (list(index) + ["start recording", "stop recording"] + [f"{h} {a}" for h in ("hey", "hay", "hi", "hello", "okay") for a in asha]
               + [f"hey {a} {p}" for a in asha for p in session])         # "Hey Asha, stop listening" in one breath, also while a listening session is on
    return json.dumps(sorted(set(phrases)) + ["[unk]"]), index


_LEADING_FILLER = {"the", "a", "an", "um", "uh", "er", "erm", "please", "now", "so", "and"}
_TRAILING_FILLER = {"please", "now", "thanks"}


def _trim_filler(text: str) -> str:
    """A stray "the" or "um" before a command, or "please" after it, is not part of the command ("the stop listening" is "stop listening")."""
    words = text.split()
    while words and words[0] in _LEADING_FILLER:
        words.pop(0)
    while words and words[-1] in _TRAILING_FILLER:
        words.pop()
    return " ".join(words)


def lookup(index: dict[str, dict[str, Any]], text: str) -> dict[str, Any] | None:
    text = re.sub(r"\s+", " ", text.replace("[unk]", " ")).strip().lower()
    if text.startswith(PREFIX + " "):
        text = text[len(PREFIX) + 1:]
    text = _trim_filler(text) or text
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
