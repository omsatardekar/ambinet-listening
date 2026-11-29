import type { Role } from "../auth";

export type Staff = { id: string; name: string; staff_code: string | null; role: Role; specialty: string | null };
export type ConsentStatus = "valid" | "expiring" | "expired" | "outdated" | "withdrawn" | "missing";
export type ConsentView = {
  status: ConsentStatus; id: string | null; version: string | null; signed_at: string | null; valid_until: string | null; signed_by: string | null; signer_name: string | null;
  days_left: number | null; recording_enabled: boolean;
};
export type DoctorLink = Staff & { access_type: "primary" | "shared"; since: string | null };
export type PatientRow = {
  id: string; mrn: string; name: string; first_name: string; last_name: string; dob: string; age: number; sex: string; phone: string; city: string | null; state: string | null;
  is_active: boolean; merged_into_id: string | null; is_demo: boolean; consent: ConsentView; doctors: DoctorLink[]; visits: number; last_visit: string | null; created_at: string | null;
};
export type ConsentHistory = {
  id: string; version: string; status: "active" | "withdrawn"; signed_at: string; expires_at: string; signed_by: string; signer_name: string; relationship: string | null;
  source: "front_desk" | "admin_entry"; note: string | null; withdrawn_at: string | null; withdrawn_reason: string | null;
};
export type PatientDetail = PatientRow & {
  email: string | null; address_line: string | null; zip_code: string | null; emergency_name: string | null; emergency_phone: string | null;
  insurance_provider: string | null; insurance_member_id: string | null; insurance_group: string | null; signed_notes: number; open_visits: number;
  consents: ConsentHistory[];
  referrals: { id: string; from: Staff | null; to: Staff | null; specialty: string; status: string; urgency: string; created_at: string }[];
  appointments: { id: string; at: string; status: string; reason: string; doctor: Staff | null }[];
  merged_from: { id: string; mrn: string; name: string }[]; merged_into: { id: string; mrn: string; name: string } | null;
};
export type DupPair = { reason: string; a: PatientRow; b: PatientRow };

export type AuditRow = {
  id: string; at: string; action: string; category: string; actor: Staff | null; ip: string | null; detail: string | null;
  patient: { id: string; mrn: string; name: string; merged: boolean } | null; subject: Staff | null;
};
export type ReferralRow = {
  id: string; patient: { id: string; mrn: string; name: string } | null; from: Staff | null; to: Staff | null; to_specialty: string; urgency: "routine" | "urgent"; reason: string; notes: string | null;
  status: "pending" | "approved" | "rejected" | "completed" | "cancelled"; decision_note: string | null; decided_by: Staff | null; created_at: string; decided_at: string | null; completed_at: string | null;
};
export type Attention = { pending_referrals: number; consent_issues: number; locked_accounts: number; total: number };
export type DashboardData = {
  kpis: { doctors: number; receptionists: number; admins: number; patients: number; encounters: number; soap_generated: number; consent_signed: number; active_referrals: number };
  consent: { valid: number; expiring: number; expired: number; withdrawn: number; missing: number };
  today: { new_patients: number; new_encounters: number; notes_signed: number; appointments: number; new_referrals: number; pending_approvals: number; recordings_blocked: number; failed_sign_ins: number; consents_collected: number };
  attention: { kind: string; level: "bad" | "warn" | "neutral"; text: string; link: string }[];
  series: { date: string; visits: number; patients: number }[];
  recent: AuditRow[];
};
export type JobStats = { total: number; ok: number; warnings: number; failed: number; running: number; avg_seconds: number | null };
export type AiData = {
  sessions: { visits: number; ambient: number; uploaded: number; recorded_minutes: number; recording_now: number; processing: number; waiting_review: number; signed_today: number };
  usage: { days: number; transcripts: number; uploaded: number; ambient: number; avg_conversation_s: number | null; summaries: JobStats; soap: JobStats; recording_failures: number; notes_signed: number; edited_share: number | null; corrections_with_model: number; corrections_total: number };
  failures: { at: string; kind: string; code: string | null; message: string | null; patient: { mrn: string; name: string } | null; doctor: { name: string; staff_code: string | null } | null }[];
  failure_count: number;
  series: { date: string; transcripts: number; soap: number; failures: number }[];
  health: { key: string; label: string; ok: boolean; detail: string }[];
};
export type PermissionTable = { roles: ("doctor" | "receptionist")[]; items: { key: string; label: string; help: string; roles: string[]; values: Record<string, boolean> }[] };
