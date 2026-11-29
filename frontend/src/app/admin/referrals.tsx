import { useMemo, useState } from "react";
import { ArrowRight, Check, Repeat2, Search, ShieldCheck, X } from "lucide-react";
import { api } from "../api";
import { ErrorBox, formatWhen, Modal, SelectField, Spinner, useToast } from "../components";
import { Avatar, Badge, Btn, Card, cn, type Tone } from "../../mock/ui";
import { AdminLayout, FIELD, StaffTag, useLoad, Warn } from "./layout";
import type { ReferralRow, Staff } from "./types";

type Data = { counts: Record<string, number>; items: ReferralRow[]; doctors: Staff[] };
const STATUS: Record<string, [string, Tone]> = { pending: ["Waiting for approval", "warn"], approved: ["Approved", "ok"], completed: ["Completed", "ok"], rejected: ["Rejected", "bad"], cancelled: ["Cancelled", "neutral"] };
const FILTERS: [string, string][] = [["", "All"], ["pending", "Pending"], ["approved", "Approved"], ["completed", "Completed"], ["rejected", "Rejected"], ["cancelled", "Cancelled"]];

type Action = { kind: "approve" | "reject" | "reassign"; r: ReferralRow };

function ActionModal({ action, doctors, onClose, onDone }: { action: Action; doctors: Staff[]; onClose: () => void; onDone: (message: string) => void }) {
  const { kind, r } = action;
  const choices = doctors.filter((d) => d.id !== r.from?.id);
  const suggested = r.to?.id ?? choices.find((d) => d.specialty === r.to_specialty)?.id ?? "";
  const [doctorId, setDoctorId] = useState(suggested);
  const [note, setNote] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const target = choices.find((d) => d.id === doctorId);
  const go = async () => {
    setBusy(true); setError(null);
    try {
      if (kind === "reassign") await api(`/api/admin/referrals/${r.id}/reassign`, { body: { to_doctor_id: doctorId, note } });
      else await api(`/api/admin/referrals/${r.id}/decide`, { body: { decision: kind, note, to_doctor_id: kind === "approve" ? doctorId || null : null } });
      onDone(kind === "approve" ? `Approved. ${target?.name ?? "The doctor"} can now read ${r.patient?.name ?? "the patient"}'s signed notes` : kind === "reject" ? "Referral rejected" : `Reassigned to ${target?.name}`);
    } catch (e) { setError(e instanceof Error ? e.message : "That did not work."); setBusy(false); }
  };
  const title = kind === "approve" ? "Approve this referral" : kind === "reject" ? "Reject this referral" : "Reassign this referral";
  const needsDoctor = kind !== "reject";
  return (
    <Modal title={title} subtitle={r.patient ? `${r.patient.name} · ${r.patient.mrn} · ${r.to_specialty}` : r.to_specialty} onClose={onClose}>
      <div className="space-y-4">
        {error && <Warn>{error}</Warn>}
        <p className="rounded-xl bg-slate-50 px-4 py-3 text-[13px] leading-relaxed text-ink-soft ring-1 ring-inset ring-hairline"><strong className="text-ink">Reason given:</strong> {r.reason}</p>
        {needsDoctor && <SelectField label={kind === "approve" ? "Receiving doctor" : "Send to"} value={doctorId} onChange={(e) => setDoctorId(e.target.value)} required>
          <option value="">Choose a doctor…</option>{choices.map((d) => <option key={d.id} value={d.id}>{d.name} · {d.staff_code}{d.specialty ? ` · ${d.specialty}` : ""}{d.specialty === r.to_specialty ? " (matches the specialty)" : ""}</option>)}</SelectField>}
        {kind === "approve" && target && <p className="flex gap-2 rounded-xl bg-emerald-50 px-4 py-3 text-[13px] leading-relaxed text-emerald-900 ring-1 ring-inset ring-emerald-200"><ShieldCheck className="mt-0.5 h-4 w-4 shrink-0" aria-hidden /><span><strong>{target.name}</strong> ({target.staff_code}) will get read access to {r.patient?.name}'s signed notes automatically. They cannot change anything.</span></p>}
        <label className="block"><span className="mb-1.5 block text-[12.5px] font-semibold text-ink-soft">Note {kind === "reject" ? "(the doctor will see it)" : "(optional)"}</span>
          <textarea value={note} onChange={(e) => setNote(e.target.value)} maxLength={300} rows={2} className="w-full rounded-xl bg-white p-3 text-[13.5px] text-ink ring-1 ring-inset ring-slate-300 focus:outline-none focus:ring-2 focus:ring-brand-500" /></label>
        <div className="flex justify-end gap-2"><button type="button" onClick={onClose} className="h-10 rounded-xl px-4 text-[13.5px] font-semibold text-ink-soft hover:bg-slate-100">Cancel</button>
          <button type="button" disabled={busy || (needsDoctor && !doctorId)} onClick={() => void go()} className={cn("h-10 rounded-xl px-5 text-[13.5px] font-semibold text-white disabled:opacity-50", kind === "reject" ? "bg-rose-600 hover:bg-rose-500" : "bg-brand-700 hover:bg-brand-600")}>{kind === "approve" ? "Approve" : kind === "reject" ? "Reject" : "Reassign"}</button></div>
      </div>
    </Modal>
  );
}

export function ReferralsPage() {
  const [status, setStatus] = useState("pending");
  const [q, setQ] = useState("");
  const { data, error, reload } = useLoad<Data>("/api/admin/referrals");
  const [action, setAction] = useState<Action | null>(null);
  const [toast, toastNode] = useToast();
  const rows = useMemo(() => (data?.items ?? []).filter((r) => (!status || r.status === status) && (!q.trim() || [r.patient?.name, r.patient?.mrn, r.from?.name, r.to?.name, r.to_specialty, r.reason].join(" ").toLowerCase().includes(q.trim().toLowerCase()))), [data, status, q]);
  return (
    <AdminLayout title="Referral management" crumbs={["Referral management"]}>
      {toastNode}
      <div className="mb-5 flex flex-wrap items-center gap-3">
        <div className="inline-flex flex-wrap gap-1" role="group" aria-label="Filter by status">
          {FILTERS.map(([id, label]) => <button key={id} type="button" aria-pressed={status === id} onClick={() => setStatus(id)} className={cn("inline-flex items-center gap-2 rounded-full px-3.5 py-1.5 text-[12.5px] font-semibold ring-1 ring-inset transition", status === id ? "bg-brand-50 text-brand-800 ring-brand-300" : "bg-white text-ink-muted ring-hairline hover:text-ink")}>{label}{data && <span className="tnum text-[11px] opacity-70">{id ? data.counts[id] : data.items.length}</span>}</button>)}
        </div>
        <label className="relative ml-auto min-w-[240px]"><Search className="pointer-events-none absolute left-3 top-3 h-4 w-4 text-ink-muted" aria-hidden /><input value={q} onChange={(e) => setQ(e.target.value)} placeholder="Search patient, doctor or reason" aria-label="Search referrals" className={cn(FIELD, "w-full pl-9")} /></label>
      </div>
      <p className="mb-4 max-w-3xl text-[13px] leading-relaxed text-ink-muted">A doctor refers a patient to a colleague or a specialty and gives a reason. You approve, reject or reassign it. When it is approved, the receiving doctor automatically gets read access to the patient's signed notes. The receiving doctor can also answer a referral; whoever answers first decides it.</p>
      {error && <ErrorBox message={error} onRetry={reload} />}
      {!data ? !error && <Spinner /> : rows.length === 0 ? (
        <Card className="p-12 text-center"><span className="mx-auto grid h-12 w-12 place-items-center rounded-2xl bg-emerald-50 text-emerald-600"><Check className="h-6 w-6" aria-hidden /></span><p className="mt-3 text-[15px] font-bold text-ink">{status === "pending" ? "Nothing is waiting for approval" : "No referrals here"}</p></Card>
      ) : (
        <div className="space-y-3">
          {rows.map((r) => {
            const [label, tone] = STATUS[r.status] ?? [r.status, "neutral" as Tone];
            return (
              <Card key={r.id} className={cn("p-5", r.status === "pending" && r.urgency === "urgent" && "ring-2 ring-rose-300")}>
                <div className="flex flex-wrap items-start gap-4">
                  <Avatar name={r.patient?.name ?? "?"} size={44} />
                  <div className="min-w-0 flex-1">
                    <div className="flex flex-wrap items-center gap-2"><p className="text-[15px] font-bold text-ink">{r.patient?.name ?? "Unknown patient"}</p><span className="tnum text-[12px] text-ink-muted">{r.patient?.mrn}</span><Badge tone={tone} dot>{label}</Badge>{r.urgency === "urgent" && <Badge tone="bad">Urgent</Badge>}<Badge tone="brand">{r.to_specialty}</Badge></div>
                    <p className="mt-2 flex flex-wrap items-center gap-2 text-[13px] text-ink-soft"><StaffTag s={r.from} /><ArrowRight className="h-4 w-4 text-slate-400" aria-hidden />{r.to ? <StaffTag s={r.to} /> : <span className="font-medium text-amber-700">No doctor chosen yet</span>}</p>
                    <p className="mt-2 text-[13.5px] leading-relaxed text-ink">{r.reason}</p>
                    {r.notes && <p className="mt-1 text-[12.5px] text-ink-muted">{r.notes}</p>}
                    {r.status !== "pending" && r.decided_at && <p className="mt-2 text-[12px] text-ink-muted">{r.status === "rejected" ? "Rejected" : "Answered"} by {r.decided_by ? `${r.decided_by.name} (${r.decided_by.staff_code})` : "someone"} · {formatWhen(r.decided_at)}{r.decision_note ? ` · “${r.decision_note}”` : ""}</p>}
                    <p className="mt-1 text-[12px] text-ink-muted">Sent {formatWhen(r.created_at)}</p>
                  </div>
                  {r.status === "pending" && data && (
                    <div className="flex flex-wrap gap-2">
                      <Btn icon={Check} onClick={() => setAction({ kind: "approve", r })}>Approve</Btn>
                      <Btn variant="ghost" icon={Repeat2} onClick={() => setAction({ kind: "reassign", r })}>Reassign</Btn>
                      <Btn variant="ghost" icon={X} onClick={() => setAction({ kind: "reject", r })}>Reject</Btn>
                    </div>
                  )}
                </div>
              </Card>
            );
          })}
        </div>
      )}
      {action && data && <ActionModal action={action} doctors={data.doctors} onClose={() => setAction(null)} onDone={(m) => { setAction(null); toast(m); reload(); }} />}
    </AdminLayout>
  );
}
