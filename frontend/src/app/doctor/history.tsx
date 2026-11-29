import { useEffect, useMemo, useState } from "react";
import { useNavigate } from "react-router-dom";
import { AudioLines, FileText, Search, Sparkles } from "lucide-react";
import { api } from "../api";
import { ErrorBox, Spinner } from "../components";
import { addDays, fmtShortDate, fmtTime, localDateKey, parseDateKey } from "../lib";
import { Avatar, Badge, Card, cn } from "../../mock/ui";
import { DoctorLayout } from "./layout";
import { EncBadge } from "./shared";
import type { EncounterBrief } from "./types";

const PERIODS: [string, string, number | null][] = [["today", "Today", 0], ["week", "Past week", 7], ["month", "Past month", 30], ["quarter", "Past 3 months", 90], ["all", "All time", null]];
export const fmtDuration = (s: number | null) => (s ? (s >= 3600 ? `${Math.floor(s / 3600)} h ${Math.round((s % 3600) / 60)} min` : `${Math.max(1, Math.round(s / 60))} min`) : "—");

function Action({ icon: Icon, label, on, onClick }: { icon: typeof FileText; label: string; on: boolean; onClick: () => void }) {
  return (
    <button type="button" disabled={!on} onClick={onClick} title={on ? undefined : "Not available for this visit"}
      className={cn("inline-flex items-center gap-1.5 rounded-lg px-2.5 py-1.5 text-[12.5px] font-semibold transition", on ? "bg-slate-100 text-ink-soft hover:bg-brand-50 hover:text-brand-700" : "cursor-not-allowed text-slate-300")}>
      <Icon className="h-3.5 w-3.5" aria-hidden />{label}
    </button>
  );
}

/** Past visits with the filters a doctor uses to compare them: period, status, patient. */
export function HistoryPage() {
  const navigate = useNavigate();
  const [period, setPeriod] = useState("month");
  const [status, setStatus] = useState("");
  const [q, setQ] = useState("");
  const [rows, setRows] = useState<EncounterBrief[] | null>(null);
  const [error, setError] = useState<string | null>(null);

  const range = useMemo(() => {
    const days = PERIODS.find((p) => p[0] === period)?.[2];
    if (days === null || days === undefined) return "";
    const today = localDateKey(new Date());
    return `&start=${encodeURIComponent(parseDateKey(addDays(today, -days)).toISOString())}&end=${encodeURIComponent(parseDateKey(addDays(today, 1)).toISOString())}`;
  }, [period]);

  useEffect(() => {
    const t = window.setTimeout(() => {
      setRows(null);
      api<EncounterBrief[]>(`/api/doctor/history?q=${encodeURIComponent(q)}&status=${status}${range}`).then((r) => { setRows(r); setError(null); }).catch((e: unknown) => setError(e instanceof Error ? e.message : "Could not load the history."));
    }, q ? 250 : 0);
    return () => window.clearTimeout(t);
  }, [q, status, range]);

  const open = (e: EncounterBrief, tab: string) => navigate(`/doctor/visit/${e.id}?tab=${tab}`);
  const total = rows?.reduce((n, r) => n + (r.duration_s ?? 0), 0) ?? 0;
  return (
    <DoctorLayout title="Encounter history" crumbs={["Encounter history"]}>
      <div className="mb-5 flex flex-wrap items-center gap-3">
        <div className="inline-flex flex-wrap rounded-xl bg-white p-1 shadow-soft ring-1 ring-hairline" role="group" aria-label="Period">
          {PERIODS.map(([id, label]) => <button key={id} type="button" aria-pressed={period === id} onClick={() => setPeriod(id)} className={cn("rounded-lg px-3.5 py-1.5 text-[13px] font-semibold transition", period === id ? "bg-navy-900 text-white" : "text-ink-muted hover:text-ink")}>{label}</button>)}
        </div>
        <select value={status} onChange={(e) => setStatus(e.target.value)} aria-label="Status" className="h-10 rounded-xl bg-white px-3 text-[13px] font-medium text-ink-soft ring-1 ring-inset ring-hairline">
          <option value="">All statuses</option><option value="signed">Signed</option><option value="review">Ready to sign</option><option value="processing">Preparing</option>
        </select>
        <label className="flex h-10 min-w-[240px] flex-1 items-center gap-2 rounded-xl bg-white px-3 ring-1 ring-inset ring-hairline focus-within:ring-2 focus-within:ring-brand-500 sm:max-w-sm">
          <Search className="h-4 w-4 text-ink-muted" aria-hidden /><input value={q} onChange={(e) => setQ(e.target.value)} placeholder="Patient, ID or complaint" aria-label="Search visits" className="h-full flex-1 bg-transparent text-[13.5px] focus:outline-none" />
        </label>
        {rows && <p className="ml-auto text-[12.5px] text-ink-muted">{rows.length} visit{rows.length === 1 ? "" : "s"}{total ? ` · ${fmtDuration(total)} recorded` : ""}</p>}
      </div>
      {error && <ErrorBox message={error} />}
      {!rows ? <Spinner label="Loading visits…" /> : rows.length === 0 ? <Card className="p-10 text-center text-[14px] text-ink-muted">No visits match these filters.</Card> : (
        <Card className="overflow-hidden">
          <table className="w-full text-left text-[13.5px]">
            <thead className="bg-slate-50 text-[11.5px] uppercase tracking-wider text-ink-muted"><tr><th className="px-5 py-3 font-semibold">Date</th><th className="px-3 py-3 font-semibold">Patient</th><th className="hidden px-3 py-3 font-semibold lg:table-cell">Reason</th><th className="px-3 py-3 font-semibold">Duration</th><th className="px-3 py-3 font-semibold">Status</th><th className="px-3 py-3 font-semibold">View</th></tr></thead>
            <tbody className="divide-y divide-hairline">
              {rows.map((e) => (
                <tr key={e.id} className="transition hover:bg-slate-50/70">
                  <td className="whitespace-nowrap px-5 py-3 text-ink-soft"><span className="font-semibold text-ink">{fmtShortDate(e.started_at)}</span><span className="block text-[12px] text-ink-muted">{fmtTime(e.started_at)}</span></td>
                  <td className="px-3 py-3"><button type="button" onClick={() => e.patient && navigate(`/doctor/patients/${e.patient.id}`)} className="flex items-center gap-3 text-left"><Avatar name={e.patient?.name ?? "?"} size={34} /><span><span className="block font-semibold text-ink hover:text-brand-700">{e.patient?.name}</span><span className="tnum block text-[12px] text-ink-muted">{e.patient?.mrn}</span></span></button></td>
                  <td className="hidden max-w-[260px] px-3 py-3 text-ink-soft lg:table-cell"><span className="line-clamp-2">{e.chief_complaint || e.reason || "Visit"}</span></td>
                  <td className="tnum whitespace-nowrap px-3 py-3 text-ink-soft">{fmtDuration(e.duration_s)}</td>
                  <td className="px-3 py-3"><div className="flex flex-wrap items-center gap-1.5"><EncBadge status={e.status} />{e.edited && <Badge tone="neutral">Edited</Badge>}</div></td>
                  <td className="px-3 py-3"><div className="flex flex-wrap gap-1.5">
                    <Action icon={FileText} label="SOAP" on={e.has_note} onClick={() => open(e, "note")} />
                    <Action icon={AudioLines} label="Transcript" on={e.has_transcript} onClick={() => open(e, "transcript")} />
                    <Action icon={Sparkles} label="Summary" on={e.has_summary} onClick={() => open(e, "summary")} />
                  </div></td>
                </tr>
              ))}
            </tbody>
          </table>
        </Card>
      )}
    </DoctorLayout>
  );
}
