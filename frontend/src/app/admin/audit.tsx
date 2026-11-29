import { useEffect, useMemo, useState } from "react";
import { useSearchParams } from "react-router-dom";
import { Download, Search } from "lucide-react";
import { ErrorBox, formatWhen, Spinner } from "../components";
import { Badge, Card, CardHead, cn, type Tone } from "../../mock/ui";
import { AdminLayout, FIELD, Pager, StaffTag, THEAD, Th, useLoad } from "./layout";
import type { AuditRow, Staff } from "./types";

const LABEL: Record<string, [string, Tone]> = {
  LOGIN_SUCCESS: ["Signed in", "ok"], LOGIN_FAILED: ["Failed sign-in", "warn"], LOGIN_BLOCKED_LOCKED: ["Sign-in blocked (locked)", "bad"], LOGOUT: ["Signed out", "neutral"],
  PASSWORD_CHANGED: ["Changed password", "info"], PASSWORD_RESET: ["Password reset", "info"], USER_CREATED: ["Created account", "brand"], USER_UPDATED: ["Updated account", "brand"],
  USER_DEACTIVATED: ["Deactivated account", "bad"], USER_ACTIVATED: ["Activated account", "ok"], PERMISSION_CHANGED: ["Changed a role permission", "info"],
  PATIENT_REGISTERED: ["Registered a patient", "brand"], PATIENT_UPDATED: ["Updated patient details", "brand"], PATIENT_CORRECTED: ["Corrected patient details", "brand"], PATIENT_VIEWED: ["Opened a patient record", "neutral"],
  PATIENT_DEACTIVATED: ["Deactivated a patient", "bad"], PATIENT_ACTIVATED: ["Reactivated a patient", "ok"], PATIENT_MERGED: ["Merged duplicate patients", "ai"], PATIENT_MERGED_AWAY: ["Record merged into another", "ai"],
  DOCTOR_MAPPED: ["Linked a doctor to a patient", "brand"], DOCTOR_UNMAPPED: ["Removed a doctor's access", "warn"], INSURANCE_VERIFIED: ["Verified insurance", "ok"], CHART_VIEWED: ["Opened a patient chart", "neutral"],
  ENCOUNTER_STARTED: ["Started an encounter", "brand"], ENCOUNTER_CANCELLED: ["Cancelled an encounter", "warn"], RECORDING_PROCESSED: ["Sent a recording for processing", "info"], RECORDING_FAILED: ["Transcription failed", "bad"],
  RECORDING_BLOCKED_NO_CONSENT: ["Recording blocked: no consent", "bad"], NOTE_DRAFT_READY: ["SOAP note drafted", "ai"], NOTE_VIEWED: ["Viewed a SOAP note", "neutral"], NOTE_EDITED: ["Edited a SOAP note", "info"],
  NOTE_SIGNED: ["Signed a SOAP note", "ok"], NOTE_EXPORTED: ["Exported a note", "info"], TRANSCRIPT_VIEWED: ["Viewed a transcript", "neutral"], AUDIO_PLAYED: ["Played a recording", "neutral"],
  CONSENT_COLLECTED: ["Collected recording consent", "ok"], CONSENT_RECORDED: ["Recorded a consent", "ok"], CONSENT_UPDATED: ["Updated a consent", "info"], CONSENT_WITHDRAWN: ["Consent withdrawn", "bad"],
  REFERRAL_CREATED: ["Created a referral", "brand"], REFERRAL_APPROVED: ["Approved a referral", "ok"], REFERRAL_REJECTED: ["Rejected a referral", "bad"], REFERRAL_REASSIGNED: ["Reassigned a referral", "info"],
  REFERRAL_COMPLETED: ["Completed a referral", "ok"], REFERRAL_CANCELLED: ["Cancelled a referral", "neutral"],
  APPOINTMENT_SCHEDULED: ["Booked an appointment", "brand"], APPOINTMENT_RESCHEDULED: ["Changed an appointment", "info"], APPOINTMENT_CHECK_IN: ["Checked a patient in", "ok"],
  APPOINTMENT_UNDO_CHECK_IN: ["Undid a check-in", "neutral"], APPOINTMENT_CANCEL: ["Cancelled an appointment", "bad"], APPOINTMENT_NO_SHOW: ["Marked a no-show", "warn"], AUDIT_EXPORTED: ["Exported the audit log", "info"],
};
export function actionLabel(action: string): [string, Tone] {
  return LABEL[action] ?? [action.toLowerCase().replace(/_/g, " ").replace(/^./, (c) => c.toUpperCase()), "neutral"];
}

const PAGE = 50;
const ROLE: Record<string, string> = { doctor: "Doctor", receptionist: "Front desk", admin: "Administrator" };

type Options = { people: Staff[]; categories: { id: string; label: string }[]; actions: string[] };

export function AuditPage() {
  const [params] = useSearchParams();
  const [f, setF] = useState({ q: "", actor_id: "", role: "", category: params.get("category") ?? "", action: params.get("action") ?? "", patient: params.get("patient") ?? "", from: "", to: "" });
  const [applied, setApplied] = useState(f);
  const [offset, setOffset] = useState(0);
  const options = useLoad<Options>("/api/admin/audit/options");
  const query = useMemo(() => {
    const p = new URLSearchParams();
    for (const [k, v] of Object.entries(applied)) if (v && k !== "from" && k !== "to") p.set(k, v);
    if (applied.from) p.set("start", new Date(`${applied.from}T00:00:00`).toISOString());
    if (applied.to) p.set("end", new Date(new Date(`${applied.to}T00:00:00`).getTime() + 86_400_000).toISOString());
    return p.toString();
  }, [applied]);
  const { data, error, reload } = useLoad<{ total: number; items: AuditRow[] }>(`/api/admin/audit?${query}&limit=${PAGE}&offset=${offset}`);
  useEffect(() => { setOffset(0); }, [query]);
  const apply = (e?: React.FormEvent) => { e?.preventDefault(); setApplied(f); };
  const set = (k: keyof typeof f) => (e: React.ChangeEvent<HTMLInputElement | HTMLSelectElement>) => setF({ ...f, [k]: e.target.value });
  const clear = () => { const blank = { q: "", actor_id: "", role: "", category: "", action: "", patient: "", from: "", to: "" }; setF(blank); setApplied(blank); };
  const filtered = Object.values(applied).some(Boolean);

  return (
    <AdminLayout title="Audit logs" crumbs={["Audit logs"]}>
      <Card>
        <CardHead title="Who did what, and when" hint="Written by the server for every action. Entries cannot be changed or deleted from the app."
          right={<a href={`/api/admin/audit/export?${query}`} download className="inline-flex h-10 items-center gap-2 rounded-xl bg-white px-4 text-[13px] font-semibold text-ink-soft ring-1 ring-inset ring-hairline hover:bg-slate-50"><Download className="h-4 w-4" aria-hidden />Export CSV</a>} />
        <form onSubmit={apply} className="grid gap-3 border-t border-hairline px-5 py-4 sm:grid-cols-2 xl:grid-cols-4">
          <label className="relative sm:col-span-2"><span className="sr-only">Search</span><Search className="pointer-events-none absolute left-3 top-3 h-4 w-4 text-ink-muted" aria-hidden />
            <input value={f.q} onChange={set("q")} placeholder="Search anything: name, staff ID, patient ID, detail" aria-label="Search the log" className={cn(FIELD, "w-full pl-9")} /></label>
          <select value={f.actor_id} onChange={set("actor_id")} aria-label="Person" className={FIELD}><option value="">Anyone</option>{options.data?.people.map((p) => <option key={p.id} value={p.id}>{p.staff_code} · {p.name}</option>)}</select>
          <select value={f.role} onChange={set("role")} aria-label="Role" className={FIELD}><option value="">Any role</option>{Object.entries(ROLE).map(([k, v]) => <option key={k} value={k}>{v}</option>)}</select>
          <select value={f.category} onChange={set("category")} aria-label="Type of activity" className={FIELD}><option value="">All activity</option>{options.data?.categories.map((c) => <option key={c.id} value={c.id}>{c.label}</option>)}</select>
          <select value={f.action} onChange={set("action")} aria-label="Exact action" className={FIELD}><option value="">Any action</option>{options.data?.actions.map((a) => <option key={a} value={a}>{actionLabel(a)[0]}</option>)}</select>
          <input value={f.patient} onChange={set("patient")} placeholder="Patient ID or name" aria-label="Patient" className={FIELD} />
          <div className="flex items-center gap-2"><input type="date" value={f.from} onChange={set("from")} aria-label="From date" className={cn(FIELD, "min-w-0 flex-1")} /><span className="text-ink-muted">to</span><input type="date" value={f.to} onChange={set("to")} aria-label="To date" className={cn(FIELD, "min-w-0 flex-1")} /></div>
          <div className="flex gap-2 sm:col-span-2 xl:col-span-4">
            <button type="submit" className="h-10 rounded-xl bg-navy-900 px-5 text-[13px] font-semibold text-white">Apply filters</button>
            {filtered && <button type="button" onClick={clear} className="h-10 rounded-xl px-4 text-[13px] font-semibold text-ink-soft hover:bg-slate-100">Clear</button>}
            <button type="button" onClick={reload} className="ml-auto h-10 rounded-xl px-4 text-[13px] font-semibold text-brand-700 hover:bg-brand-50">Refresh</button>
          </div>
        </form>
        {error ? <div className="p-5"><ErrorBox message={error} onRetry={reload} /></div> : !data ? <Spinner /> : (
          <>
            <div className="overflow-x-auto">
              <table className="w-full min-w-[860px] text-left text-[13.5px]">
                <thead><tr className={THEAD}><Th>When</Th><Th>Who</Th><Th>What</Th><Th>Patient</Th><Th>From</Th></tr></thead>
                <tbody className="divide-y divide-hairline">
                  {data.items.map((a) => { const [text, tone] = actionLabel(a.action); return (
                    <tr key={a.id} className="align-top hover:bg-slate-50/70">
                      <td className="tnum whitespace-nowrap px-5 py-3 text-ink-soft">{formatWhen(a.at)}</td>
                      <td className="px-3 py-3">{a.actor ? <><StaffTag s={a.actor} /><p className="text-[11.5px] text-ink-muted">{ROLE[a.actor.role]}</p></> : <span className="text-ink-muted">Not signed in</span>}</td>
                      <td className="px-3 py-3"><Badge tone={tone}>{text}</Badge>{(a.detail || a.subject) && <p className="mt-1 max-w-[380px] text-[12px] text-ink-muted">{a.subject ? <><StaffTag s={a.subject} /> · </> : null}{a.detail}</p>}</td>
                      <td className="px-3 py-3">{a.patient ? <><p className="font-semibold text-ink">{a.patient.name}</p><p className="tnum text-[11.5px] text-ink-muted">{a.patient.mrn}{a.patient.merged ? " · merged record" : ""}</p></> : <span className="text-ink-muted">–</span>}</td>
                      <td className="tnum px-5 py-3 text-ink-muted">{a.ip ?? ""}</td>
                    </tr>); })}
                  {data.items.length === 0 && <tr><td colSpan={5} className="px-5 py-14 text-center text-ink-muted">{filtered ? "No entries match these filters." : "Nothing recorded yet."}</td></tr>}
                </tbody>
              </table>
            </div>
            <Pager total={data.total} offset={offset} size={PAGE} onChange={setOffset} />
          </>
        )}
      </Card>
    </AdminLayout>
  );
}
