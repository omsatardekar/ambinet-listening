export type ConsentStatus = "valid" | "expired" | "outdated" | "withdrawn" | "missing";
export type InsuranceState = "verified" | "unverified" | "self_pay" | "none";
export type ApptStatus = "scheduled" | "checked_in" | "in_room" | "completed" | "cancelled" | "no_show";

export type ConsentInfo = {
  status: ConsentStatus; id: string | null; version: string | null; signed_at: string | null; valid_until: string | null;
  signed_by: string | null; signer_name: string | null; signature_png?: string | null;
};
export type PatientBrief = {
  id: string; mrn: string; first_name: string; last_name: string; name: string; dob: string; age: number; sex: string; phone: string;
  insurance_provider: string | null; insurance: InsuranceState; consent: ConsentInfo; is_demo: boolean;
  next_appointment: { id: string; scheduled_at: string; doctor: string | null; status: ApptStatus } | null;
  /** the last visit, when the patient list was searched */
  last_visit?: string | null;
};
export type ConsentRecord = {
  id: string; version: string; status: "active" | "withdrawn"; signed_at: string; expires_at: string; signed_by: string; signer_name: string;
  relationship: string | null; withdrawn_at: string | null; withdrawn_reason: string | null;
};
export type Appt = {
  id: string; scheduled_at: string; duration_min: number; reason: string; status: ApptStatus; checked_in_at: string | null;
  patient: { id: string; mrn: string; name: string; dob: string; age: number; phone: string; sex: string };
  doctor: { id: string; name: string; specialty: string | null };
  consent: ConsentStatus; insurance: InsuranceState;
};
export type PatientDetail = PatientBrief & {
  email: string | null; address_line: string | null; city: string | null; state: string | null; zip_code: string | null;
  emergency_name: string | null; emergency_phone: string | null; insurance_member_id: string | null; insurance_group: string | null;
  insurance_verified_at: string | null; primary_doctor: { id: string; name: string } | null; created_at: string;
  consents: ConsentRecord[]; appointments: Appt[];
};
export type Doctor = { id: string; name: string; specialty: string | null };
export type Options = {
  states: string[]; insurers: string[];
  consent: { version: string; valid_days: number; title: string; intro: string; points: string[] };
};
export type Summary = {
  booked: number; arrived: number; waiting: number;
  attention: { appointment_id: string; patient: Appt["patient"]; time: string; issues: { kind: string; label: string }[] }[];
};
