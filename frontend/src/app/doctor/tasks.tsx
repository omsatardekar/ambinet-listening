import { useCallback, useEffect, useState } from "react";
import { useNavigate, useSearchParams } from "react-router-dom";
import { Check, ListChecks, Plus, Trash2 } from "lucide-react";
import { api } from "../api";
import { ErrorBox, Modal, SelectField, Spinner, TextField, useToast } from "../components";
import { fmtDateTime } from "../lib";
import { Badge, Btn, Card, cn } from "../../mock/ui";
import { taskTone } from "./dashboard";
import { DoctorLayout, useAshaUi } from "./layout";
import { PatientSelect } from "./shared";
import type { TaskItem } from "./types";

const KIND: Record<string, string> = { review_soap: "SOAP review", active_encounter: "Open visit", referral_reply: "Referral", referral_followup: "Referral follow-up", callback: "Patient callback", followup: "Follow-up", custom: "Task" };
const FILTERS: [string, string][] = [["all", "All"], ["urgent", "Urgent"], ["review_soap", "SOAP reviews"], ["referral", "Referrals"], ["callback", "Callbacks"]];

function NewTask({ onClose, onSaved, initial }: { onClose: () => void; onSaved: () => void; initial?: { title?: string; patient?: { id: string; name: string } | null } }) {
  const [title, setTitle] = useState(initial?.title ?? "");
  const [kind, setKind] = useState("callback");
  const [patient, setPatient] = useState<{ id: string; name: string } | null>(initial?.patient ?? null);
  const [due, setDue] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const save = async () => {
    setBusy(true); setError(null);
    try { await api("/api/doctor/tasks", { body: { title, kind, patient_id: patient?.id ?? null, due_at: due ? new Date(due).toISOString() : null } }); onSaved(); }
    catch (e) { setError(e instanceof Error ? e.message : "The task could not be saved."); }
    finally { setBusy(false); }
  };
  useAshaUi((d) => { if (d.do === "confirm" && title.trim().length >= 2 && !busy) void save(); if (d.do === "cancel") onClose(); });
  return (
    <Modal title="New task" subtitle="Something you need to do for a patient." onClose={onClose}>
      <div className="space-y-4">
        <TextField label="What needs doing?" value={title} onChange={(e) => setTitle(e.target.value)} maxLength={160} placeholder="For example: call back with the blood test result" />
        <div className="grid gap-4 sm:grid-cols-2">
          <SelectField label="Type" value={kind} onChange={(e) => setKind(e.target.value)}><option value="callback">Patient callback</option><option value="followup">Follow-up</option><option value="custom">Other</option></SelectField>
          <TextField label="Due (optional)" type="datetime-local" value={due} onChange={(e) => setDue(e.target.value)} />
        </div>
        <div><span className="mb-1.5 block text-[12.5px] font-semibold text-ink-soft">Patient (optional)</span><PatientSelect value={patient} onChange={setPatient} optional /></div>
        {error && <p role="alert" className="text-[13px] font-medium text-rose-700">{error}</p>}
        <div className="flex justify-end gap-2 pt-2"><Btn variant="ghost" onClick={onClose}>Cancel</Btn><Btn icon={Plus} disabled={title.trim().length < 2 || busy} onClick={() => void save()}>Add task</Btn></div>
      </div>
    </Modal>
  );
}

export function TasksPage() {
  const navigate = useNavigate();
  const [rows, setRows] = useState<TaskItem[] | null>(null);
  const [filter, setFilter] = useState("all");
  const [error, setError] = useState<string | null>(null);
  const [params, setParams] = useSearchParams();
  const [creating, setCreating] = useState(params.get("new") !== null);
  const [toast, toastNode] = useToast();
  const load = useCallback(() => { api<TaskItem[]>("/api/doctor/tasks").then((r) => { setRows(r); setError(null); }).catch((e: unknown) => setError(e instanceof Error ? e.message : "Could not load your tasks.")); }, []);
  useEffect(() => { load(); }, [load]);

  const shown = (rows ?? []).filter((t) => filter === "all" || (filter === "urgent" ? t.priority === "high" : filter === "referral" ? t.kind.startsWith("referral") : filter === "callback" ? t.kind === "callback" || t.kind === "followup" : t.kind === filter));
  const done = async (t: TaskItem) => { try { await api(`/api/doctor/tasks/${t.id}/done`, { body: {} }); toast("Task done"); load(); } catch (e) { toast(e instanceof Error ? e.message : "That did not work."); } };
  const remove = async (t: TaskItem) => { try { await api(`/api/doctor/tasks/${t.id}`, { method: "DELETE" }); load(); } catch (e) { toast(e instanceof Error ? e.message : "That did not work."); } };
  return (
    <DoctorLayout title="Tasks" crumbs={["Tasks"]}>
      {toastNode}
      <div className="mb-5 flex flex-wrap items-center gap-3">
        <div className="inline-flex flex-wrap gap-1" role="group" aria-label="Filter">{FILTERS.map(([id, label]) => <button key={id} type="button" aria-pressed={filter === id} onClick={() => setFilter(id)} className={cn("rounded-full px-3.5 py-1.5 text-[12.5px] font-semibold ring-1 ring-inset transition", filter === id ? "bg-brand-50 text-brand-800 ring-brand-300" : "bg-white text-ink-muted ring-hairline hover:text-ink")}>{label}</button>)}</div>
        <p className="text-[12.5px] text-ink-muted">Reviews, open visits and referrals appear here by themselves.</p>
        <div className="ml-auto"><Btn icon={Plus} onClick={() => setCreating(true)}>New task</Btn></div>
      </div>
      {error && <ErrorBox message={error} onRetry={load} />}
      {!rows ? <Spinner /> : shown.length === 0 ? <Card className="p-12 text-center"><span className="mx-auto grid h-12 w-12 place-items-center rounded-2xl bg-emerald-50 text-emerald-600"><Check className="h-6 w-6" aria-hidden /></span><p className="mt-3 text-[15px] font-bold text-ink">You are all caught up</p><p className="mt-1 text-[13px] text-ink-muted">Nothing is waiting for you here.</p></Card> : (
        <Card className="divide-y divide-hairline">
          {shown.map((t) => (
            <div key={t.id} className="flex flex-wrap items-center gap-4 px-5 py-4">
              <span className={cn("grid h-10 w-10 shrink-0 place-items-center rounded-xl", taskTone(t.kind))}><ListChecks className="h-5 w-5" aria-hidden /></span>
              <div className="min-w-0 flex-1">
                <p className="text-[14.5px] font-semibold text-ink">{t.title}</p>
                <p className="text-[12.5px] text-ink-muted">{t.patient ? <button type="button" onClick={() => navigate(`/doctor/patients/${t.patient!.id}`)} className="font-semibold text-ink-soft hover:text-brand-700">{t.patient.name}</button> : "General"}{t.due_at ? ` · due ${fmtDateTime(t.due_at)}` : ""}</p>
              </div>
              <div className="flex flex-wrap items-center gap-2"><Badge tone="neutral">{KIND[t.kind] ?? "Task"}</Badge>{t.priority === "high" && <Badge tone="bad">{t.due_at ? "Overdue" : "Urgent"}</Badge>}</div>
              <div className="flex gap-2">
                {t.link && <Btn variant={t.auto ? "primary" : "ghost"} onClick={() => navigate(t.link!)}>Open</Btn>}
                {!t.auto && <><Btn variant="soft" icon={Check} onClick={() => void done(t)}>Done</Btn><button type="button" onClick={() => void remove(t)} aria-label="Delete task" className="grid h-10 w-10 place-items-center rounded-xl text-slate-400 transition hover:bg-rose-50 hover:text-rose-600"><Trash2 className="h-4 w-4" aria-hidden /></button></>}
              </div>
            </div>
          ))}
        </Card>
      )}
      {creating && <NewTask initial={{ title: params.get("title") ?? "", patient: params.get("patient") ? { id: params.get("patient")!, name: params.get("pname") ?? "Patient" } : null }} onClose={() => { setCreating(false); setParams({}); }} onSaved={() => { setCreating(false); setParams({}); toast("Task added"); load(); }} />}
    </DoctorLayout>
  );
}
