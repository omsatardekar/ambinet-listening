import { useCallback, useEffect, useRef, useState } from "react";
import { useNavigate } from "react-router-dom";
import { Ban, CalendarClock, CalendarPlus, ChevronLeft, ChevronRight, Clock, MoreHorizontal, ShieldAlert, UserPlus, UserX } from "lucide-react";
import { api } from "../api";
import { ErrorBox, Modal, Spinner } from "../components";
import { addDays, dayRange, fmtDay, fmtTime, isToday, localDateKey } from "../lib";
import type { Appt, ApptStatus, Summary } from "../types";
import { Avatar, Badge, Btn, Card, CardHead, cn } from "../../mock/ui";
import { useAppointmentActions } from "./actions";
import { ScheduleForm } from "./forms";
import { ConsentBadge, ConsentPanel, InsuranceBadge, PatientPicker } from "./shared";
import { FrontDeskLayout } from "./layout";

const COLUMNS: { status: ApptStatus; title: string; tone: "neutral" | "info" | "brand" | "ok"; empty: string }[] = [
  { status: "scheduled", title: "Scheduled", tone: "neutral", empty: "No one is waiting to arrive." },
  { status: "checked_in", title: "Checked in", tone: "info", empty: "No one is in the waiting room." },
  { status: "in_room", title: "With doctor", tone: "brand", empty: "No visit is in progress." },
  { status: "completed", title: "Completed", tone: "ok", empty: "No visit has finished yet." },
];

function Menu({ children, label }: { children: React.ReactNode; label: string }) {
  const [open, setOpen] = useState(false);
  const ref = useRef<HTMLDivElement>(null);
  useEffect(() => {
    const away = (e: MouseEvent) => { if (ref.current && !ref.current.contains(e.target as Node)) setOpen(false); };
    document.addEventListener("mousedown", away);
    return () => document.removeEventListener("mousedown", away);
  }, []);
  return (
    <div ref={ref} className="relative">
      <button type="button" onClick={() => setOpen((o) => !o)} aria-haspopup="menu" aria-expanded={open} aria-label={label} className="grid h-8 w-8 place-items-center rounded-lg text-ink-muted hover:bg-slate-100 hover:text-ink"><MoreHorizontal className="h-4 w-4" aria-hidden /></button>
      {open && <div role="menu" onClick={() => setOpen(false)} className="absolute right-0 top-9 z-20 w-48 overflow-hidden rounded-xl bg-white py-1 shadow-lift ring-1 ring-hairline">{children}</div>}
    </div>
  );
}
const MenuItem = ({ onClick, children, danger = false }: { onClick: () => void; children: React.ReactNode; danger?: boolean }) => (
  <button type="button" role="menuitem" onClick={onClick} className={cn("flex w-full items-center gap-2 px-3.5 py-2 text-left text-[13px] font-medium hover:bg-slate-50", danger ? "text-rose-700" : "text-ink-soft")}>{children}</button>
);

function waiting(a: Appt): string | null {
  if (a.status !== "checked_in" || !a.checked_in_at) return null;
  const mins = Math.max(0, Math.round((Date.now() - new Date(a.checked_in_at).getTime()) / 60000));
  return mins < 1 ? "just arrived" : `waiting ${mins} min`;
}

export function AppointmentsPage() {
  const navigate = useNavigate();
  const [day, setDay] = useState(localDateKey(new Date()));
  const [appts, setAppts] = useState<Appt[] | null>(null);
  const [summary, setSummary] = useState<Summary | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [showClosed, setShowClosed] = useState(false);
  const [booking, setBooking] = useState(false);
  const [consentFor, setConsentFor] = useState<{ id: string; name: string } | null>(null);

  const load = useCallback(() => {
    const { start, end } = dayRange(day);
    const q = `start=${encodeURIComponent(start)}&end=${encodeURIComponent(end)}`;
    Promise.all([api<Appt[]>(`/api/appointments?${q}&include_closed=${showClosed}`), api<Summary>(`/api/frontdesk/summary?${q}`)])
      .then(([a, s]) => { setAppts(a); setSummary(s); setError(null); })
      .catch((e: unknown) => setError(e instanceof Error ? e.message : "Could not load the schedule."));
  }, [day, showClosed]);
  useEffect(() => { setAppts(null); load(); }, [load]);
  useEffect(() => { const t = window.setInterval(load, 20_000); return () => window.clearInterval(t); }, [load]);   // keeps the board current while the doctors work

  const act = useAppointmentActions(load);
  const closed = (appts ?? []).filter((a) => a.status === "cancelled" || a.status === "no_show");

  const Card_ = (a: Appt) => {
    const wait = waiting(a);
    const flags = a.status === "scheduled" || a.status === "checked_in";
    return (
      <div key={a.id} className="rounded-xl bg-white p-3.5 shadow-soft ring-1 ring-hairline transition hover:-translate-y-0.5 hover:shadow-lift">
        <div className="flex items-start gap-3">
          <Avatar name={a.patient.name} size={36} />
          <div className="min-w-0 flex-1">
            <button type="button" onClick={() => navigate(`/front-desk/patients/${a.patient.id}`)} className="block max-w-full break-words text-left text-[14px] font-bold leading-snug text-ink hover:text-brand-700">{a.patient.name}</button>
            <p className="tnum text-[12px] text-ink-muted">{fmtTime(a.scheduled_at)} · {a.duration_min} min</p>
          </div>
          {(a.status === "scheduled" || a.status === "checked_in") && (
            <Menu label={`More actions for ${a.patient.name}`}>
              {a.status === "scheduled" && <MenuItem onClick={() => act.askMove(a)}><CalendarClock className="h-4 w-4" aria-hidden />Change time or doctor</MenuItem>}
              <MenuItem onClick={() => navigate(`/front-desk/patients/${a.patient.id}`)}>Open patient</MenuItem>
              {a.status === "scheduled" && <MenuItem onClick={() => void act.noShow(a)} danger><UserX className="h-4 w-4" aria-hidden />Mark as no-show</MenuItem>}
              <MenuItem onClick={() => act.askCancel(a)} danger><Ban className="h-4 w-4" aria-hidden />Cancel appointment</MenuItem>
            </Menu>
          )}
        </div>
        <p className="mt-2 text-[12.5px] text-ink-soft">{a.doctor.name}{a.reason && <span className="text-ink-muted"> · {a.reason}</span>}</p>
        {wait && <p className="mt-1.5 flex items-center gap-1.5 text-[12px] font-semibold text-sky-700"><Clock className="h-3.5 w-3.5" aria-hidden />{wait}</p>}
        {flags && (a.consent !== "valid" || a.insurance === "unverified" || a.insurance === "none") && (
          <div className="mt-2.5 flex flex-wrap gap-1.5">{a.consent !== "valid" && <ConsentBadge status={a.consent} />}{(a.insurance === "unverified" || a.insurance === "none") && <InsuranceBadge state={a.insurance} />}</div>
        )}
        {a.status === "scheduled" && <Btn className="mt-3 h-9 w-full text-[13px]" onClick={() => void act.checkIn(a)}>Check in</Btn>}
        {a.status === "checked_in" && <button type="button" onClick={() => void act.undo(a)} className="mt-3 h-8 w-full rounded-lg text-[12.5px] font-semibold text-ink-muted hover:bg-slate-100">Undo check-in</button>}
      </div>
    );
  };

  return (
    <FrontDeskLayout title="Appointments" crumbs={["Appointments"]}>
      {act.modals}
      <div className="mb-5 flex flex-wrap items-center gap-3">
        <div className="min-w-[280px] flex-1"><PatientPicker onPick={(p) => navigate(`/front-desk/patients/${p.id}`)} footer={<button type="button" onClick={() => navigate("/front-desk/register")} className="flex items-center gap-2 text-[13px] font-semibold text-brand-700"><UserPlus className="h-4 w-4" aria-hidden />Register a new patient</button>} /></div>
        <Btn icon={CalendarPlus} onClick={() => setBooking(true)}>Book a visit</Btn>
      </div>

      <div className="mb-4 flex flex-wrap items-center gap-2">
        <button type="button" onClick={() => setDay(addDays(day, -1))} className="grid h-9 w-9 place-items-center rounded-xl bg-white ring-1 ring-inset ring-hairline hover:bg-slate-50" aria-label="Previous day"><ChevronLeft className="h-4 w-4" aria-hidden /></button>
        <p className="min-w-[210px] text-center text-[15px] font-extrabold text-ink">{fmtDay(day)}{isToday(day) && <span className="ml-2 align-middle"><Badge tone="brand">Today</Badge></span>}</p>
        <button type="button" onClick={() => setDay(addDays(day, 1))} className="grid h-9 w-9 place-items-center rounded-xl bg-white ring-1 ring-inset ring-hairline hover:bg-slate-50" aria-label="Next day"><ChevronRight className="h-4 w-4" aria-hidden /></button>
        <div className="ml-2 inline-flex gap-1" role="group" aria-label="Quick days">
          {([["Today", 0], ["Tomorrow", 1]] as const).map(([label, n]) => { const key = addDays(localDateKey(new Date()), n); return <button key={label} type="button" aria-pressed={day === key} onClick={() => setDay(key)} className={cn("h-9 rounded-xl px-3.5 text-[13px] font-semibold ring-1 ring-inset transition", day === key ? "bg-brand-50 text-brand-800 ring-brand-300" : "bg-white text-ink-soft ring-hairline hover:bg-slate-50")}>{label}</button>; })}
          <input type="date" value={day} onChange={(e) => e.target.value && setDay(e.target.value)} aria-label="Pick another date" className="h-9 rounded-xl bg-white px-3 text-[13px] text-ink-soft ring-1 ring-inset ring-hairline" />
        </div>
        <label className="ml-auto flex cursor-pointer items-center gap-2 text-[13px] font-medium text-ink-soft"><input type="checkbox" checked={showClosed} onChange={(e) => setShowClosed(e.target.checked)} className="h-4 w-4 accent-brand-600" />Show cancelled and no-shows</label>
      </div>

      {error && <ErrorBox message={error} onRetry={load} />}
      <div className="grid gap-6 xl:grid-cols-[1fr_340px]">
        <div>
          {!appts ? <Spinner label="Loading the schedule…" /> : (
            <>
              <div className="grid gap-4 md:grid-cols-2 2xl:grid-cols-4">
                {COLUMNS.map((c) => {
                  const rows = appts.filter((a) => a.status === c.status);
                  return (
                    <section key={c.status} aria-label={c.title} className="rounded-2xl bg-slate-100/70 p-3 ring-1 ring-hairline">
                      <div className="mb-3 flex items-center justify-between px-1.5"><h2 className="text-[13px] font-extrabold text-ink">{c.title}</h2><Badge tone={c.tone}>{rows.length}</Badge></div>
                      <div className="space-y-2.5">{rows.map(Card_)}{rows.length === 0 && <p className="rounded-xl border border-dashed border-slate-300 px-3 py-6 text-center text-[12.5px] text-ink-muted">{c.empty}</p>}</div>
                    </section>
                  );
                })}
              </div>
              {showClosed && closed.length > 0 && (
                <section className="mt-4 rounded-2xl bg-slate-100/70 p-3 ring-1 ring-hairline" aria-label="Cancelled and no-shows">
                  <h2 className="mb-3 px-1.5 text-[13px] font-extrabold text-ink">Cancelled and no-shows</h2>
                  <div className="grid gap-2.5 md:grid-cols-2 2xl:grid-cols-4">{closed.map((a) => <div key={a.id} className="rounded-xl bg-white/70 p-3 text-[13px] ring-1 ring-hairline"><p className="font-semibold text-ink">{a.patient.name}</p><p className="tnum text-[12px] text-ink-muted">{fmtTime(a.scheduled_at)} · {a.doctor.name}</p><div className="mt-1.5"><Badge tone="bad">{a.status === "no_show" ? "No-show" : "Cancelled"}</Badge></div></div>)}</div>
                </section>
              )}
            </>
          )}
        </div>

        <div className="space-y-6">
          <Card>
            <CardHead title="Arrivals" hint={isToday(day) ? "Today" : fmtDay(day)} />
            <div className="grid grid-cols-3 gap-3 px-5 pb-5 text-center">
              {([[summary?.booked, "Booked"], [summary?.arrived, "Arrived"], [summary?.waiting, "Waiting"]] as const).map(([v, l]) => (
                <div key={l} className="rounded-xl bg-slate-50 py-3 ring-1 ring-hairline"><p className="tnum text-[24px] font-extrabold text-ink">{v ?? "–"}</p><p className="text-[11.5px] text-ink-muted">{l}</p></div>
              ))}
            </div>
          </Card>
          <Card>
            <CardHead title="Needs attention" hint="Fix these before the patient reaches the doctor." right={summary && summary.attention.length > 0 ? <Badge tone="warn">{summary.attention.length}</Badge> : undefined} />
            <ul className="space-y-1 px-3 pb-4">
              {summary?.attention.map((it) => (
                <li key={it.appointment_id} className="rounded-xl p-2.5 hover:bg-slate-50">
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
              {summary && summary.attention.length === 0 && <li className="flex items-center gap-3 rounded-xl px-3 py-5 text-[13.5px] text-ink-muted"><ShieldAlert className="h-5 w-5 text-emerald-500" aria-hidden />Everyone on today's list is ready.</li>}
              {!summary && <li><Spinner label="Checking…" /></li>}
            </ul>
          </Card>
        </div>
      </div>

      {booking && (
        <Modal wide title="Book a visit" subtitle="Choose the patient, the doctor and a free time." onClose={() => setBooking(false)}>
          <ScheduleForm date={day} onCancel={() => setBooking(false)} onSaved={() => { setBooking(false); load(); }} />
        </Modal>
      )}
      {consentFor && (
        <Modal wide title="Recording consent" subtitle={consentFor.name} onClose={() => setConsentFor(null)}>
          <ConsentPanel patient={consentFor} onCancel={() => setConsentFor(null)} onSaved={() => { setConsentFor(null); load(); }} />
        </Modal>
      )}
    </FrontDeskLayout>
  );
}
