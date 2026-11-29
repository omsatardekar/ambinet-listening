import { useCallback, useEffect, useState } from "react";
import { useNavigate } from "react-router-dom";
import { ArrowRight, Clock, FileText, Loader2, Mic, ShieldCheck, Stethoscope, Users } from "lucide-react";
import { api } from "../api";
import { ErrorBox, Spinner } from "../components";
import { dayRange, fmtDay, fmtTime, localDateKey, relativeDay } from "../lib";
import { ApptBadge, ConsentBadge } from "../frontdesk/shared";
import { Avatar, Badge, Card, CardHead, cn } from "../../mock/ui";
import { useAuth } from "../auth";
import { DoctorLayout } from "./layout";
import { EncBadge, SEX, useStartVisit } from "./shared";
import type { DayAppt, Today } from "./types";

const Stat = ({ icon: Icon, label, value, tone }: { icon: typeof Users; label: string; value: number; tone: string }) => (
  <Card className="p-5">
    <span className={cn("grid h-10 w-10 place-items-center rounded-xl", tone)}><Icon className="h-5 w-5" aria-hidden /></span>
    <p className="tnum mt-4 text-[30px] font-extrabold leading-none text-ink">{value}</p>
    <p className="mt-1.5 text-[12.5px] font-medium text-ink-muted">{label}</p>
  </Card>
);

function greeting(): string {
  const h = new Date().getHours();
  return h < 12 ? "Good morning" : h < 17 ? "Good afternoon" : "Good evening";
}

export function Row({ a, onOpen, visit }: { a: DayAppt; onOpen: () => void; visit: ReturnType<typeof useStartVisit> }) {
  const enc = a.encounter;
  const ready = a.status === "checked_in" || a.status === "in_room";
  const label = enc ? (enc.status === "review" ? "Review and sign" : enc.status === "signed" ? "Open note" : "Continue visit") : "Start visit";
  return (
    <li className="group flex flex-wrap items-center gap-x-4 gap-y-2 px-5 py-3.5 transition hover:bg-slate-50/80">
      <span className="tnum w-[68px] text-[13px] font-bold text-ink-soft">{fmtTime(a.scheduled_at)}</span>
      <Avatar name={a.patient.name} size={40} />
      <button type="button" onClick={onOpen} className="min-w-0 flex-1 text-left">
        <p className="truncate text-[14.5px] font-semibold text-ink group-hover:text-brand-700">{a.patient.name} <span className="font-normal text-ink-muted">· {a.patient.age} {SEX(a.patient.sex)}</span></p>
        <p className="truncate text-[12.5px] text-ink-muted">{a.reason || "No reason given"}</p>
      </button>
      <div className="flex flex-wrap items-center gap-2">
        {enc ? <EncBadge status={enc.status} /> : <ApptBadge status={a.status} />}
        {a.consent !== "valid" && a.status !== "completed" && <ConsentBadge status={a.consent} />}
      </div>
      {ready || enc ? (
        <button type="button" disabled={visit.busy === a.id} onClick={() => void visit.start({ appointment_id: a.id }, a.id)}
          className={cn("inline-flex h-9 items-center gap-1.5 rounded-xl px-3.5 text-[13px] font-semibold text-white transition disabled:opacity-60", enc?.status === "review" ? "bg-ai-600 hover:bg-ai-700" : "bg-brand-600 hover:bg-brand-700")}>
          {visit.busy === a.id ? <Loader2 className="h-4 w-4 animate-spin" aria-hidden /> : <ArrowRight className="h-4 w-4" aria-hidden />}{label}
        </button>
      ) : <span className="w-[116px] text-right text-[12px] text-ink-faint">{a.status === "completed" ? "Done" : "Waiting for check-in"}</span>}
    </li>
  );
}

export function TodayPage() {
  const { user } = useAuth();
  const navigate = useNavigate();
  const visit = useStartVisit();
  const [data, setData] = useState<Today | null>(null);
  const [error, setError] = useState<string | null>(null);
  const day = localDateKey(new Date());

  const load = useCallback(() => {
    const { start, end } = dayRange(day);
    api<Today>(`/api/doctor/today?start=${encodeURIComponent(start)}&end=${encodeURIComponent(end)}`).then((d) => { setData(d); setError(null); }).catch((e: unknown) => setError(e instanceof Error ? e.message : "Could not load your day."));
  }, [day]);
  useEffect(() => { load(); const t = window.setInterval(load, 20000); return () => window.clearInterval(t); }, [load]);

  const last = user?.full_name.replace(/^Dr\.?\s+/i, "").split(" ").slice(-1)[0] ?? "";
  return (
    <DoctorLayout title={`${greeting()}, Dr. ${last}`} crumbs={["Today", fmtDay(day)]}>
      {visit.toastNode}
      {error && <div className="mb-5"><ErrorBox message={error} onRetry={load} /></div>}
      {!data ? <Spinner label="Loading your day…" /> : (
        <>
          <div className="grid gap-4 sm:grid-cols-2 xl:grid-cols-4">
            <Stat icon={Users} label="Patients today" value={data.stats.patients} tone="bg-brand-50 text-brand-700" />
            <Stat icon={Clock} label="Waiting" value={data.stats.waiting} tone="bg-sky-50 text-sky-700" />
            <Stat icon={Stethoscope} label="With you now" value={data.stats.in_room} tone="bg-emerald-50 text-emerald-700" />
            <Stat icon={FileText} label="Notes to sign" value={data.stats.notes_to_sign} tone="bg-ai-50 text-ai-700" />
          </div>
          <div className="mt-6 grid gap-6 xl:grid-cols-[1.7fr_1fr]">
            <Card>
              <CardHead title="Today's patients" hint="Open a visit, then just say “Hey Asha, start recording”." right={<Badge tone="brand" dot>Live</Badge>} />
              {data.appointments.length === 0 ? <p className="px-5 pb-8 pt-2 text-[14px] text-ink-muted">No patients are booked for you today.</p> : (
                <ul className="divide-y divide-hairline">{data.appointments.map((a) => <Row key={a.id} a={a} visit={visit} onOpen={() => navigate(`/doctor/patients/${a.patient.id}`)} />)}</ul>
              )}
            </Card>
            <div className="space-y-6">
              <Card className="relative overflow-hidden bg-gradient-to-br from-navy-900 to-navy-700 p-5 text-white ring-0">
                <div className="aurora -right-10 -top-10 h-40 w-40 bg-brand-500/50" />
                <p className="relative text-[11px] font-bold uppercase tracking-[0.16em] text-brand-300">Ambient assistant</p>
                <h3 className="relative mt-2 text-[18px] font-extrabold">Hands-free, by voice</h3>
                <ul className="relative mt-4 space-y-2.5 text-[13px] text-slate-200">
                  <li className="flex gap-2"><Mic className="mt-0.5 h-4 w-4 shrink-0 text-brand-300" aria-hidden />“Hey Asha, start recording”</li>
                  <li className="flex gap-2"><Mic className="mt-0.5 h-4 w-4 shrink-0 text-brand-300" aria-hidden />“Hey Asha, stop recording”</li>
                  <li className="flex gap-2"><ShieldCheck className="mt-0.5 h-4 w-4 shrink-0 text-emerald-400" aria-hidden />It listens inside an open visit. You can also upload a recording, or use the buttons as a fallback.</li>
                </ul>
              </Card>
              <Card>
                <CardHead title="Notes awaiting your signature" />
                {data.notes_to_sign.length === 0 ? <p className="px-5 pb-6 text-[13.5px] text-ink-muted">Nothing to sign right now.</p> : (
                  <ul className="space-y-1 px-3 pb-4">
                    {data.notes_to_sign.map((n) => (
                      <li key={n.id}><button type="button" onClick={() => navigate(`/doctor/visit/${n.id}`)} className="flex w-full items-center gap-3 rounded-xl px-2 py-2.5 text-left hover:bg-slate-50">
                        <Avatar name={n.patient?.name ?? "?"} size={34} /><div className="min-w-0 flex-1"><p className="truncate text-[13.5px] font-semibold text-ink">{n.patient?.name}</p><p className="truncate text-[12px] text-ink-muted">{n.chief_complaint || n.reason || "Visit"}</p></div>
                        <span className="text-[11.5px] text-ink-faint">{relativeDay(n.started_at)}</span></button></li>
                    ))}
                  </ul>
                )}
              </Card>
            </div>
          </div>
        </>
      )}
    </DoctorLayout>
  );
}
