"""Suggested corrections for a SOAP draft: "originally it says this, it should say that", for the points the note flags as needing the doctor's confirmation.

The model that writes the notes is asked to compare the draft with the conversation and propose exact replacement text for single fields. Every suggestion is
checked here before it is shown: the field must exist, must be plain text and the new text must differ. If no model is available, the flagged points are still shown,
each next to the field it most likely concerns, so the doctor can edit it directly. Nothing is ever applied without the doctor pressing Apply.
"""
from __future__ import annotations

import difflib
import json
import logging
import re
from typing import Any

logger = logging.getLogger("ambient_demo.webapp.suggest")
HIDDEN = {"encounter", "clinician_review", "note_type"}
SKIP_KEYS = {"number", "problem_number", "ref"}
MAX_ITEMS = 12
NAMES = {"hpi": "History of present illness", "hpi_elements": "History details", "icd10_suggestion": "ICD-10 suggestion"}

SYSTEM = (
    "You help a clinician finish a SOAP progress note that was drafted from a recorded conversation. You are given the note as a list of editable text fields (each with a path), "
    "the points the draft says need the clinician's confirmation, and the conversation. For each point where the conversation settles the matter, find the exact words in ONE field "
    "that are wrong or unsupported and give the replacement words. Copy `original` exactly, character for character, from that field (the shortest phrase or sentence that is wrong, not the whole field). "
    "`corrected` is the text that should replace it, using only facts stated in the conversation; never invent values, doses, dates or findings. If the conversation does not settle a point, "
    "or no wording in a single field should change, give no entry for it. Fix content only (a wrong name, dose, frequency, duration, location, status or timing, or something stated that the conversation does not support); "
    "never suggest changes of style, capital letters, punctuation or grammar. Copy `topic` exactly as written in the point you are answering. "
    'Answer with one JSON object only: {"suggestions":[{"path":"<exact path from the list>","original":"<exact words in that field>","corrected":"<replacement words>","reason":"<one short sentence>","topic":"<the point it answers>"}]}'
)


def leaves(note: dict[str, Any]) -> list[dict[str, str]]:
    """Every editable piece of text: path, a readable label, current value."""
    out: list[dict[str, str]] = []

    def walk(node: Any, path: list[str], labels: list[str]) -> None:
        if isinstance(node, str):
            if node.strip():
                out.append({"path": ".".join(path), "label": " · ".join(labels[1:]) or labels[0], "value": node})
        elif isinstance(node, list):
            for i, item in enumerate(node):
                walk(item, [*path, str(i)], [*labels[:-1], f"{labels[-1]} {i + 1}"])
        elif isinstance(node, dict):
            for k, v in node.items():
                if (not path and k in HIDDEN) or k in SKIP_KEYS:
                    continue
                walk(v, [*path, k], [*labels, NAMES.get(k, k.replace("_", " ").capitalize())])

    walk(note, [], [])
    return out


def _words(text: str) -> set[str]:
    return {w for w in re.findall(r"[a-z]{4,}", text.lower())}


def _trivial(old: str, new: str) -> bool:
    """A change of capital letters, punctuation or a word or two of style is not a correction."""
    squash = lambda t: re.sub(r"[^a-z0-9]+", " ", t.lower()).strip()      # noqa: E731
    a, b = squash(old), squash(new)
    return a == b or (difflib.SequenceMatcher(None, a, b).ratio() >= 0.9 and re.findall(r"\d+", a) == re.findall(r"\d+", b))


def _candidates(ref: str, fields: list[dict[str, str]]) -> list[dict[str, str]]:
    """The fields a point refers to, from its reference such as ``medications[2]`` or ``chief_complaint``."""
    m = re.match(r"\s*([a-z_]+)(?:\[(\d+)\])?", (ref or "").lower())
    if not m:
        return []
    name, idx = m.group(1), m.group(2)
    prefixes = {"chief_complaint": ["subjective.chief_complaint"], "medications": [f"subjective.medications.{idx}."] if idx else ["subjective.medications"],
                "physical_exam": [f"objective.physical_exam.{idx}."] if idx else ["objective.physical_exam"], "allergies": ["subjective.allergies"], "vitals": ["objective.vital_signs"],
                "vital_signs": ["objective.vital_signs"], "symptoms": ["subjective.hpi", "subjective.review_of_systems"], "review_of_systems": ["subjective.review_of_systems"],
                "assessment": ["assessment"], "problems": ["assessment.problems"], "plan": ["plan"]}.get(name, [])
    return [f for f in fields if any(f["path"] == p or f["path"].startswith(p) for p in prefixes)]


def _best_sentence(text: str, target: set[str]) -> str:
    """The sentence of a field that shares the most words with a point to confirm (the whole text when it is short)."""
    parts = [p.strip() for p in re.split(r"(?<=[.!?;])\s+", text) if p.strip()]
    if len(parts) <= 1:
        return text
    return max(parts, key=lambda p: len(target & _words(p)))


def flagged_fields(note: dict[str, Any]) -> list[dict[str, Any]]:
    """Without a model: each point to confirm, matched to the field that shares the most words with it (or none)."""
    fields = leaves(note)
    items = (note.get("clinician_review") or {}).get("items_to_verify") or []
    out = []
    for n, it in enumerate(items[:MAX_ITEMS]):
        target = _words(f"{it.get('topic', '')} {it.get('reason', '')}")
        pool = _candidates(str(it.get("ref", "")), fields)
        best = max(pool or fields, key=lambda f: len(target & _words(f["label"] + " " + f["value"])), default=None)
        score = len(target & _words(best["label"] + " " + best["value"])) if best else 0
        hit = best if best and (pool or score >= 2) else None
        out.append({"id": f"p{n}", "path": hit["path"] if hit else None, "label": hit["label"] if hit else None, "current": hit["value"] if hit else None,
                    "snippet": _best_sentence(hit["value"], target) if hit else None, "replacement": None, "suggested": None, "reason": it.get("reason", ""), "topic": it.get("topic", ""), "source": "review"})
    return out


def _parse(text: str) -> list[dict[str, Any]]:
    text = re.sub(r"^```(?:json)?|```$", "", text.strip(), flags=re.M).strip()
    start, end = text.find("{"), text.rfind("}")
    if start < 0 or end <= start:
        return []
    data = json.loads(text[start:end + 1])
    items = data.get("suggestions") if isinstance(data, dict) else None
    return [i for i in items if isinstance(i, dict)] if isinstance(items, list) else []


def conversation_text(transcript: dict[str, Any] | None, limit: int = 24000) -> str:
    lines = []
    for u in (transcript or {}).get("utterances") or []:
        if isinstance(u, dict) and u.get("text"):
            lines.append(f"{str(u.get('role') or 'SPEAKER').title()}: {u['text']}")
    return "\n".join(lines)[:limit]


def build(note: dict[str, Any], transcript: dict[str, Any] | None, call_model) -> dict[str, Any]:
    """{"status": "ready", "items": [...], "model": bool}. ``call_model(system, user)`` returns the model's text; any failure falls back to the flagged points."""
    fields = leaves(note)
    by_path = {f["path"]: f for f in fields}
    items: list[dict[str, Any]] = []
    answered_topics: set[str] = set()
    used_model = False
    try:
        user = json.dumps({"fields": fields, "points_to_confirm": (note.get("clinician_review") or {}).get("items_to_verify") or [], "conversation": conversation_text(transcript)},
                          ensure_ascii=False, separators=(",", ":"))
        for raw in _parse(call_model(SYSTEM, user)):
            path = raw.get("path")
            f = by_path.get(path) if isinstance(path, str) else None
            if f is None:
                continue
            original, corrected = raw.get("original"), raw.get("corrected")
            if isinstance(original, str) and isinstance(corrected, str) and original.strip() and original in f["value"]:
                snippet, replacement = original, corrected
                new = f["value"].replace(original, corrected, 1)
            elif isinstance(raw.get("suggested"), str):                          # a whole-field answer is still accepted
                snippet, replacement, new = f["value"], raw["suggested"].strip(), raw["suggested"].strip()
            else:
                continue
            if not new.strip() or new.strip() == f["value"].strip() or len(new) > 3000 or any(i["path"] == path and i["snippet"] == snippet for i in items):
                continue
            if _trivial(snippet, replacement):
                answered_topics.add(str(raw.get("topic") or "").strip().lower())          # a style-only change settles that point: nothing to correct
                continue
            items.append({"id": f"s{len(items)}", "path": path, "label": f["label"], "current": f["value"], "snippet": snippet, "replacement": replacement, "suggested": new.strip(),
                          "reason": str(raw.get("reason") or "")[:300], "topic": str(raw.get("topic") or "")[:120], "source": "model"})
            if len(items) >= MAX_ITEMS:
                break
        used_model = True
    except Exception as exc:                                         # noqa: BLE001  (type only: the message could contain patient text)
        logger.warning("Suggested corrections are not available from the model (%s); showing the flagged points", type(exc).__name__)
    answered = {i["topic"].strip().lower() for i in items} | answered_topics
    for flag in flagged_fields(note):
        if not used_model or flag["topic"].strip().lower() not in answered:
            items.append({**flag, "id": f"p{len([i for i in items if i['source'] == 'review'])}"})
    return {"status": "ready", "model": used_model, "items": items}
