import type { Appt, ConsentInfo, InsuranceState } from "../types";
import type { SoapResult } from "../../soap/types";

export type EncStatus = "in_progress" | "processing" | "review" | "signed" | "cancelled";
export type ArchiveInfo = { status: "pending" | "ok" | "failed" | "local_only"; note: string | null; container: string | null; folder: string | null };
export type RunInfo = { status: string; percent: number; message: string; stage: string | null };

export type EncounterBrief = {
  id: string; status: EncStatus; reason: string; source: "ambient" | "upload" | null; started_at: string; signed_at: string | null; appointment_id: string | null;
  doctor: { id: string; name: string }; patient: { id: string; mrn: string; name: string; age: number; sex: string; dob: string } | null;
  chief_complaint: string | null; assessment_summary: string | null; local_recording_id: string | null;
  run_id: string | null; recording_no: string | null; extraction_job_id: string | null; soap_job_id: string | null; has_note: boolean; edited: boolean; duration_s: number | null; has_summary: boolean; has_transcript: boolean; archive: ArchiveInfo;
};
export type Encounter = EncounterBrief & { run: RunInfo | null; note: SoapResult | null; clinician_comments: string; note_sha256: string | null; signed_by: string | null; edits: { at: string; by: string; path: string; old: string; new: string }[] };

export type DayAppt = Appt & { encounter: { id: string; status: EncStatus } | null };
export type Today = {
  appointments: DayAppt[]; notes_to_sign: EncounterBrief[];
  stats: { patients: number; waiting: number; in_room: number; notes_to_sign: number };
};

export type MyPatient = {
  id: string; mrn: string; name: string; dob: string; age: number; sex: string; phone: string; insurance_provider: string | null; insurance: InsuranceState; consent: ConsentInfo;
  is_demo: boolean; last_visit: { signed_at: string | null; chief_complaint: string | null } | null;
  next_appointment: { id: string; scheduled_at: string; doctor: string | null; status: string } | null;
};
export type Chart = {
  id: string; mrn: string; name: string; dob: string; age: number; sex: string; phone: string; email: string | null; address_line: string | null; zip_code: string | null; emergency_name: string | null; emergency_phone: string | null; city: string | null; state: string | null; insurance_provider: string | null;
  insurance: InsuranceState; consent: ConsentInfo; primary_doctor: string | null; access_type: "primary" | "shared" | null; is_demo: boolean;
  open_encounter: EncounterBrief | null; upcoming: Appt[]; history: (EncounterBrief & { mine: boolean })[]; history_limited: boolean;
};

export type Transcript = {
  processing_status?: string; encounter_id?: string; review_flags?: unknown[];
  utterances?: { utterance_id?: string; start_seconds?: number | null; role?: string; canonical_speaker_id?: string; text?: string; attribution_status?: string }[];
};

export type QueueItem = DayAppt & { position: number; wait_min: number | null };
export type TaskItem = { id: string; kind: string; title: string; patient: { id: string; mrn: string; name: string } | null; link: string | null; due_at: string | null; priority: "high" | "normal"; auto: boolean };
export type ReferralItem = {
  id: string; patient: { id: string; mrn: string; name: string } | null; from_doctor: { id: string; name: string; specialty: string | null }; to_doctor: { id: string; name: string } | null; to_specialty: string;
  urgency: "routine" | "urgent"; reason: string; notes: string | null; status: "pending" | "approved" | "rejected" | "completed" | "cancelled"; decision_note: string | null;
  created_at: string; decided_at: string | null; completed_at: string | null; direction: "sent" | "received"; can_decide: boolean; can_complete: boolean; can_cancel: boolean;
};
export type Dashboard = {
  kpis: { appointments: number; completed: number; waiting: number; active: number; pending_review: number; referrals_incoming: number; referrals_sent_pending: number; tasks: number };
  queue: QueueItem[]; queue_more: number; tasks: TaskItem[]; referrals: ReferralItem[];
};
export type Analytics = {
  patients_seen: number; encounters: number; notes_generated: number; notes_signed: number; notes_waiting: number; avg_encounter_min: number | null; recorded_hours: number; hours_saved: number;
  edited_notes: number; no_shows: number; per_day: { date: string; count: number }[]; assumption: { manual_min: number; review_min: number };
};
