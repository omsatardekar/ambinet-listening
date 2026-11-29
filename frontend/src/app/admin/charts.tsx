import { useState } from "react";
import { parseDateKey } from "../lib";
import { cn } from "../../mock/ui";

type Series<K extends string> = { key: K; label: string; bar: string; dot: string };

/** Days as small grouped bars. Hover or focus a day for its numbers; a legend names each colour. */
export function DayBars<K extends string>({ days, series, height = 160 }: { days: ({ date: string } & Record<K, number>)[]; series: Series<K>[]; height?: number }) {
  const max = Math.max(1, ...days.flatMap((d) => series.map((s) => d[s.key])));
  const [hover, setHover] = useState<number | null>(null);
  const label = (d: string) => parseDateKey(d).toLocaleDateString([], { month: "short", day: "numeric" });
  const step = Math.ceil(days.length / 7);
  return (
    <div>
      <div className="mb-3 flex flex-wrap gap-x-4 gap-y-1">{series.map((s) => <span key={s.key} className="inline-flex items-center gap-1.5 text-[12px] font-medium text-ink-soft"><span className={cn("h-2.5 w-2.5 rounded-sm", s.dot)} aria-hidden />{s.label}</span>)}</div>
      <div className="flex items-end gap-1.5" style={{ height }} role="img" aria-label={`${series.map((s) => s.label).join(", ")} per day, from ${label(days[0].date)} to ${label(days[days.length - 1].date)}`}>
        {days.map((d, i) => (
          <div key={d.date} className="relative flex h-full flex-1 items-end justify-center gap-[2px]" onMouseEnter={() => setHover(i)} onMouseLeave={() => setHover(null)}>
            {series.map((s) => (
              <div key={s.key} tabIndex={s.key === series[0].key ? 0 : -1} onFocus={() => setHover(i)} onBlur={() => setHover(null)} className={cn("w-full max-w-[14px] rounded-t-[5px] transition-all", d[s.key] ? s.bar : "bg-slate-100", hover === i && "opacity-80")}
                style={{ height: `${Math.max(d[s.key] ? 5 : 2, (d[s.key] / max) * 100)}%` }} />
            ))}
            {hover === i && <span className="pointer-events-none absolute -top-12 left-1/2 z-10 -translate-x-1/2 whitespace-nowrap rounded-lg bg-navy-900 px-2.5 py-1.5 text-[11.5px] font-semibold text-white shadow-lift">{label(d.date)}{series.map((s) => <span key={s.key} className="block font-medium text-slate-300">{d[s.key]} {s.label.toLowerCase()}</span>)}</span>}
          </div>
        ))}
      </div>
      <div className="mt-2 flex gap-1.5 text-[10.5px] text-ink-faint">{days.map((d, i) => <span key={d.date} className="flex-1 overflow-visible whitespace-nowrap text-center">{i % step === 0 ? label(d.date) : ""}</span>)}</div>
    </div>
  );
}

/** One bar split into parts, with the numbers written out beside it (so colour is never the only clue). */
export function SplitBar({ parts }: { parts: { label: string; value: number; bar: string; dot: string }[] }) {
  const total = parts.reduce((a, p) => a + p.value, 0);
  return (
    <div>
      <div className="flex h-3 overflow-hidden rounded-full bg-slate-100" role="img" aria-label={parts.map((p) => `${p.value} ${p.label}`).join(", ")}>
        {total > 0 && parts.filter((p) => p.value > 0).map((p) => <div key={p.label} className={p.bar} style={{ width: `${(p.value / total) * 100}%` }} />)}
      </div>
      <ul className="mt-3 grid grid-cols-2 gap-x-6 gap-y-1.5 text-[12.5px]">
        {parts.map((p) => <li key={p.label} className="flex items-center gap-2"><span className={cn("h-2.5 w-2.5 rounded-sm", p.dot)} aria-hidden /><span className="text-ink-soft">{p.label}</span><span className="tnum ml-auto font-bold text-ink">{p.value}</span></li>)}
      </ul>
    </div>
  );
}
