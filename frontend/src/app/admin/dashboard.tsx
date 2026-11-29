import { useEffect, useMemo } from "react";
import { useNavigate } from "react-router-dom";
import { ArrowRight, CheckCircle2, ClipboardList, FileCheck2, FileSignature, Send, Stethoscope, Users } from "lucide-react";
import { ErrorBox, formatWhen, Spinner } from "../components";
import { fmtDay, localDateKey } from "../lib";
import { Badge, Card, CardHead, cn } from "../../mock/ui";
import { DayBars, SplitBar } from "./charts";
import { AdminLayout, Kpi, StaffTag, todayQuery, useLoad } from "./layout";
import { actionLabel } from "./audit";
import type { DashboardData } from "./types";

function Tile({ label, value, tone, onClick }: { label: string; value: number; tone?: "warn" | "bad"; onClick?: () => void }) {
  const body = (
    <div className={cn("h-full rounded-2xl p-4 ring-1 ring-inset", tone === "bad" && value ? "bg-rose-50 ring-rose-200" : tone === "warn" && value ? "bg-amber-50 ring-amber-200" : "bg-slate-50 ring-hairline")}>
      <p className="tnum text-[26px] font-extrabold leading-none text-ink">{value}</p>
      <p className="mt-1.5 text-[12.5px] font-semibold text-ink-soft">{label}</p>
    </div>
  );
  return onClick ? <button type="button" onClick={onClick} className="text-left transition hover:-translate-y-0.5">{body}</button> : body;
}

export function DashboardPage() {
  const navigate = useNavigate();
  const query = useMemo(() => todayQuery(), []);
  const { data, error, reload } = useLoad<DashboardData>(`/api/admin/dashboard?${query}`);
  useEffect(() => { const t = window.setInterval(reload, 20_000); return () => window.clearInterval(t); }, [reload]);      // changes made at the desk and by the doctors show up by themselves
  const k = data?.kpis;
  return (
    <AdminLayout title="Dashboard" crumbs={["Dashboard"]}>
      <p className="mb-5 text-[13.5px] text-ink-muted">{fmtDay(localDateKey(new Date()))}</p>
      {error && <ErrorBox message={error} onRetry={reload} />}
      {!data || !k ? !error && <Spinner /> : (
        <div className="space-y-6">
          <div className="grid gap-4 sm:grid-cols-2 xl:grid-cols-6">
            <Kpi icon={Stethoscope} label="Doctors" value={k.doctors} sub={`${k.receptionists} front desk · ${k.admins} admin`} tone="bg-brand-50 text-brand-700" onClick={() => navigate("/admin/users")} />
            <Kpi icon={Users} label="Patients" value={k.patients} sub="active records" tone="bg-sky-50 text-sky-700" onClick={() => navigate("/admin/patients")} />
            <Kpi icon={ClipboardList} label="Encounters" value={k.encounters} sub="all visits recorded" tone="bg-indigo-50 text-indigo-700" onClick={() => navigate("/admin/audit?category=clinical")} />
            <Kpi icon={FileCheck2} label="SOAP notes generated" value={k.soap_generated} tone="bg-ai-50 text-ai-700" onClick={() => navigate("/admin/ai")} />
            <Kpi icon={FileSignature} label="Consents signed" value={k.consent_signed} sub="valid recording consent" tone="bg-emerald-50 text-emerald-700" onClick={() => navigate("/admin/consents")} />
            <Kpi icon={Send} label="Active referrals" value={k.active_referrals} sub="pending or approved" tone="bg-amber-50 text-amber-700" onClick={() => navigate("/admin/referrals")} />
          </div>

          <div className="grid gap-6 xl:grid-cols-3">
            <Card className="xl:col-span-2">
              <CardHead title="Today's activity" hint="What happened at the practice today." />
              <div className="grid gap-3 px-5 pb-5 sm:grid-cols-3 lg:grid-cols-4">
                <Tile label="New patients" value={data.today.new_patients} onClick={() => navigate("/admin/patients")} />
                <Tile label="New encounters" value={data.today.new_encounters} />
                <Tile label="Notes signed" value={data.today.notes_signed} />
                <Tile label="Appointments" value={data.today.appointments} />
                <Tile label="Pending approvals" value={data.today.pending_approvals} tone="warn" onClick={() => navigate("/admin/referrals")} />
                <Tile label="Consents collected" value={data.today.consents_collected} />
                <Tile label="Recordings blocked (no consent)" value={data.today.recordings_blocked} tone="bad" onClick={() => navigate("/admin/audit?action=RECORDING_BLOCKED_NO_CONSENT")} />
                <Tile label="Failed sign-ins" value={data.today.failed_sign_ins} tone="warn" onClick={() => navigate("/admin/audit?category=access")} />
              </div>
            </Card>
            <Card>
              <CardHead title="Needs attention" hint="Things only an administrator can resolve." />
              <div className="px-5 pb-5">
                {data.attention.length === 0 ? (
                  <div className="flex items-center gap-3 rounded-2xl bg-emerald-50 p-4 text-[13.5px] font-semibold text-emerald-800"><CheckCircle2 className="h-5 w-5" aria-hidden />All clear. Nothing is waiting.</div>
                ) : (
                  <ul className="space-y-2">
                    {data.attention.map((a) => (
                      <li key={a.text}>
                        <button type="button" onClick={() => navigate(a.link)} className="flex w-full items-center gap-3 rounded-xl bg-white px-3.5 py-3 text-left text-[13px] font-medium text-ink ring-1 ring-inset ring-hairline transition hover:bg-slate-50">
                          <span className={cn("h-2.5 w-2.5 shrink-0 rounded-full", a.level === "bad" ? "bg-rose-500" : a.level === "warn" ? "bg-amber-500" : "bg-slate-400")} aria-hidden /><span className="flex-1">{a.text}</span><ArrowRight className="h-4 w-4 text-slate-300" aria-hidden />
                        </button>
                      </li>
                    ))}
                  </ul>
                )}
              </div>
            </Card>
          </div>

          <div className="grid gap-6 xl:grid-cols-3">
            <Card className="xl:col-span-2">
              <CardHead title="Last 14 days" hint="Visits recorded and patients registered each day." />
              <div className="px-5 pb-5"><DayBars days={data.series} series={[{ key: "visits", label: "Visits", bar: "bg-gradient-to-t from-brand-600 to-brand-400", dot: "bg-brand-500" }, { key: "patients", label: "New patients", bar: "bg-gradient-to-t from-sky-500 to-sky-300", dot: "bg-sky-400" }]} /></div>
            </Card>
            <Card>
              <CardHead title="Recording consent" hint="Without a valid consent, recording is switched off." />
              <div className="px-5 pb-5">
                <SplitBar parts={[
                  { label: "Valid", value: data.consent.valid, bar: "bg-emerald-500", dot: "bg-emerald-500" }, { label: "Expires soon", value: data.consent.expiring, bar: "bg-amber-400", dot: "bg-amber-400" },
                  { label: "Expired", value: data.consent.expired, bar: "bg-rose-500", dot: "bg-rose-500" }, { label: "Withdrawn", value: data.consent.withdrawn, bar: "bg-slate-500", dot: "bg-slate-500" },
                  { label: "Not signed", value: data.consent.missing, bar: "bg-slate-300", dot: "bg-slate-300" }]} />
              </div>
            </Card>
          </div>

          <Card>
            <CardHead title="Recent activity" hint="The latest entries in the audit log." right={<button type="button" onClick={() => navigate("/admin/audit")} className="h-9 rounded-xl px-3.5 text-[12.5px] font-semibold text-brand-700 hover:bg-brand-50">Open audit logs</button>} />
            <ul className="divide-y divide-hairline border-t border-hairline">
              {data.recent.map((r) => {
                const [text, tone] = actionLabel(r.action);
                return (
                  <li key={r.id} className="flex flex-wrap items-center gap-x-4 gap-y-1 px-5 py-3 text-[13px]">
                    <span className="tnum w-36 shrink-0 text-ink-muted">{formatWhen(r.at)}</span>
                    <span className="min-w-[200px]"><StaffTag s={r.actor} /></span>
                    <Badge tone={tone}>{text}</Badge>
                    {r.patient && <span className="text-ink-soft">{r.patient.name} <span className="tnum text-ink-muted">{r.patient.mrn}</span></span>}
                  </li>
                );
              })}
              {data.recent.length === 0 && <li className="px-5 py-10 text-center text-ink-muted">Nothing recorded yet.</li>}
            </ul>
          </Card>
        </div>
      )}
    </AdminLayout>
  );
}
