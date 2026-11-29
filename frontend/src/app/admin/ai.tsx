import { useMemo, useState } from "react";
import { AlertTriangle, AudioLines, CheckCircle2, FileText, Mic, Radio, Timer, XCircle } from "lucide-react";
import { ErrorBox, formatWhen, Spinner } from "../components";
import { Badge, Card, CardHead, cn } from "../../mock/ui";
import { DayBars } from "./charts";
import { AdminLayout, Kpi, THEAD, Th, todayQuery, useLoad } from "./layout";
import type { AiData } from "./types";

const mins = (s: number | null) => (s === null ? "–" : s >= 90 ? `${Math.round(s / 60)} min` : `${s} s`);

function Mini({ label, value, sub, tone }: { label: string; value: string | number; sub?: string; tone?: "bad" | "ok" }) {
  return (
    <div className={cn("rounded-2xl p-4 ring-1 ring-inset", tone === "bad" ? "bg-rose-50 ring-rose-200" : "bg-slate-50 ring-hairline")}>
      <p className="tnum text-[24px] font-extrabold leading-none text-ink">{value}</p><p className="mt-1.5 text-[12.5px] font-semibold text-ink-soft">{label}</p>{sub && <p className="mt-0.5 text-[11.5px] text-ink-muted">{sub}</p>}
    </div>
  );
}

export function AiPage() {
  const [days, setDays] = useState(14);
  const base = useMemo(() => todayQuery(), []);
  const { data, error, reload } = useLoad<AiData>(`/api/admin/ai?${base}&days=${days}`);
  const u = data?.usage;
  const failRate = u && u.soap.total ? Math.round((u.soap.failed / u.soap.total) * 100) : 0;
  return (
    <AdminLayout title="AI monitoring" crumbs={["AI monitoring"]}>
      <div className="mb-5 flex flex-wrap items-center gap-3">
        <div className="inline-flex rounded-xl bg-white p-1 shadow-soft ring-1 ring-hairline" role="group" aria-label="Period">
          {[7, 14, 30].map((d) => <button key={d} type="button" aria-pressed={days === d} onClick={() => setDays(d)} className={cn("rounded-lg px-4 py-1.5 text-[13px] font-semibold transition", days === d ? "bg-navy-900 text-white" : "text-ink-muted hover:text-ink")}>Last {d} days</button>)}
        </div>
        <button type="button" onClick={reload} className="h-10 rounded-xl px-4 text-[13px] font-semibold text-brand-700 hover:bg-brand-50">Refresh</button>
        <p className="ml-auto text-[12.5px] text-ink-muted">Counts and timings only. No patient content is shown here.</p>
      </div>
      {error && <ErrorBox message={error} onRetry={reload} />}
      {!data || !u ? !error && <Spinner /> : (
        <div className="space-y-6">
          <Card>
            <CardHead title="Ambient sessions today" hint="Conversations being recorded and processed right now." />
            <div className="grid gap-3 px-5 pb-5 sm:grid-cols-2 lg:grid-cols-4 xl:grid-cols-7">
              <Mini label="Visits today" value={data.sessions.visits} />
              <Mini label="Recorded live (ambient)" value={data.sessions.ambient} />
              <Mini label="Uploaded recordings" value={data.sessions.uploaded} />
              <Mini label="Recording now" value={data.sessions.recording_now} sub={data.sessions.recording_now ? "a visit is open" : "nobody recording"} />
              <Mini label="Being processed" value={data.sessions.processing} />
              <Mini label="Waiting for the doctor" value={data.sessions.waiting_review} sub="drafts to review" />
              <Mini label="Recorded today" value={`${data.sessions.recorded_minutes} min`} sub={`${data.sessions.signed_today} notes signed`} />
            </div>
          </Card>

          <div className="grid gap-4 sm:grid-cols-2 xl:grid-cols-4">
            <Kpi icon={AudioLines} label="Transcriptions" value={u.transcripts} sub={`${u.ambient} ambient · ${u.uploaded} uploaded`} tone="bg-brand-50 text-brand-700" />
            <Kpi icon={FileText} label="Clinical summaries" value={u.summaries.ok} sub={u.summaries.failed ? `${u.summaries.failed} failed` : "none failed"} tone="bg-sky-50 text-sky-700" />
            <Kpi icon={CheckCircle2} label="SOAP notes generated" value={u.soap.ok} sub={u.soap.warnings ? `${u.soap.warnings} with warnings` : "no warnings"} tone="bg-ai-50 text-ai-700" />
            <Kpi icon={XCircle} label="Failures" value={data.failure_count} sub={u.soap.total ? `${failRate}% of SOAP runs failed` : `in ${u.days} days`} tone={data.failure_count ? "bg-rose-50 text-rose-700" : "bg-emerald-50 text-emerald-700"} />
          </div>

          <div className="grid gap-6 xl:grid-cols-3">
            <Card className="xl:col-span-2">
              <CardHead title={`AI usage, last ${u.days} days`} hint="Transcripts and SOAP notes made each day, and what went wrong." />
              <div className="px-5 pb-5"><DayBars days={data.series} series={[
                { key: "transcripts", label: "Transcripts", bar: "bg-gradient-to-t from-brand-600 to-brand-400", dot: "bg-brand-500" }, { key: "soap", label: "SOAP notes", bar: "bg-gradient-to-t from-ai-600 to-ai-400", dot: "bg-ai-500" },
                { key: "failures", label: "Failures", bar: "bg-gradient-to-t from-rose-600 to-rose-400", dot: "bg-rose-500" }]} /></div>
            </Card>
            <Card>
              <CardHead title="Quality and speed" hint="How the AI steps are doing." />
              <dl className="divide-y divide-hairline px-5 pb-4 text-[13.5px]">
                {([
                  ["Average conversation", mins(u.avg_conversation_s), Mic], ["Clinical summary takes", mins(u.summaries.avg_seconds), Timer], ["SOAP note takes", mins(u.soap.avg_seconds), Timer],
                  ["Notes signed", String(u.notes_signed), CheckCircle2], ["Signed after the doctor edited them", u.edited_share === null ? "–" : `${u.edited_share}%`, FileText],
                  ["Corrections suggested by the model", u.corrections_total ? `${u.corrections_with_model} of ${u.corrections_total}` : "–", Radio],
                ] as const).map(([k, v, Icon]) => <div key={k} className="flex items-center gap-3 py-2.5"><Icon className="h-4 w-4 text-ink-muted" aria-hidden /><dt className="flex-1 text-ink-soft">{k}</dt><dd className="tnum font-bold text-ink">{v}</dd></div>)}
              </dl>
            </Card>
          </div>

          <div className="grid gap-6 xl:grid-cols-3">
            <Card>
              <CardHead title="Services" hint="Whether each part is set up and running." />
              <ul className="divide-y divide-hairline border-t border-hairline">
                {data.health.map((h) => <li key={h.key} className="flex items-start gap-3 px-5 py-3"><span className={cn("mt-1 h-2.5 w-2.5 shrink-0 rounded-full", h.ok ? "bg-emerald-500" : "bg-amber-500")} aria-hidden /><div className="flex-1"><p className="text-[13.5px] font-semibold text-ink">{h.label}</p><p className="text-[12px] text-ink-muted">{h.detail}</p></div><Badge tone={h.ok ? "ok" : "warn"}>{h.ok ? "OK" : "Check"}</Badge></li>)}
              </ul>
            </Card>
            <Card className="xl:col-span-2">
              <CardHead title="Recent failures" hint={data.failure_count ? `${data.failure_count} in the last ${u.days} days. Newest first.` : "Nothing has failed in this period."} />
              {data.failures.length === 0 ? <div className="flex items-center gap-3 px-5 pb-6 text-[13.5px] font-semibold text-emerald-800"><CheckCircle2 className="h-5 w-5" aria-hidden />All AI steps completed.</div> : (
                <div className="overflow-x-auto"><table className="w-full min-w-[640px] text-left text-[13px]">
                  <thead><tr className={THEAD}><Th>When</Th><Th>Step</Th><Th>Visit</Th><Th>What happened</Th></tr></thead>
                  <tbody className="divide-y divide-hairline">
                    {data.failures.map((f, i) => (
                      <tr key={i} className="align-top">
                        <td className="tnum whitespace-nowrap px-5 py-3 text-ink-soft">{formatWhen(f.at)}</td>
                        <td className="px-3 py-3"><Badge tone="bad">{f.kind}</Badge></td>
                        <td className="px-3 py-3">{f.patient ? <><p className="font-semibold text-ink">{f.patient.name}</p><p className="tnum text-[11.5px] text-ink-muted">{f.patient.mrn}{f.doctor ? ` · ${f.doctor.staff_code}` : ""}</p></> : <span className="text-ink-muted">–</span>}</td>
                        <td className="px-5 py-3 text-ink-soft"><span className="inline-flex items-start gap-1.5"><AlertTriangle className="mt-0.5 h-3.5 w-3.5 shrink-0 text-amber-600" aria-hidden /><span>{f.message ?? "Failed"}{f.code && <span className="tnum ml-1 text-[11px] text-ink-muted">({f.code})</span>}</span></span></td>
                      </tr>
                    ))}
                  </tbody>
                </table></div>
              )}
            </Card>
          </div>
        </div>
      )}
    </AdminLayout>
  );
}
