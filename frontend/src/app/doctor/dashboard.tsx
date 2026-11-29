import { useCallback, useEffect, useState } from "react";
import { useNavigate } from "react-router-dom";
import { AnimatePresence, motion } from "framer-motion";
import { ArrowRight, CalendarCheck, CheckCircle2, Clock, FileText, ListChecks, Loader2, Mic, Send, ShieldCheck, Stethoscope, Users } from "lucide-react";
import { api } from "../api";
import { ErrorBox, Spinner } from "../components";
import { dayRange, fmtDay, fmtTime, localDateKey } from "../lib";
import { ConsentBadge } from "../frontdesk/shared";
import { Avatar, Badge, Card, CardHead, cn } from "../../mock/ui";
import { useAuth } from "../auth";
import { DoctorLayout } from "./layout";
import { EncBadge, SEX, useStartVisit } from "./shared";
import type { Dashboard, QueueItem, TaskItem } from "./types";

function greeting(): string {
  const h = new Date().getHours();
  return h < 12 ? "Good morning" : h < 17 ? "Good afternoon" : "Good evening";
}

function Kpi({ icon: Icon, label, value, sub, tone, onClick }: { icon: typeof Users; label: string; value: number | string; sub?: string; tone: string; onClick?: () => void }) {
  return (
    <button type="button" onClick={onClick} className="group text-left">
      <Card className="h-full p-5 transition group-hover:-translate-y-0.5 group-hover:shadow-lift">
        <div className="flex items-start justify-between">
          <span className={cn("grid h-10 w-10 place-items-center rounded-xl", tone)}><Icon className="h-5 w-5" aria-hidden /></span>
          <ArrowRight className="h-4 w-4 text-slate-300 opacity-0 transition group-hover:opacity-100" aria-hidden />
        </div>
        <p className="tnum mt-4 text-[30px] font-extrabold leading-none text-ink">{value}</p>
        <p className="mt-1.5 text-[12.5px] font-semibold text-ink-soft">{label}</p>
        {sub && <p className="mt-0.5 text-[11.5px] text-ink-muted">{sub}</p>}
      </Card>
    </button>
  );
}

const POSITION = ["Now", "Next", "Then", "Then"];

function QueueRow({ q, visit, onOpen }: { q: QueueItem; visit: ReturnType<typeof useStartVisit>; onOpen: () => void }) {
  const first = q.position === 0;
  const enc = q.encounter;
  const ready = q.status === "checked_in" || q.status === "in_room";
  const label = enc ? (enc.status === "review" ? "Review and sign" : "Continue visit") : "Start visit";
  const heading = first ? (q.status === "in_room" ? "Now seeing" : "Up next") : POSITION[q.position];
  return (
    <motion.li layout initial={{ opacity: 0, y: 8 }} animate={{ opacity: 1, y: 0 }} exit={{ opacity: 0, x: -24 }} transition={{ type: "spring", stiffness: 420, damping: 36 }}
      className={cn(first ? "bg-gradient-to-r from-brand-50 via-white to-white px-5 py-5" : "px-5 py-3.5")}>
      <div className="flex flex-wrap items-center gap-x-4 gap-y-3">
        <span className={cn("grid shrink-0 place-items-center rounded-xl text-center font-bold", first ? "h-12 w-16 bg-brand-600 text-[11px] uppercase tracking-wider text-white" : "h-9 w-16 bg-slate-100 text-[10.5px] uppercase tracking-wider text-ink-muted")}>{heading}</span>
        <Avatar name={q.patient.name} size={first ? 52 : 40} />
        <button type="button" onClick={onOpen} className="min-w-0 flex-1 text-left">
          <p className={cn("truncate font-bold text-ink hover:text-brand-700", first ? "text-[17px]" : "text-[14.5px]")}>{q.patient.name} <span className="font-normal text-ink-muted">· {q.patient.age} {SEX(q.patient.sex)}</span></p>
          <p className="truncate text-[12.5px] text-ink-muted">{q.reason || "No reason given"} · booked {fmtTime(q.scheduled_at)}</p>
        </button>
        <div className="flex flex-wrap items-center gap-2">
          {q.wait_min !== null && <Badge tone={q.wait_min >= 15 ? "warn" : "info"}><Clock className="h-3 w-3" aria-hidden /> waiting {q.wait_min} min</Badge>}
          {enc && <EncBadge status={enc.status} />}
          {!enc && q.status === "scheduled" && <Badge tone="neutral">Not arrived</Badge>}
          {q.consent !== "valid" && <ConsentBadge status={q.consent} />}
        </div>
        {(ready || enc) ? (
          <button type="button" disabled={visit.busy === q.id} onClick={() => void visit.start({ appointment_id: q.id }, q.id)}
            className={cn("inline-flex items-center gap-1.5 rounded-xl font-semibold text-white transition disabled:opacity-60", first ? "h-11 px-5 text-[14px]" : "h-9 px-3.5 text-[13px]", enc?.status === "review" ? "bg-ai-600 hover:bg-ai-700" : "bg-brand-600 hover:bg-brand-700")}>
            {visit.busy === q.id ? <Loader2 className="h-4 w-4 animate-spin" aria-hidden /> : <Stethoscope className="h-4 w-4" aria-hidden />}{label}
          </button>
        ) : <span className="w-[110px] text-right text-[12px] text-ink-faint">Waiting for check-in</span>}
      </div>
    </motion.li>
  );
}

const TASK_TONE: Record<string, string> = { review_soap: "bg-ai-50 text-ai-700", active_encounter: "bg-brand-50 text-brand-700", referral_reply: "bg-amber-50 text-amber-700", referral_followup: "bg-sky-50 text-sky-700", callback: "bg-emerald-50 text-emerald-700" };
export const taskTone = (kind: string) => TASK_TONE[kind] ?? "bg-slate-100 text-slate-600";

export function DashboardPage() {
  const { user } = useAuth();
  const navigate = useNavigate();
  const visit = useStartVisit();
  const [data, setData] = useState<Dashboard | null>(null);
  const [error, setError] = useState<string | null>(null);
  const day = localDateKey(new Date());

  const load = useCallback(() => {
    const { start, end } = dayRange(day);
    api<Dashboard>(`/api/doctor/dashboard?start=${encodeURIComponent(start)}&end=${encodeURIComponent(end)}`).then((d) => { setData(d); setError(null); }).catch((e: unknown) => setError(e instanceof Error ? e.message : "Could not load your dashboard."));
  }, [day]);
  useEffect(() => { load(); const t = window.setInterval(load, 10000); return () => window.clearInterval(t); }, [load]);

  const last = user?.full_name.replace(/^Dr\.?\s+/i, "").split(" ").slice(-1)[0] ?? "";
  const k = data?.kpis;
  return (
    <DoctorLayout title={`${greeting()}, Dr. ${last}`} crumbs={["Dashboard", fmtDay(day)]} active="dashboard">
      {visit.toastNode}
      {error && <div className="mb-5"><ErrorBox message={error} onRetry={load} /></div>}
      {!data || !k ? <Spinner label="Loading your day…" /> : (
        <>
          <div className="grid gap-4 sm:grid-cols-2 xl:grid-cols-6">
            <Kpi icon={CalendarCheck} label="Appointments today" value={k.appointments} sub={`${k.completed} completed`} tone="bg-brand-50 text-brand-700" onClick={() => navigate("/doctor/appointments")} />
            <Kpi icon={Clock} label="In the waiting room" value={k.waiting} sub={k.waiting ? "checked in, not yet seen" : "nobody waiting"} tone="bg-sky-50 text-sky-700" onClick={() => navigate("/doctor/appointments")} />
            <Kpi icon={Stethoscope} label="Active encounters" value={k.active} sub={k.active ? "recording or preparing" : "none open"} tone="bg-emerald-50 text-emerald-700" onClick={() => navigate("/doctor/active")} />
            <Kpi icon={FileText} label="SOAP notes to review" value={k.pending_review} sub={k.pending_review ? "waiting for your signature" : "all signed"} tone="bg-ai-50 text-ai-700" onClick={() => navigate("/doctor/notes")} />
            <Kpi icon={Send} label="Referrals pending" value={k.referrals_incoming + k.referrals_sent_pending} sub={`${k.referrals_incoming} for you · ${k.referrals_sent_pending} sent`} tone="bg-amber-50 text-amber-700" onClick={() => navigate("/doctor/referrals")} />
            <Kpi icon={ListChecks} label="Open tasks" value={k.tasks} sub={k.tasks ? "to do" : "nothing open"} tone="bg-rose-50 text-rose-700" onClick={() => navigate("/doctor/tasks")} />
          </div>

          <div className="mt-6 grid gap-6 xl:grid-cols-[1.7fr_1fr]">
            <Card>
              <CardHead title="Today's queue" hint="The next four patients. It updates by itself as visits finish." right={<Badge tone="brand" dot>Live</Badge>} />
              {data.queue.length === 0 ? (
                <div className="px-5 pb-10 pt-4 text-center"><span className="mx-auto grid h-12 w-12 place-items-center rounded-2xl bg-emerald-50 text-emerald-600"><CheckCircle2 className="h-6 w-6" aria-hidden /></span>
                  <p className="mt-3 text-[15px] font-bold text-ink">{k.appointments ? "That is everyone for today" : "No patients are booked for you today"}</p><p className="mt-1 text-[13px] text-ink-muted">{k.appointments ? "Every visit is done. Remaining notes are under “Notes to sign”." : "Walk-ins can be opened from the Patients page."}</p></div>
              ) : (
                <ul className="divide-y divide-hairline">
                  <AnimatePresence initial={false} mode="popLayout">
                    {data.queue.map((q) => <QueueRow key={q.id} q={q} visit={visit} onOpen={() => navigate(`/doctor/patients/${q.patient.id}`)} />)}
                  </AnimatePresence>
                </ul>
              )}
              <div className="flex items-center justify-between border-t border-hairline px-5 py-3 text-[12.5px] text-ink-muted">
                <span>{data.queue_more > 0 ? `${data.queue_more} more later today` : "No one else today"}</span>
                <button type="button" onClick={() => navigate("/doctor/appointments")} className="font-semibold text-brand-700 hover:underline">View full schedule</button>
              </div>
            </Card>

            <div className="space-y-6">
              <Card>
                <CardHead title="Your to-do list" right={<button type="button" onClick={() => navigate("/doctor/tasks")} className="text-[12.5px] font-semibold text-brand-700 hover:underline">All tasks</button>} />
                {data.tasks.length === 0 ? <p className="px-5 pb-6 text-[13.5px] text-ink-muted">Nothing to do right now.</p> : (
                  <ul className="space-y-1 px-3 pb-4">
                    {data.tasks.map((t: TaskItem) => (
                      <li key={t.id}><button type="button" disabled={!t.link} onClick={() => t.link && navigate(t.link)} className="flex w-full items-center gap-3 rounded-xl px-2 py-2.5 text-left transition hover:bg-slate-50">
                        <span className={cn("grid h-8 w-8 shrink-0 place-items-center rounded-lg", taskTone(t.kind))}><ListChecks className="h-4 w-4" aria-hidden /></span>
                        <span className="min-w-0 flex-1"><span className="block truncate text-[13.5px] font-semibold text-ink">{t.title}</span><span className="block truncate text-[12px] text-ink-muted">{t.patient?.name ?? "General"}{t.due_at ? ` · due ${fmtTime(t.due_at)}` : ""}</span></span>
                        {t.priority === "high" && <Badge tone="bad">Urgent</Badge>}</button></li>
                    ))}
                  </ul>
                )}
              </Card>
              {data.referrals.length > 0 && (
                <Card>
                  <CardHead title="Referrals waiting for you" right={<button type="button" onClick={() => navigate("/doctor/referrals?box=received")} className="text-[12.5px] font-semibold text-brand-700 hover:underline">Open</button>} />
                  <ul className="space-y-1 px-3 pb-4">
                    {data.referrals.map((r) => (
                      <li key={r.id} className="flex items-center gap-3 rounded-xl px-2 py-2.5"><Avatar name={r.patient?.name ?? "?"} size={34} /><span className="min-w-0 flex-1"><span className="block truncate text-[13.5px] font-semibold text-ink">{r.patient?.name}</span><span className="block truncate text-[12px] text-ink-muted">from {r.from_doctor.name} · {r.to_specialty}</span></span>{r.urgency === "urgent" && <Badge tone="bad">Urgent</Badge>}</li>
                    ))}
                  </ul>
                </Card>
              )}
              <Card className="relative overflow-hidden bg-gradient-to-br from-navy-900 to-navy-700 p-5 text-white ring-0">
                <div className="aurora -right-10 -top-10 h-40 w-40 bg-brand-500/50" />
                <p className="relative text-[11px] font-bold uppercase tracking-[0.16em] text-brand-300">Ambient assistant</p>
                <ul className="relative mt-3 space-y-2 text-[13px] text-slate-200">
                  <li className="flex gap-2"><Mic className="mt-0.5 h-4 w-4 shrink-0 text-brand-300" aria-hidden />“Hey Asha, next patient”</li>
                  <li className="flex gap-2"><Mic className="mt-0.5 h-4 w-4 shrink-0 text-brand-300" aria-hidden />“Hey Asha, start recording”</li>
                  <li className="flex gap-2"><ShieldCheck className="mt-0.5 h-4 w-4 shrink-0 text-emerald-400" aria-hidden />“Hey Asha, show summary of …”</li>
                </ul>
              </Card>
            </div>
          </div>
        </>
      )}
    </DoctorLayout>
  );
}
