"""Optional lock for the recording and note-writing routes.

The original demo page (``/``) calls the pipeline, voice and model routes without signing in. When ``PIPELINE_REQUIRES_LOGIN=1`` is set in .env, those
routes (and the voice WebSocket) answer only to a signed-in doctor, which is what the web app (``/app.html``) uses. It is off by default so the
original demo page keeps working unchanged; turn it on for the demo and for any shared machine.
"""
from __future__ import annotations

import json
import os

from sqlalchemy.orm import Session

from . import security
from .db import get_engine
from .models import User

PROTECTED = ("/api/pipeline", "/api/extraction", "/api/soap", "/api/wake")


def enabled() -> bool:
    return os.getenv("PIPELINE_REQUIRES_LOGIN", "").strip().lower() in ("1", "true", "yes")


def _allowed(cookie_header: str) -> bool:
    token = None
    for part in cookie_header.split(";"):
        name, _, value = part.strip().partition("=")
        if name == security.COOKIE_NAME:
            token = value
    session = security.read_token(token)
    if session is None:
        return False
    with Session(get_engine()) as db:
        user = db.get(User, session[0])
        return bool(user and user.is_active and user.role == "doctor" and not user.must_change_password)


class PipelineLoginGate:
    """Pure ASGI middleware (works for normal requests and WebSockets alike)."""

    def __init__(self, app) -> None:
        self.app = app

    async def __call__(self, scope, receive, send) -> None:
        if scope["type"] in ("http", "websocket") and enabled() and scope["path"].startswith(PROTECTED):
            headers = {k.decode("latin-1"): v.decode("latin-1") for k, v in scope["headers"]}
            if not _allowed(headers.get("cookie", "")):
                if scope["type"] == "websocket":
                    await send({"type": "websocket.close", "code": 1008})
                    return
                body = json.dumps({"detail": "Please sign in as a doctor."}).encode()
                await send({"type": "http.response.start", "status": 401, "headers": [(b"content-type", b"application/json"), (b"content-length", str(len(body)).encode())]})
                await send({"type": "http.response.body", "body": body})
                return
        await self.app(scope, receive, send)
