"""Handles to the existing pipeline pieces (run tracker, voice recorder, extraction and SOAP services).

backend/app/main.py fills this in at start-up. The web app only reads from these objects; it never changes how the pipeline, the recorder or the two
model services work. Tests put simple stand-ins here.
"""
from __future__ import annotations

from pathlib import Path
from typing import Any

progress: Any = None          # ProgressManager: .status(run_id), .result(run_id)
voice: Any = None             # WakeWordService: .audio_path(session_id)
extraction: Any = None        # ExtractionService: .store.load(job_id) / .store.read(job_id, name)
soap: Any = None              # SoapService: same
local_dir: Path = Path(__file__).resolve().parents[3] / "local_data" / "encounters"   # local copy of everything produced for each visit (testing)
