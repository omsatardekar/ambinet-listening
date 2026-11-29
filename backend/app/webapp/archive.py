"""Where everything produced for a visit is kept.

Each patient has their own storage container (``patient-100248`` for MRN ``PAT-100248``) and each visit has its own folder inside it:

    patient-100248/
        enc-20261128-9f3a1c2e/
            encounter.json          who, when, status, where the pipeline's own copies are
            audio.wav               the recording
            final_transcript.json   the review-ready conversation
            clinical_summary.json   the extracted clinical summary
            soap_note.json / .md    the SOAP draft
            signed_record.json      added when the doctor signs: the note, comments, signer and a fingerprint

A copy is also written to ``local_data/encounters/<encounter id>/`` on this machine (the data is test data and the recording stays local too).
The pipeline keeps writing to its own four containers exactly as before; nothing here changes that. If storage is not set up, or a write fails,
the visit is not blocked: the local copy exists and the status says so ("local_only" or "failed"), and it can be retried.
"""
from __future__ import annotations

import json
import logging
import os
import re
import shutil
from pathlib import Path
from typing import Any, Callable

from . import runtime
from .models import Encounter

logger = logging.getLogger("ambient_demo.webapp.archive")

JSON_TYPE = "application/json; charset=utf-8"


def container_name(mrn: str) -> str:
    """``PAT-100248`` -> ``patient-100248`` (storage container names: 3-63 lowercase letters, digits and hyphens)."""
    digits = re.sub(r"[^a-z0-9]+", "-", mrn.lower().removeprefix("pat-")).strip("-") or "unknown"
    return f"patient-{digits}"[:63]


def folder_name(enc: Encounter) -> str:
    return f"enc-{enc.started_at:%Y%m%d}-{enc.id[:8]}"


def _default_service() -> Any | None:
    """The storage account client, or None when storage is not configured (then only the local copy is written)."""
    account, key = os.getenv("AZURE_STORAGE_ACCOUNT_NAME", "").strip(), os.getenv("AZURE_STORAGE_ACCOUNT_KEY", "").strip()
    if not account or not key:
        return None
    from azure.storage.blob import BlobServiceClient

    return BlobServiceClient.from_connection_string(
        f"DefaultEndpointsProtocol=https;AccountName={account};AccountKey={key};EndpointSuffix=core.windows.net",
        connection_timeout=20, read_timeout=60, retry_total=3,
    )


# Tests replace this to avoid touching real storage.
service_factory: Callable[[], Any | None] = _default_service


def local_folder(enc: Encounter) -> Path:
    path = runtime.local_dir / enc.id
    path.mkdir(parents=True, exist_ok=True)
    return path


class Archive:
    """Writes the artifacts of one visit. ``ok`` stays true only while every storage write succeeds."""

    def __init__(self, enc: Encounter, mrn: str) -> None:
        self.enc, self.mrn = enc, mrn
        self.container = container_name(mrn)
        self.prefix = folder_name(enc)
        self.ok = True
        self.configured = False
        self._service = None
        self._container_client = None
        try:
            self._service = service_factory()
        except Exception:
            logger.exception("Could not set up the storage client")
            self.ok = False
        self.configured = self._service is not None

    # -- the container is created the first time something is written for the patient
    def _container(self) -> Any | None:
        if self._service is None:
            return None
        if self._container_client is None:
            client = self._service.get_container_client(self.container)
            try:
                if not client.exists():
                    client.create_container(metadata={"mrn": self.mrn})
            except Exception as exc:  # a parallel writer may have created it first
                if getattr(exc, "error_code", "") != "ContainerAlreadyExists":
                    raise
            self._container_client = client
        return self._container_client

    def put(self, name: str, data: bytes | dict | str) -> None:
        raw = data if isinstance(data, bytes) else (data if isinstance(data, str) else json.dumps(data, ensure_ascii=False, indent=2)).encode("utf-8")
        (local_folder(self.enc) / name).write_bytes(raw)
        try:
            client = self._container()
            if client is None:
                return
            from azure.storage.blob import ContentSettings

            ctype = JSON_TYPE if name.endswith(".json") else "text/markdown; charset=utf-8" if name.endswith(".md") else "application/octet-stream"
            client.get_blob_client(f"{self.prefix}/{name}").upload_blob(raw, overwrite=True, content_settings=ContentSettings(content_type=ctype))
        except Exception:
            logger.exception("Could not save %s to the patient's storage container", name)
            self.ok = False

    def copy_audio(self) -> None:
        """Copy the recording from the pipeline's audio container (same storage account, so the service copies it by itself)."""
        enc = self.enc
        local = runtime.voice.audio_path(enc.local_recording_id) if (runtime.voice is not None and enc.local_recording_id) else None
        if local is not None:
            try:
                shutil.copyfile(local, local_folder(enc) / "audio.wav")
            except OSError:
                logger.exception("Could not copy the local recording")
        if self._service is None or not enc.recording_no:
            return
        try:
            source = self._service.get_blob_client(os.getenv("AZURE_AUDIO_CONTAINER", "").strip(), f"{enc.recording_no}audio.wav")
            if not source.exists():
                return
            target = self._container().get_blob_client(f"{self.prefix}/audio.wav")
            target.start_copy_from_url(source.url)
        except Exception:
            logger.exception("Could not copy the recording into the patient's storage container")
            self.ok = False

    def result(self) -> tuple[str, str]:
        if not self.configured:
            return "local_only", "Saved on this computer. Cloud storage is not set up."
        return ("ok", "Saved in the patient's storage container.") if self.ok else ("failed", "Saved on this computer. The cloud copy could not be completed; it can be retried.")


def manifest(enc: Encounter, mrn: str, doctor_name: str) -> dict[str, Any]:
    return {
        "encounter_id": enc.id, "patient_mrn": mrn, "doctor": doctor_name, "status": enc.status, "reason": enc.reason, "source": enc.source,
        "started_at": enc.started_at.isoformat() + "Z", "signed_at": enc.signed_at.isoformat() + "Z" if enc.signed_at else None,
        "pipeline": {"run_id": enc.run_id, "recording_no": enc.recording_no, "extraction_job_id": enc.extraction_job_id, "soap_job_id": enc.soap_job_id},
        "files": sorted(p.name for p in local_folder(enc).iterdir() if p.is_file() and p.name != "encounter.json") if (runtime.local_dir / enc.id).exists() else [],
        "note_sha256": enc.note_sha256,
    }


def save_manifest(arch: Archive, doctor_name: str) -> None:
    arch.put("encounter.json", manifest(arch.enc, arch.mrn, doctor_name))
    arch.enc.archive_container, arch.enc.archive_prefix = arch.container, arch.prefix
    arch.enc.archive_status, arch.enc.archive_note = arch.result()
