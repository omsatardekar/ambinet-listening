

# 05 — Referrals: what is shared with the next doctor, who decides, and what about the patient's consent

Enforce "last two" on the server.
Choose which visits to share.
Time-limit the access.
Record a sharing consent when approving.
Make admin approval mandatory.



This document answers the questions people will ask about a **referral**:

- When Doctor A refers a patient to Doctor B, **what does Doctor B get to see?** How many visits? The recordings?
- Does the referral go to the **admin**? Can the admin choose or refuse?
- Do we have to ask the **patient** — in writing, or only orally?

Every answer below was checked in the code, and the sharing rules were **also tested by running the system** (section 4). Where the system does *not* do something, this document says so plainly — it is better that you say it than that they find it.

Code: `backend/app/webapp/doctor_extra.py` (doctor side), `admin_ops.py` (admin side), `doctor.py` (what a doctor may open), `models.py` (tables `referrals`, `patient_doctor_access`), screens `frontend/src/app/doctor/referrals.tsx` and `frontend/src/app/admin/referrals.tsx`.

---

## 1. The short answers (memorise these)

| Question | Answer |
|---|---|
| Is a referral **per visit**? | **No.** It is about the **patient**. Nothing like "share visit 3 and 4" exists. |
| What does the receiving doctor get? | **Read-only access to the patient's *signed* notes** ("shared" access). They also see the patient in their own patient list and can start **their own** visit with the patient. |
| How many visits can they see? | The patient chart shows their own visits **plus the last two signed visits of other doctors**. ⚠ **But** older signed visits can still be opened by direct link — see section 4. |
| Unsigned drafts? | **Never.** Another doctor can never open a visit that is still a draft, in progress, or processing. |
| Can they change anything of the first doctor's visits? | **No.** Every change is refused. |
| Recordings and transcripts? | They are part of a visit, so the same rule applies: **for signed visits, yes** — if the role may play recordings (permission `audio.view`, on by default) and the audio file is on that computer. Each play is written to the audit log. |
| Does it go to the admin? | **It can.** Both the **receiving doctor** and the **admin** can answer a referral. **Whoever answers first decides it.** It is not "admin only". |
| Can the admin choose or refuse? | **Yes.** Approve (and **choose the receiving doctor**), reject, or reassign to another doctor. The admin never sees the clinical content. |
| Is the **patient** asked? | **Not by the system.** No question, no tick-box, no notification, no record of an oral agreement. The only consent in the system is the **recording consent** signed at the front desk. See section 5. |
| Does the access ever end? | **Not automatically.** "Completed" does not remove it. Only the admin can unlink a doctor. |

---

## 2. The referral, step by step

### Step 1 — Doctor A creates it
*(Doctor panel → Referrals → "New referral", or the patient chart, or by voice: "Hey Asha, create a referral".)*

`POST /api/doctor/referrals`:

| Check | Detail |
|---|---|
| Permission | `referrals.create` (an admin can switch it off for the doctor role) |
| Patient | must be **on Doctor A's own list** (else 403 "This patient is not on your list.") |
| Specialty | must be one of: Cardiology, Dermatology, Endocrinology, ENT, Gastroenterology, General surgery, Neurology, Ophthalmology, Orthopedics, Physiotherapy, Psychiatry, Pulmonology, Radiology, Urology |
| To whom | **optional**: a **named colleague**, or **blank = any doctor of that specialty**. A doctor cannot refer to themselves. |
| Content | `urgency` (routine / urgent), `reason` (3–300 chars, required), `notes` (up to 2000 chars, optional) |

The referral is saved with status **`pending`** and the audit log gets `REFERRAL_CREATED`. **Nothing is shared yet.**

> **Important:** the receiving side sees **only**: patient name and record number, who sent it, specialty, urgency, reason and notes. The *notes* are free text written by Doctor A — so Doctor A decides what clinical detail travels in the referral text. The chart itself stays closed until the referral is approved.

### Step 2 — Who sees it

| Case | Who sees it as "received" |
|---|---|
| A **named** doctor was chosen | that doctor (and the admin) |
| **No** doctor chosen | **every active doctor of that specialty** (except the sender), and the admin |

The doctor's dashboard and menu show a count of pending incoming referrals.

### Step 3 — The decision (two possible deciders)

**(a) The receiving doctor** — `POST /api/doctor/referrals/{id}/decide` `{decision: approve|reject, note}`
- The sender **cannot** answer their own referral (403 `own_referral`).
- Only a **pending** referral can be answered (409 `already_decided`).
- **Approve:** status `approved`, `decided_by` = this doctor, and — the key step — a **shared access** row is added for them (`patient_doctor_access`, `access_type = shared`) if they do not have one yet. If the referral had no named doctor, this doctor **becomes** the receiving doctor. Audit: `REFERRAL_APPROVED`.
- **Reject:** status `rejected` — **no access is given.** Audit: `REFERRAL_REJECTED`.

**(b) The admin** — `POST /api/admin/referrals/{id}/decide` `{decision, note, to_doctor_id}`
- **Approve** requires a **receiving doctor** (the named one, or the admin picks; the screen lists doctors, highlighting the matching specialty). The sender cannot be the receiver. The server grants **shared** access to that doctor and records "read access granted" in the audit detail.
- **Reject:** nothing is shared.
- **Reassign** (`…/reassign`): while pending, send it to a different doctor instead (the specialty is updated to the new doctor's).
- The approval dialog tells the admin exactly what will happen: *"<doctor> will get read access to <patient>'s signed notes automatically. They cannot change anything."*
- Admin screen text: *"…whoever answers first decides it."*

So the honest picture is: **an admin is a safety net and an overseer, not a mandatory gate.** If the client wants admin approval to be *mandatory*, that is a small change (disable the doctor's approve button) — ask them.

### Step 4 — After approval

- The receiving doctor now sees the patient in **My patients** and can open the chart.
- They can **start their own visit** with the patient (normal rules: appointment checked in, **valid recording consent**, etc. — document 02).
- They can **"Mark completed"** the referral when done (`REFERRAL_COMPLETED`). This only changes the referral's status.
- The sender can **cancel** while it is still pending (`REFERRAL_CANCELLED`).

### Step 5 — What does *not* happen
- Access is **not removed** when the referral is completed or after any time period.
- The first doctor **stays the primary doctor**; the receiving doctor is "shared".
- The patient is **not notified**.

---

## 3. The two kinds of access (this is the heart of the sharing rule)

Table `patient_doctor_access` has one row per (patient, doctor) with `access_type`:

| | **primary** | **shared** |
|---|---|---|
| How it is created | the first doctor linked to the patient (registration, first booking, check-in) or set by the admin | an approved referral, a second doctor booked/checked in, or the admin linking a doctor |
| Patient in "My patients" | yes | yes |
| Chart history shown | **all** signed visits of the patient (any doctor) | **own visits + the last 2 signed visits of other doctors** |
| Can start own visits | yes | yes |
| Can read other doctors' **signed** notes by direct link | yes | yes (see section 4) |
| Can read **unsigned** visits of others | no | no |
| Can change another doctor's visit | no | no |

So the original doctor (primary) automatically sees the specialist's signed notes **in return**.

The admin can also manage this directly: `POST /api/admin/patients/{id}/doctors` (link, optionally make primary — logged `DOCTOR_MAPPED`) and `DELETE …/doctors/{doctor_id}` (unlink — logged `DOCTOR_UNMAPPED`; refused for the primary doctor, or while that doctor has a visit in progress with the patient).

---

## 4. What the receiving doctor can *really* open — tested

I checked this by running the real code in a test (a patient with **4 signed visits** by Doctor 1, one more still in review, and Doctor 2 given **shared** access):

| What Doctor 2 tried | Result |
|---|---|
| Patient chart → history list | shows **2** visits (the last two) and the label "history limited" |
| Open each of the **4** signed visits directly (by its link) | **all 4 open** (200) |
| Export the note of each of the 4 signed visits | **all 4 work** (200) |
| Open the visit still **in review** | **refused** (404, as if it did not exist) |
| Change anything on another doctor's visit | **refused** (404) |
| Start their own visit with the patient | **allowed** (201) |
| Play audio / read transcript of an old signed visit | the access check **passes**; the answer was "not available" only because the test had no audio/transcript files |

**What this means — say it exactly like this:**

> "The doctor's chart shows their own visits and the last two visits of other doctors, and reading is limited to **signed** notes. In the current version, the 'last two' is a **display limit in the chart**; the server rule is *any signed note of a patient the doctor is linked to*. Every note, transcript and recording opened is written to the audit log with who, what and when."

**Do not claim** that "the system only shares the last two visits" — that is true for what the screen shows, **not** for what the server would allow if someone typed an older visit's address. If the client wants a hard limit (or a choice of *which* visits to share), it is a small, well-defined change on the server — see section 7, options.

Also true and worth saying: **the audit log records it.** Opening a signed note (`NOTE_VIEWED`), a transcript (`TRANSCRIPT_VIEWED`), playing a recording (`AUDIO_PLAYED`), exporting (`NOTE_EXPORTED`) and viewing the chart (`CHART_VIEWED`) are logged with the doctor's id, the patient and the time. (Repeated views of the same thing within 15 minutes are logged once.)

---

## 5. Consent — what exists, and what does not

### What exists in the system
1. **Recording consent** (front desk, signed on screen, document 02): the patient (or a representative) signs that the visit may be **audio-recorded** so a note can be prepared.
   - Valid **365 days**; tied to a wording **version** (1.0); can be **withdrawn** at any time; **no valid consent → no check-in and no recording** (enforced by the server).
2. The wording itself says, among other points:
   - *"The recording, the transcript and the note are part of my confidential health record."*
   - *"My clinician reviews, edits and signs the note before it is final."*
   - *"**Only the clinicians involved in my care can see my record.**"*
   - consent lasts 12 months and may be withdrawn at any time.
3. A doctor can see a patient only if **linked** to them (`patient_doctor_access`); the admin, who manages links and approves referrals, **never sees** notes, transcripts or recordings.

### What does **not** exist
- **No separate consent for a referral or for sharing** with another doctor.
- **No question to the patient** when a referral is created or approved, **no notification** to the patient, and **no field to record that the patient agreed orally.**
- **Withdrawing the recording consent does not remove a doctor's access** to notes that already exist. It only stops **new** check-ins and recordings.
- The consent text is **draft demonstration wording** (`backend/app/webapp/consent_text.py`) and must be reviewed by the client's legal team before real use.

### So: written or oral?
**Neither is required or recorded by the software today.** The reasoning the current design rests on is: *a referred-to doctor is "a clinician involved in my care", and the signed consent already says only such clinicians can see the record.* Whether that is **enough** — or whether a separate, explicit consent to share with the receiving doctor (written, oral-and-documented, or none) is required — is a **legal and policy decision that depends on the country, the state and the organisation** (privacy and health-information law, and the clinic's own policy). **I cannot and should not decide that for the client.**

**A safe thing to say in the demo:**

> "Today the system relies on the recording consent the patient signs at the front desk, which says only the clinicians involved in their care can see the record. It does not collect a separate sharing consent and it does not store an oral agreement. If your policy requires one, we can add it: a sharing-consent step when the referral is approved, recorded with who asked, who agreed and when, and checked before access is granted. That wording and whether it must be written or can be oral is for your compliance team to decide; we make the system enforce whichever you choose."

Do **not** say "we ask the patient orally" — the system does not, and nothing would be recorded.

---

## 6. Everything the referral writes to the audit log

| Action | When |
|---|---|
| `REFERRAL_CREATED` | Doctor A sends it (detail: MRN and specialty) |
| `REFERRAL_APPROVED` / `REFERRAL_REJECTED` | receiving doctor **or** admin decides (admin's entry also names the receiving doctor and "read access granted") |
| `REFERRAL_REASSIGNED` | admin sends it to another doctor |
| `REFERRAL_COMPLETED` | the receiving doctor closes it |
| `REFERRAL_CANCELLED` | the sender cancels while pending |
| `DOCTOR_MAPPED` / `DOCTOR_UNMAPPED` | the admin links/unlinks a doctor to a patient directly |
| `CHART_VIEWED`, `NOTE_VIEWED`, `TRANSCRIPT_VIEWED`, `AUDIO_PLAYED`, `NOTE_EXPORTED` | every time another doctor opens something of the patient |

The admin's **Audit** screen filters by person, role, category (Referrals, Patient records, Visits and notes…) and patient, and can export.

---

## 7. If the client wants it stricter — options (nothing is changed yet)

These are **proposals for discussion**, not features that exist. Each is small and contained:

| Option | What it would do |
|---|---|
| **A. Enforce "last two" on the server** | a doctor with shared access can open only their own visits and the two most recent others', even by direct link |
| **B. Choose which visits to share** | the sender (or the admin) ticks the visits to share in the referral; access is then **per visit**, not per patient |
| **C. Time-limited access** | shared access ends when the referral is completed, or after N days; the admin can still extend |
| **D. Sharing consent** | the receptionist or doctor records the patient's agreement (written signature or "agreed orally by X on date") when the referral is approved; approval is refused without it |
| **E. Admin approval mandatory** | doctors can no longer approve; only the admin can |
| **F. Notify the patient** | a message or printed note that their record was shared with Dr X |
| **G. No recordings for shared doctors** | switch off `audio.view` for the doctor role, or make it primary-doctor only (the permission switch already exists in the admin panel) |

**Recommendation to present:** A + C + D are the usual combination for a clinic that has to answer a compliance question; G is already available today through the permissions screen.

---

## 8. Likely questions, with short answers

**"When a doctor makes a referral, does the other doctor immediately see the patient?"** No. The referral first waits (`pending`). Only after it is approved does the receiving doctor get read access to the patient's **signed** notes.

**"Who approves — the admin?"** The admin **can** (and chooses the receiving doctor). The receiving doctor **can also** accept. Whoever answers first decides. Rejecting gives no access.

**"How many visits does the other doctor see?"** In the chart: their own plus the last two signed visits by others. The system limit is *signed notes of that patient*; unsigned drafts are never shared. We are open about the difference between what the screen lists and what the server permits.

**"Do they get the recordings?"** They can, for signed visits, if recording playback is allowed for their role (it is by default; an admin can switch it off) and the audio is available. Every playback is logged.

**"Can the second doctor edit or delete the first doctor's notes?"** No. Reading only; every change is refused.

**"Does the patient have to agree?"** The system does not ask. The consent signed at the front desk says only clinicians involved in the patient's care can see the record. A separate agreement for sharing is a policy decision for the clinic; the system can be extended to require and record one.

**"What if the patient says no to sharing?"** Today there is no way to record that in the system; the clinic's staff would handle it by not creating or approving the referral, or the admin can unlink the doctor. A "sharing refused" flag is a possible addition.

**"What if the patient withdraws consent?"** Recording stops for that patient (no check-in, no new recording). Existing signed notes and the existing links are **not** deleted automatically.

**"Can the admin see the medical notes in the referral process?"** No. The admin sees the patient name, MRN, specialty, reason and notes of the referral, and nothing from the visits.

**"How do we know who looked at a patient's record?"** The audit log: who, what, which patient, when, from which IP.

**"What if we sent it to the wrong doctor?"** While pending, the sender can cancel or the admin can reassign. After approval, the admin can unlink the doctor from the patient.

**"Does a referral create an appointment?"** No. It only creates the right to read and to start a visit; the front desk books the appointment as usual.

---

## 9. Where to look in the code

| You want to show | Open |
|---|---|
| creating, deciding, completing, cancelling a referral (doctor side) | `backend/app/webapp/doctor_extra.py` (`create_referral`, `decide_referral`, `complete_referral`, `cancel_referral`) |
| admin approve / reject / reassign and the "read access granted" step | `backend/app/webapp/admin_ops.py` (`decide`, `reassign`, `_grant`) |
| link / unlink a doctor | `backend/app/webapp/admin_ops.py` (`map_doctor`, `unmap_doctor`) |
| "who may open which patient/visit" | `backend/app/webapp/doctor.py` (`_my_patient`, `_encounter`, `chart`) |
| primary / shared access creation | `backend/app/webapp/frontdesk.py` (`ensure_access`) |
| the tables | `backend/app/webapp/models.py` (`Referral`, `PatientDoctorAccess`) |
| the screens | `frontend/src/app/doctor/referrals.tsx`, `frontend/src/app/admin/referrals.tsx` |
| the consent wording | `backend/app/webapp/consent_text.py` |
| tests of these rules | `tests/test_webapp_doctor_extra.py`, `tests/test_webapp_admin_ops.py`, `tests/test_webapp_doctor.py` (`test_shared_doctor_reads_only_signed_notes_and_only_the_last_two`) |

**Next document:** `06` — security, roles, permissions, audit and storage (the full privacy picture). *(It was `05` in the earlier list; referrals took this number because you asked for it first.)*
