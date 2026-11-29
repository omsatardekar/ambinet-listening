import { useCallback, useEffect, useState } from "react";
import { useNavigate } from "react-router-dom";
import { CalendarPlus, ChevronLeft, ChevronRight } from "lucide-react";
import { api } from "../api";
import { ErrorBox, Modal, Spinner } from "../components";
import { addDays, dayRange, fmtDay, fmtTime, isToday, localDateKey } from "../lib";
import type { Appt } from "../types";
import { Avatar, Badge, Btn, Card, CardHead } from "../../mock/ui";
import { useAppointmentActions } from "./actions";
import { ScheduleForm } from "./forms";
import { FrontDeskLayout } from "./layout";
import { ApptBadge, ConsentBadge, useDoctors } from "./shared";

/** The day's agenda, one column per doctor. */
export function SchedulePage() {
  const navigate = useNavigate();
  const doctors = useDoctors();
  const [day, setDay] = useState(localDateKey(new Date()));
  const [appts, setAppts] = useState<Appt[] | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [booking, setBooking] = useState<string | null>(null);

  const load = useCallback(() => {
    const { start, end } = dayRange(day);
    api<Appt[]>(`/api/appointments?start=${encodeURIComponent(start)}&end=${encodeURIComponent(end)}`).then((a) => { setAppts(a); setError(null); }).catch((e: unknown) => setError(e instanceof Error ? e.message : "Could not load the schedule."));
  }, [day]);
  useEffect(() => { setAppts(null); load(); }, [load]);
  const act = useAppointmentActions(load);

  return (
    <FrontDeskLayout title="Schedule" crumbs={["Front desk", "Schedule"]}>
      {act.modals}
      <div className="mb-5 flex flex-wrap items-center gap-2">
        <button type="button" onClick={() => setDay(addDays(day, -1))} className="grid h-9 w-9 place-items-center rounded-xl bg-white ring-1 ring-inset ring-hairline hover:bg-slate-50" aria-label="Previous day"><ChevronLeft className="h-4 w-4" aria-hidden /></button>
        <p className="min-w-[210px] text-center text-[15px] font-extrabold text-ink">{fmtDay(day)}{isToday(day) && <span className="ml-2 align-middle"><Badge tone="brand">Today</Badge></span>}</p>
        <button type="button" onClick={() => setDay(addDays(day, 1))} className="grid h-9 w-9 place-items-center rounded-xl bg-white ring-1 ring-inset ring-hairline hover:bg-slate-50" aria-label="Next day"><ChevronRight className="h-4 w-4" aria-hidden /></button>
        <input type="date" value={day} onChange={(e) => e.target.value && setDay(e.target.value)} aria-label="Pick a date" className="h-9 rounded-xl bg-white px-3 text-[13px] text-ink-soft ring-1 ring-inset ring-hairline" />
        {!isToday(day) && <button type="button" onClick={() => setDay(localDateKey(new Date()))} className="h-9 rounded-xl px-3 text-[13px] font-semibold text-brand-700 hover:bg-brand-50">Back to today</button>}
        <div className="ml-auto"><Btn icon={CalendarPlus} onClick={() => setBooking("")}>Book a visit</Btn></div>
      </div>
      {error && <ErrorBox message={error} onRetry={load} />}
      {!appts || !doctors ? <Spinner label="Loading the schedule…" /> : doctors.length === 0 ? (
        <Card className="p-10 text-center text-[14px] text-ink-muted">No doctors are set up yet. An administrator can add them under Users.</Card>
      ) : (
        <div className="grid gap-5 lg:grid-cols-2 2xl:grid-cols-3">
          {doctors.map((d) => {
            const rows = appts.filter((a) => a.doctor.id === d.id);
            return (
              <Card key={d.id}>
                <CardHead title={d.name} hint={d.specialty ?? "Doctor"} right={<div className="flex items-center gap-2"><Badge tone="brand">{rows.length} {rows.length === 1 ? "visit" : "visits"}</Badge><button type="button" onClick={() => setBooking(d.id)} className="grid h-8 w-8 place-items-center rounded-lg text-brand-700 hover:bg-brand-50" aria-label={`Book a visit with ${d.name}`}><CalendarPlus className="h-4 w-4" aria-hidden /></button></div>} />
                {rows.length === 0 ? <p className="px-5 pb-6 text-[13.5px] text-ink-muted">Nothing booked.</p> : (
                  <ul className="divide-y divide-hairline border-t border-hairline">
                    {rows.map((a) => (
                      <li key={a.id} className="flex items-start gap-3 px-5 py-3.5">
                        <span className="tnum w-[68px] shrink-0 pt-0.5 text-[13px] font-bold text-ink-soft">{fmtTime(a.scheduled_at)}</span>
                        <Avatar name={a.patient.name} size={34} />
                        <div className="min-w-0 flex-1">
                          <button type="button" onClick={() => navigate(`/front-desk/patients/${a.patient.id}`)} className="block max-w-full truncate text-left text-[13.5px] font-bold text-ink hover:text-brand-700">{a.patient.name}</button>
                          <p className="truncate text-[12px] text-ink-muted">{a.reason || "No reason given"} · {a.duration_min} min</p>
                          <div className="mt-1.5 flex flex-wrap items-center gap-1.5"><ApptBadge status={a.status} />{a.consent !== "valid" && (a.status === "scheduled" || a.status === "checked_in") && <ConsentBadge status={a.consent} />}</div>
                          {a.status === "scheduled" && <div className="mt-1.5 flex gap-1"><button type="button" onClick={() => void act.checkIn(a)} className="rounded-lg px-2 py-1 text-[12px] font-semibold text-brand-700 hover:bg-brand-50">Check in</button><button type="button" onClick={() => act.askMove(a)} className="rounded-lg px-2 py-1 text-[12px] font-semibold text-ink-soft hover:bg-slate-100">Change</button><button type="button" onClick={() => act.askCancel(a)} className="rounded-lg px-2 py-1 text-[12px] font-semibold text-rose-700 hover:bg-rose-50">Cancel</button></div>}
                        </div>
                      </li>
                    ))}
                  </ul>
                )}
              </Card>
            );
          })}
        </div>
      )}
      {booking !== null && (
        <Modal wide title="Book a visit" subtitle="Choose the patient, the doctor and a free time." onClose={() => setBooking(null)}>
          <ScheduleForm date={day} doctorId={booking || undefined} onCancel={() => setBooking(null)} onSaved={() => { setBooking(null); load(); }} />
        </Modal>
      )}
    </FrontDeskLayout>
  );
}
