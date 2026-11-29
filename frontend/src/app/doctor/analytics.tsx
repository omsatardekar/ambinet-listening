import { useEffect, useMemo, useState } from "react";
import { Clock, FileCheck2, FileText, Hourglass, Info, Pencil, Users } from "lucide-react";
import { api } from "../api";
import { ErrorBox, Spinner } from "../components";
import { addDays, localDateKey, parseDateKey } from "../lib";
import { Card, CardHead, cn } from "../../mock/ui";
import { DoctorLayout } from "./layout";
import type { Analytics } from "./types";

const PERIODS: [string, string, number][] = [["week", "Last 7 days", 6], ["month", "Last 30 days", 29], ["quarter", "Last 90 days", 89]];

function Stat({ icon: Icon, label, value, unit, sub, tone }: { icon: typeof Users; label: string; value: string | number; unit?: string; sub?: string; tone: string }) {
  return (
    <Card className="p-5">
      <span className={cn("grid h-10 w-10 place-items-center rounded-xl", tone)}><Icon className="h-5 w-5" aria-hidden /></span>
      <p className="tnum mt-4 text-[30px] font-extrabold leading-none text-ink">{value}<span className="ml-1 text-[14px] font-bold text-ink-muted">{unit}</span></p>
      <p className="mt-1.5 text-[12.5px] font-semibold text-ink-soft">{label}</p>
      {sub && <p className="mt-0.5 text-[11.5px] text-ink-muted">{sub}</p>}
    </Card>
  );
}

/** Visits per day as plain bars. Hover or focus a bar for its number. */
function Bars({ days }: { days: { date: string; count: number }[] }) {
  const max = Math.max(1, ...days.map((d) => d.count));
  const [hover, setHover] = useState<number | null>(null);
  const label = (d: string) => parseDateKey(d).toLocaleDateString([], { month: "short", day: "numeric" });
  const step = Math.ceil(days.length / 8);
  return (
    <div>
      <div className="flex h-44 items-end gap-[3px]" role="img" aria-label={`Visits per day, from ${label(days[0].date)} to ${label(days[days.length - 1].date)}`}>
        {days.map((d, i) => (
          <div key={d.date} className="group relative flex h-full flex-1 items-end" onMouseEnter={() => setHover(i)} onMouseLeave={() => setHover(null)}>
            <div tabIndex={0} onFocus={() => setHover(i)} onBlur={() => setHover(null)} className={cn("w-full rounded-t-md transition-all", d.count ? "bg-gradient-to-t from-brand-600 to-brand-400" : "bg-slate-100", hover === i && "opacity-80")} style={{ height: `${Math.max(d.count ? 6 : 3, (d.count / max) * 100)}%` }} />
            {hover === i && <span className="pointer-events-none absolute -top-9 left-1/2 z-10 -translate-x-1/2 whitespace-nowrap rounded-lg bg-navy-900 px-2.5 py-1 text-[11.5px] font-semibold text-white shadow-lift">{label(d.date)} · {d.count} visit{d.count === 1 ? "" : "s"}</span>}
          </div>
        ))}
      </div>
      <div className="mt-2 flex gap-[3px] text-[10.5px] text-ink-faint">{days.map((d, i) => <span key={d.date} className="flex-1 overflow-visible whitespace-nowrap text-center">{i % step === 0 ? label(d.date) : ""}</span>)}</div>
    </div>
  );
}

export function AnalyticsPage() {
  const [period, setPeriod] = useState("month");
  const [data, setData] = useState<Analytics | null>(null);
  const [error, setError] = useState<string | null>(null);
  const query = useMemo(() => {
    const back = PERIODS.find((p) => p[0] === period)![2];
    const today = localDateKey(new Date());
    return `start=${encodeURIComponent(parseDateKey(addDays(today, -back)).toISOString())}&end=${encodeURIComponent(parseDateKey(addDays(today, 1)).toISOString())}&tz=${-new Date().getTimezoneOffset()}`;
  }, [period]);
  useEffect(() => { setData(null); api<Analytics>(`/api/doctor/analytics?${query}`).then((d) => { setData(d); setError(null); }).catch((e: unknown) => setError(e instanceof Error ? e.message : "Could not load the numbers.")); }, [query]);

  const signedShare = data && data.notes_generated ? Math.round((data.notes_signed / data.notes_generated) * 100) : 0;
  const editedShare = data && data.notes_signed ? Math.round((data.edited_notes / data.notes_signed) * 100) : 0;
  return (
    <DoctorLayout title="Analytics" crumbs={["Analytics"]}>
      <div className="mb-5 inline-flex rounded-xl bg-white p-1 shadow-soft ring-1 ring-hairline" role="group" aria-label="Period">
        {PERIODS.map(([id, label]) => <button key={id} type="button" aria-pressed={period === id} onClick={() => setPeriod(id)} className={cn("rounded-lg px-4 py-1.5 text-[13px] font-semibold transition", period === id ? "bg-navy-900 text-white" : "text-ink-muted hover:text-ink")}>{label}</button>)}
      </div>
      {error && <ErrorBox message={error} />}
      {!data ? <Spinner label="Working out the numbers…" /> : (
        <>
          <div className="grid gap-4 sm:grid-cols-2 xl:grid-cols-4">
            <Stat icon={Users} label="Patients seen" value={data.patients_seen} sub={`${data.encounters} visit${data.encounters === 1 ? "" : "s"}`} tone="bg-brand-50 text-brand-700" />
            <Stat icon={Clock} label="Average visit length" value={data.avg_encounter_min ?? "—"} unit={data.avg_encounter_min ? "min" : ""} sub={`${data.recorded_hours} h recorded`} tone="bg-sky-50 text-sky-700" />
            <Stat icon={FileText} label="SOAP notes generated" value={data.notes_generated} sub={`${data.notes_waiting} waiting for you`} tone="bg-ai-50 text-ai-700" />
            <Stat icon={Hourglass} label="Documentation time saved" value={data.hours_saved} unit="h" sub="estimate, see the note below" tone="bg-emerald-50 text-emerald-700" />
          </div>
          <div className="mt-6 grid gap-6 xl:grid-cols-[1.6fr_1fr]">
            <Card>
              <CardHead title="Visits per day" hint="Every visit that was recorded or uploaded." />
              <div className="px-5 pb-5">{data.per_day.length ? <Bars days={data.per_day} /> : null}</div>
            </Card>
            <Card>
              <CardHead title="Notes" hint="From draft to signature." />
              <div className="space-y-5 px-5 pb-6">
                {[["Signed", data.notes_signed, signedShare, "bg-emerald-500", FileCheck2], ["Edited before signing", data.edited_notes, editedShare, "bg-ai-500", Pencil]].map(([label, n, pct, color, Icon]) => {
                  const I = Icon as typeof FileText;
                  return (
                    <div key={label as string}>
                      <div className="mb-1.5 flex items-center justify-between text-[13px]"><span className="flex items-center gap-2 font-semibold text-ink-soft"><I className="h-4 w-4 text-ink-muted" aria-hidden />{label as string}</span><span className="tnum font-bold text-ink">{n as number} <span className="font-medium text-ink-muted">· {pct as number}%</span></span></div>
                      <div className="h-2 overflow-hidden rounded-full bg-slate-100"><div className={cn("h-full rounded-full transition-all duration-700", color as string)} style={{ width: `${pct as number}%` }} /></div>
                    </div>
                  );
                })}
                <p className="text-[12px] leading-relaxed text-ink-muted">“Signed” is out of the notes generated. “Edited” is out of the notes signed.</p>
              </div>
            </Card>
          </div>
          <p className="mt-6 flex items-start gap-2 rounded-xl bg-white px-4 py-3 text-[12.5px] leading-relaxed text-ink-muted ring-1 ring-hairline"><Info className="mt-0.5 h-4 w-4 shrink-0" aria-hidden />Time saved is an estimate: each signed note counts as {data.assumption.manual_min} minutes of writing by hand, minus {data.assumption.review_min} minutes to review a drafted one. It is not measured.</p>
        </>
      )}
    </DoctorLayout>
  );
}
