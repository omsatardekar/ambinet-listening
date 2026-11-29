import { useCallback, useEffect, useState } from "react";
import { useNavigate, useSearchParams } from "react-router-dom";
import { Ban, Check, CheckCheck, Plus, Send, X } from "lucide-react";
import { api } from "../api";
import { ErrorBox, Modal, SelectField, Spinner, TextField, useToast } from "../components";
import { fmtShortDate } from "../lib";
import { Avatar, Badge, Btn, Card, cn, type Tone } from "../../mock/ui";
import { DoctorLayout, useAshaUi } from "./layout";
import { PatientSelect } from "./shared";
import type { ReferralItem } from "./types";

const STATUS: Record<ReferralItem["status"], [string, Tone]> = { pending: ["Pending", "warn"], approved: ["Approved", "info"], rejected: ["Rejected", "bad"], completed: ["Completed", "ok"], cancelled: ["Cancelled", "neutral"] };
const FILTERS: [string, string][] = [["", "All"], ["pending", "Pending"], ["approved", "Approved"], ["rejected", "Rejected"], ["completed", "Completed"]];
type Options = { specialties: string[]; doctors: { id: string; name: string; specialty: string | null }[] };

function NewReferral({ onClose, onSaved, patientId, initial }: { onClose: () => void; onSaved: () => void; patientId?: string; initial?: { specialty?: string; urgency?: string; reason?: string } }) {
  const [opts, setOpts] = useState<Options | null>(null);
  const [patient, setPatient] = useState<{ id: string; name: string } | null>(null);
  const [specialty, setSpecialty] = useState(initial?.specialty ?? "");
  const [doctor, setDoctor] = useState("");
  const [urgency, setUrgency] = useState<"routine" | "urgent">(initial?.urgency === "urgent" ? "urgent" : "routine");
  const [reason, setReason] = useState(initial?.reason ?? "");
  const [notes, setNotes] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  useEffect(() => { void api<Options>("/api/doctor/referrals/options").then(setOpts); }, []);
  useEffect(() => { if (patientId) void api<{ id: string; name: string }>(`/api/doctor/patients/${patientId}`).then((p) => setPatient({ id: p.id, name: p.name })); }, [patientId]);
  const doctors = (opts?.doctors ?? []).filter((d) => !specialty || d.specialty === specialty);
  const ok = patient && specialty && reason.trim().length >= 3;
  const save = async () => {
    if (!patient) return;
    setBusy(true); setError(null);
    try { await api("/api/doctor/referrals", { body: { patient_id: patient.id, to_specialty: specialty, to_doctor_id: doctor || null, urgency, reason, notes: notes || null } }); onSaved(); }
    catch (e) { setError(e instanceof Error ? e.message : "The referral could not be sent."); }
    finally { setBusy(false); }
  };
  useAshaUi((d) => { if (d.do === "confirm" && ok && !busy) void save(); if (d.do === "cancel") onClose(); });
  return (
    <Modal wide title="New referral" subtitle="Ask a colleague or a specialty to see this patient." onClose={onClose}>
      <div className="space-y-4">
        <div><span className="mb-1.5 block text-[12.5px] font-semibold text-ink-soft">Patient</span><PatientSelect value={patient} onChange={setPatient} /></div>
        <div className="grid gap-4 sm:grid-cols-2">
          <SelectField label="Refer to (specialty)" value={specialty} onChange={(e) => { setSpecialty(e.target.value); setDoctor(""); }}><option value="">Choose…</option>{(opts?.specialties ?? []).map((s) => <option key={s}>{s}</option>)}</SelectField>
          <SelectField label="Doctor (optional)" value={doctor} onChange={(e) => setDoctor(e.target.value)}><option value="">Any {specialty ? specialty.toLowerCase() : "available"} doctor</option>{doctors.map((d) => <option key={d.id} value={d.id}>{d.name}{d.specialty ? ` · ${d.specialty}` : ""}</option>)}</SelectField>
        </div>
        <div><span className="mb-1.5 block text-[12.5px] font-semibold text-ink-soft">Urgency</span>
          <div className="inline-flex rounded-xl bg-slate-100 p-1" role="radiogroup">{(["routine", "urgent"] as const).map((u) => <button key={u} type="button" role="radio" aria-checked={urgency === u} onClick={() => setUrgency(u)} className={cn("rounded-lg px-4 py-1.5 text-[13px] font-semibold capitalize transition", urgency === u ? (u === "urgent" ? "bg-rose-600 text-white" : "bg-white text-ink shadow-soft") : "text-ink-muted")}>{u}</button>)}</div></div>
        <TextField label="Reason for referral" value={reason} onChange={(e) => setReason(e.target.value)} maxLength={300} placeholder="For example: possible arrhythmia, needs an ECG review" />
        <label className="block"><span className="mb-1.5 block text-[12.5px] font-semibold text-ink-soft">Notes for the colleague (optional)</span>
          <textarea value={notes} onChange={(e) => setNotes(e.target.value)} rows={3} maxLength={2000} className="w-full rounded-xl bg-white px-3.5 py-2.5 text-[14px] ring-1 ring-inset ring-slate-300 focus:outline-none focus:ring-2 focus:ring-brand-500" /></label>
        {error && <p role="alert" className="text-[13px] font-medium text-rose-700">{error}</p>}
        <div className="flex justify-end gap-2 pt-2"><Btn variant="ghost" onClick={onClose}>Cancel</Btn><Btn icon={Send} disabled={!ok || busy} onClick={() => void save()}>{busy ? "Sending…" : "Send referral"}</Btn></div>
      </div>
    </Modal>
  );
}

export function ReferralsPage() {
  const navigate = useNavigate();
  const [params, setParams] = useSearchParams();
  const box = params.get("box") === "received" ? "received" : "sent";
  const [status, setStatus] = useState("");
  const [rows, setRows] = useState<ReferralItem[] | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [creating, setCreating] = useState(params.get("new") !== null);
  const [reject, setReject] = useState<ReferralItem | null>(null);
  const [note, setNote] = useState("");
  const [toast, toastNode] = useToast();

  const load = useCallback(() => { api<ReferralItem[]>(`/api/doctor/referrals?box=${box}&status=${status}`).then((r) => { setRows(r); setError(null); }).catch((e: unknown) => setError(e instanceof Error ? e.message : "Could not load referrals.")); }, [box, status]);
  useEffect(() => { setRows(null); load(); }, [load]);

  const act = async (path: string, body: unknown, done: string) => {
    try { await api(`/api/doctor/referrals/${path}`, { body: body ?? {} }); toast(done); load(); } catch (e) { toast(e instanceof Error ? e.message : "That did not work."); }
  };
  return (
    <DoctorLayout title="Referrals" crumbs={["Referrals"]}>
      {toastNode}
      <div className="mb-5 flex flex-wrap items-center gap-3">
        <div className="inline-flex rounded-xl bg-white p-1 shadow-soft ring-1 ring-hairline" role="tablist">
          {([["sent", "Sent by me"], ["received", "Received"]] as const).map(([id, label]) => <button key={id} type="button" role="tab" aria-selected={box === id} onClick={() => setParams(id === "sent" ? {} : { box: id })} className={cn("rounded-lg px-4 py-1.5 text-[13px] font-semibold transition", box === id ? "bg-navy-900 text-white" : "text-ink-muted hover:text-ink")}>{label}</button>)}
        </div>
        <div className="inline-flex flex-wrap gap-1" role="group" aria-label="Status">{FILTERS.map(([id, label]) => <button key={id} type="button" aria-pressed={status === id} onClick={() => setStatus(id)} className={cn("rounded-full px-3 py-1.5 text-[12.5px] font-semibold ring-1 ring-inset transition", status === id ? "bg-brand-50 text-brand-800 ring-brand-300" : "bg-white text-ink-muted ring-hairline hover:text-ink")}>{label}</button>)}</div>
        <div className="ml-auto"><Btn icon={Plus} onClick={() => setCreating(true)}>New referral</Btn></div>
      </div>
      {error && <ErrorBox message={error} onRetry={load} />}
      {!rows ? <Spinner /> : rows.length === 0 ? <Card className="p-10 text-center text-[14px] text-ink-muted">{box === "sent" ? "You have not sent any referrals yet." : "No referrals have been sent to you."}</Card> : (
        <div className="space-y-3">
          {rows.map((r) => (
            <Card key={r.id} className="p-5">
              <div className="flex flex-wrap items-start gap-4">
                <Avatar name={r.patient?.name ?? "?"} size={44} />
                <div className="min-w-0 flex-1">
                  <div className="flex flex-wrap items-center gap-2">
                    <button type="button" onClick={() => r.patient && navigate(`/doctor/patients/${r.patient.id}`)} className="text-[15px] font-bold text-ink hover:text-brand-700">{r.patient?.name}</button>
                    <Badge tone={STATUS[r.status][1]} dot>{STATUS[r.status][0]}</Badge>{r.urgency === "urgent" && <Badge tone="bad">Urgent</Badge>}
                  </div>
                  <p className="mt-1 text-[13.5px] text-ink-soft">{r.reason}</p>
                  <p className="mt-1 text-[12.5px] text-ink-muted">{r.direction === "sent" ? <>To <strong className="font-semibold text-ink-soft">{r.to_doctor?.name ?? `any ${r.to_specialty.toLowerCase()} doctor`}</strong></> : <>From <strong className="font-semibold text-ink-soft">{r.from_doctor.name}</strong></>} · {r.to_specialty} · sent {fmtShortDate(r.created_at)}{r.completed_at ? ` · completed ${fmtShortDate(r.completed_at)}` : r.decided_at ? ` · answered ${fmtShortDate(r.decided_at)}` : ""}</p>
                  {r.notes && <p className="mt-2 rounded-lg bg-slate-50 px-3 py-2 text-[12.5px] text-ink-soft">{r.notes}</p>}
                  {r.decision_note && <p className="mt-2 rounded-lg bg-amber-50 px-3 py-2 text-[12.5px] text-amber-900">Reply: {r.decision_note}</p>}
                </div>
                <div className="flex flex-wrap gap-2">
                  {r.can_decide && <><Btn icon={Check} onClick={() => void act(`${r.id}/decide`, { decision: "approve" }, "Referral approved. The patient is now on your list.")}>Approve</Btn><Btn variant="ghost" icon={X} onClick={() => { setReject(r); setNote(""); }}>Decline</Btn></>}
                  {r.can_complete && <Btn variant="soft" icon={CheckCheck} onClick={() => void act(`${r.id}/complete`, null, "Referral marked completed")}>Mark completed</Btn>}
                  {r.can_cancel && <Btn variant="ghost" icon={Ban} onClick={() => void act(`${r.id}/cancel`, null, "Referral cancelled")}>Cancel</Btn>}
                </div>
              </div>
            </Card>
          ))}
        </div>
      )}
      {creating && <NewReferral patientId={params.get("new") ?? undefined} initial={{ specialty: params.get("specialty") ?? undefined, urgency: params.get("urgency") ?? undefined, reason: params.get("reason") ?? undefined }} onClose={() => setCreating(false)} onSaved={() => { setCreating(false); toast("Referral sent"); setParams({}); load(); }} />}
      {reject && (
        <Modal title="Decline this referral?" subtitle={`${reject.patient?.name} · ${reject.to_specialty}`} onClose={() => setReject(null)}>
          <TextField label="Reply to the sender (optional)" value={note} onChange={(e) => setNote(e.target.value)} maxLength={300} placeholder="For example: no capacity this month" />
          <div className="mt-6 flex justify-end gap-2"><Btn variant="ghost" onClick={() => setReject(null)}>Keep it pending</Btn><Btn variant="dark" icon={X} onClick={() => { void act(`${reject.id}/decide`, { decision: "reject", note }, "Referral declined"); setReject(null); }}>Decline</Btn></div>
        </Modal>
      )}
    </DoctorLayout>
  );
}
