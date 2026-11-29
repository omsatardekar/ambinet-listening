import { useCallback, useEffect, useMemo, useState } from "react";
import { useNavigate } from "react-router-dom";
import { CalendarCheck, CheckCircle2, Clock, DoorOpen, LogIn, Search, ShieldAlert, Stethoscope, UserPlus, Users } from "lucide-react";
import { api } from "../api";
import { ErrorBox, Modal, Spinner } from "../components";
import { dayRange, fmtDay, fmtTime, localDateKey } from "../lib";
import { Avatar, Badge, Btn, Card, CardHead, cn } from "../../mock/ui";
import { FrontDeskLayout } from "./layout";
import { ConsentBadge, ConsentPanel } from "./shared";
import type { Summary } from "../types";

export type BoardDoctor = { id: string; name: string; staff_code: string | null; specialty: string | null; status: "busy" | "available"; current_patient: string | null; waiting: number; completed: number; booked: number; next: { at: string; patient: string } | null };
type Data = {
  counts: { patients: number; arrived: number; waiting: number; in_consultation: number; completed: number; expected: number; cancelled: number };
  queue: { id: string; position: number; patient: { id: string; mrn: string; name: string }; doctor: { id: string; name: string }; reason: string; checked_in_at: string; consent: string; insurance: string; wait_min: number }[];
  doctors: BoardDoctor[]; attention: Summary["attention"];
};

export function todayWindow() {
  const { start, end } = dayRange(localDateKey(new Date()));
  return `start=${encodeURIComponent(start)}&end=${encodeURIComponent(end)}`;
}

function Tile({ icon: Icon, label, value, tone, sub }: { icon: typeof Users; label: string; value: number | string; tone: string; sub?: string }) {
  return (
    <Card className="p-5">
      <span className={cn("grid h-10 w-10 place-items-center rounded-xl", tone)}><Icon className="h-5 w-5" aria-hidden /></span>
      <p className="tnum mt-4 text-[30px] font-extrabold leading-none text-ink">{value}</p>
      <p className="mt-1.5 text-[12.5px] font-semibold text-ink-soft">{label}</p>
      {sub && <p className="mt-0.5 text-[11.5px] text-ink-muted">{sub}</p>}
    </Card>
  );
}

export function DoctorStatus({ d }: { d: BoardDoctor }) {
  return <Badge tone={d.status === "busy" ? "bad" : "ok"} dot>{d.status === "busy" ? "Busy" : "Available"}</Badge>;
}

/** A hook that keeps today's board current while the doctors work. */
export function useBoard() {
  const query = useMemo(todayWindow, []);
  const [data, setData] = useState<Data | null>(null);
  const [error, setError] = useState<string | null>(null);
  const load = useCallback(() => { api<Data>(`/api/frontdesk/dashboard?${query}`).then((d) => { setData(d); setError(null); }).catch((e: unknown) => setError(e instanceof Error ? e.message : "Could not load today's board.")); }, [query]);
  useEffect(() => { load(); const t = window.setInterval(load, 10_000); return () => window.clearInterval(t); }, [load]);
  return { data, error, reload: load };
}

export function DashboardPage() {
  const navigate = useNavigate();
  const { data, error, reload } = useBoard();
  const [consentFor, setConsentFor] = useState<{ id: string; name: string } | null>(null);
  const c = data?.counts;
  return (
    <FrontDeskLayout title="Dashboard" crumbs={["Dashboard"]}>
      <div className="mb-5 flex flex-wrap items-center gap-3">
        <p className="text-[13.5px] text-ink-muted">{fmtDay(localDateKey(new Date()))} · updates by itself</p>
        <div className="ml-auto flex flex-wrap gap-2">
          <Btn variant="ghost" icon={Search} onClick={() => navigate("/front-desk/patients")}>Find a patient</Btn>
          <Btn variant="ghost" icon={UserPlus} onClick={() => navigate("/front-desk/register")}>Register new patient</Btn>
          <Btn icon={LogIn} onClick={() => navigate("/front-desk/check-in")}>Check in a patient</Btn>
        </div>
      </div>
      {error && <ErrorBox message={error} onRetry={reload} />}
      {!data || !c ? !error && <Spinner label="Loading today's board…" /> : (
        <div className="space-y-6">
          <div className="grid gap-4 sm:grid-cols-2 xl:grid-cols-6">
            <Tile icon={Users} label="Today's patients" value={c.patients} sub={c.cancelled ? `${c.cancelled} cancelled or no-show` : "booked and walk-ins"} tone="bg-sky-50 text-sky-700" />
            <Tile icon={CalendarCheck} label="Expected" value={c.expected} sub="not arrived yet" tone="bg-slate-100 text-slate-600" />
            <Tile icon={LogIn} label="Checked in" value={c.arrived} sub="arrived today" tone="bg-indigo-50 text-indigo-700" />
            <Tile icon={Clock} label="Waiting" value={c.waiting} sub="for the doctor" tone="bg-amber-50 text-amber-700" />
            <Tile icon={Stethoscope} label="In consultation" value={c.in_consultation} tone="bg-brand-50 text-brand-700" />
            <Tile icon={CheckCircle2} label="Completed" value={c.completed} tone="bg-emerald-50 text-emerald-700" />
          </div>

          <div className="grid gap-6 xl:grid-cols-[1.25fr_1fr]">
            <Card>
              <CardHead title="Waiting room" hint="In the order they arrived. A doctor's queue moves up as visits finish." right={<Badge tone={c.waiting ? "warn" : "neutral"}>{c.waiting}</Badge>} />
              {data.queue.length === 0 ? (
                <div className="flex items-center gap-3 px-5 pb-7 text-[13.5px] text-ink-muted"><DoorOpen className="h-5 w-5 text-emerald-500" aria-hidden />The waiting room is empty.</div>
              ) : (
                <ul className="divide-y divide-hairline border-t border-hairline">
                  {data.queue.map((q) => (
                    <li key={q.id} className="flex flex-wrap items-center gap-x-4 gap-y-2 px-5 py-3.5">
                      <span className="tnum grid h-9 w-9 shrink-0 place-items-center rounded-xl bg-slate-100 text-[14px] font-extrabold text-ink-soft">{q.position}</span>
                      <Avatar name={q.patient.name} size={38} />
                      <button type="button" onClick={() => navigate(`/front-desk/patients/${q.patient.id}`)} className="min-w-0 flex-1 text-left">
                        <span className="block truncate text-[14px] font-bold text-ink hover:text-brand-700">{q.patient.name} <span className="tnum text-[12px] font-medium text-ink-muted">{q.patient.mrn}</span></span>
                        <span className="block truncate text-[12.5px] text-ink-muted">for {q.doctor.name}{q.reason ? ` · ${q.reason}` : ""}</span>
                      </button>
                      {q.consent !== "valid" && <ConsentBadge status={q.consent as never} />}
                      <span className={cn("tnum inline-flex items-center gap-1.5 rounded-lg px-2.5 py-1 text-[12.5px] font-bold ring-1 ring-inset", q.wait_min >= 20 ? "bg-rose-50 text-rose-700 ring-rose-200" : q.wait_min >= 10 ? "bg-amber-50 text-amber-800 ring-amber-200" : "bg-slate-50 text-ink-soft ring-hairline")}><Clock className="h-3.5 w-3.5" aria-hidden />{q.wait_min < 1 ? "just arrived" : `${q.wait_min} min`}</span>
                    </li>
                  ))}
                </ul>
              )}
            </Card>

            <Card>
              <CardHead title="Doctors" hint="Who is free right now." />
              <ul className="divide-y divide-hairline border-t border-hairline">
                {data.doctors.map((d) => (
                  <li key={d.id} className="px-5 py-3.5">
                    <div className="flex items-center gap-3">
                      <Avatar name={d.name} size={38} />
                      <div className="min-w-0 flex-1"><p className="truncate text-[14px] font-bold text-ink">{d.name}</p><p className="truncate text-[12px] text-ink-muted">{d.specialty ?? "Doctor"}{d.staff_code ? ` · ${d.staff_code}` : ""}</p></div>
                      <DoctorStatus d={d} />
                    </div>
                    <p className="mt-2 pl-[50px] text-[12.5px] text-ink-soft">
                      {d.current_patient ? <>With <span className="font-semibold text-ink">{d.current_patient}</span>. </> : <>Free. </>}
                      {d.waiting > 0 ? <span className="font-semibold text-amber-700">{d.waiting} waiting</span> : "No one waiting"}
                      {d.next && <span className="text-ink-muted"> · next {fmtTime(d.next.at)} ({d.next.patient})</span>}
                    </p>
                  </li>
                ))}
                {data.doctors.length === 0 && <li className="px-5 py-8 text-center text-[13px] text-ink-muted">No doctor is set up yet.</li>}
              </ul>
            </Card>
          </div>

          <Card>
            <CardHead title="Needs attention" hint="Fix these before the patient reaches the doctor." right={data.attention.length > 0 ? <Badge tone="warn">{data.attention.length}</Badge> : undefined} />
            <ul className="grid gap-2 px-4 pb-4 md:grid-cols-2">
              {data.attention.map((it) => (
                <li key={it.appointment_id} className="rounded-xl p-2.5 ring-1 ring-inset ring-hairline">
                  <div className="flex items-center gap-3">
                    <Avatar name={it.patient.name} size={32} />
                    <button type="button" onClick={() => navigate(`/front-desk/patients/${it.patient.id}`)} className="min-w-0 flex-1 text-left"><span className="block truncate text-[13.5px] font-semibold text-ink">{it.patient.name}</span><span className="tnum block text-[11.5px] text-ink-muted">{fmtTime(it.time)}</span></button>
                  </div>
                  <div className="mt-2 flex flex-wrap items-center gap-1.5 pl-[44px]">
                    {it.issues.map((i) => <Badge key={i.label} tone="warn">{i.label}</Badge>)}
                    {it.issues.some((i) => i.kind === "consent") && <button type="button" onClick={() => setConsentFor({ id: it.patient.id, name: it.patient.name })} className="rounded-lg px-2 py-1 text-[12px] font-semibold text-brand-700 hover:bg-brand-50">Collect consent</button>}
                  </div>
                </li>
              ))}
              {data.attention.length === 0 && <li className="flex items-center gap-3 px-3 py-4 text-[13.5px] text-ink-muted md:col-span-2"><ShieldAlert className="h-5 w-5 text-emerald-500" aria-hidden />Everyone on today's list is ready.</li>}
            </ul>
          </Card>
        </div>
      )}
      {consentFor && (
        <Modal wide title="Recording consent" subtitle={consentFor.name} onClose={() => setConsentFor(null)}>
          <ConsentPanel patient={consentFor} onCancel={() => setConsentFor(null)} onSaved={() => { setConsentFor(null); reload(); }} />
        </Modal>
      )}
    </FrontDeskLayout>
  );
}
