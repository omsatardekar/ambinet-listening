"""Recording-consent wording, versioned. A patient's consent is tied to the version they signed.

DRAFT WORDING FOR DEMONSTRATION. Consent rules for audio recording differ by state and by organisation (some states need every party's consent),
so a clinic's legal team must review and replace this text before any real use. Add a new version here to require everyone to sign again.
"""
from __future__ import annotations

CONSENT_VERSIONS: dict[str, dict] = {
    "1.0": {
        "title": "Consent to audio recording for clinical documentation",
        "intro": "I agree that my visit with my clinician may be audio-recorded so that a written clinical note can be prepared. I understand that:",
        "points": [
            "The recording, the transcript and the note are part of my confidential health record.",
            "My clinician reviews, edits and signs the note before it is final.",
            "Only the clinicians involved in my care can see my record.",
            "This consent lasts for 12 months. I may withdraw it at any time by telling the front desk, and recording will stop from then on.",
        ],
    },
}
CURRENT_VERSION = "1.0"
VALID_DAYS = 365
