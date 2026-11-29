import { useCallback, useEffect, useState } from "react";
import { useLocation, useNavigate, useParams } from "react-router-dom";
import { ArrowRight, CalendarClock, Check, ClipboardCheck, Loader2, Mail, MapPin, Mic, Phone, Search, Send, ShieldCheck, UserRound } from "lucide-react";
import { api } from "../api";
import { ErrorBox, Spinner } from "../components";
import { fmtDateTime, fmtDob, fmtShortDate, fmtTime, SEX_LABEL } from "../lib";
import { fmtDuration } from "./history";
import { ApptBadge, ConsentBadge, InsuranceBadge } from "../frontdesk/shared";
import { Avatar, Badge, Card, CardHead, cn } from "../../mock/ui";
import { DoctorLayout, useContextPatient } from "./layout";
import { EncBadge, SEX, useStartVisit } from "./shared";
import type { Chart, MyPatient } from "./types";

export function MyPatientsPage() {
  const navigate = useNavigate();
  const [q, setQ] = useState("");
  const [rows, setRows] = useState<MyPatient[] | null>(null);
  const [error, setError] = useState<string | null>(null);
  useEffect(() => {
    const t = window.setTimeout(() => api<MyPatient[]>(`/api/doctor/patients?q=${encodeURIComponent(q)}`).then((r) => { setRows(r); setError(null); }).catch((e: unknown) => setError(e instanceof Error ? e.message : "Could not load patients.")), q ? 200 : 0);
    return () => window.clearTimeout(t);
  }, [q]);
  return (
    <DoctorLayout title="Patients" crumbs={["Patients"]}>
      <label className="mb-5 flex h-11 max-w-md items-center gap-2 rounded-xl bg-white px-3.5 ring-1 ring-inset ring-hairline focus-within:ring-2 focus-within:ring-brand-500">
        <Search className="h-4 w-4 text-ink-muted" aria-hidden /><input value={q} onChange={(e) => setQ(e.target.value)} placeholder="Search by name or patient ID, for example PAT-100003" aria-label="Search my patients" className="h-full flex-1 bg-transparent text-[14px] focus:outline-none" />
      </label>
      {error && <ErrorBox message={error} />}
      {!rows ? <Spinner /> : rows.length === 0 ? <Card className="p-10 text-center text-[14px] text-ink-muted">{q ? "No patient matches that search." : "No patients are on your list yet. They appear here once the front desk books a visit with you."}</Card> : (
        <Card className="overflow-hidden">
          <table className="w-full text-left text-[13.5px]">
            <thead className="bg-slate-50 text-[11.5px] uppercase tracking-wider text-ink-muted"><tr><th className="px-5 py-3 font-semibold">Patient</th><th className="hidden px-3 py-3 font-semibold md:table-cell">Last visit</th><th className="hidden px-3 py-3 font-semibold lg:table-cell">Next visit</th><th className="px-3 py-3 font-semibold">Consent</th><th className="w-10" /></tr></thead>
            <tbody className="divide-y divide-hairline">
              {rows.map((p) => (
                <tr key={p.id} onClick={() => navigate(`/doctor/patients/${p.id}`)} className="cursor-pointer transition hover:bg-slate-50/80">
                  <td className="px-5 py-3"><div className="flex items-center gap-3"><Avatar name={p.name} size={38} /><div><p className="font-semibold text-ink">{p.name} {p.is_demo && <Badge tone="neutral">Demo</Badge>}</p><p className="tnum text-[12px] text-ink-muted">{p.mrn} · {p.age} {SEX(p.sex)}</p></div></div></td>
                  <td className="hidden px-3 py-3 text-ink-soft md:table-cell">{p.last_visit?.signed_at ? <><span className="font-medium">{fmtShortDate(p.last_visit.signed_at)}</span><span className="block text-[12px] text-ink-muted">{p.last_visit.chief_complaint}</span></> : <span className="text-ink-faint">No visit yet</span>}</td>
                  <td className="hidden px-3 py-3 text-ink-soft lg:table-cell">{p.next_appointment ? fmtDateTime(p.next_appointment.scheduled_at) : <span className="text-ink-faint">None booked</span>}</td>
                  <td className="px-3 py-3"><ConsentBadge status={p.consent.status} /></td>
                  <td className="pr-4 text-slate-300"><ArrowRight className="h-4 w-4" aria-hidden /></td>
                </tr>
              ))}
            </tbody>
          </table>
        </Card>
      )}
    </DoctorLayout>
  );
}

export function ChartPage() {
  const { id } = useParams();
  const navigate = useNavigate();
  const visit = useStartVisit();
  const { hash } = useLocation();
  useContextPatient(id);
  const [chart, setChart] = useState<Chart | null>(null);
  const [error, setError] = useState<string | null>(null);
  const load = useCallback(() => { api<Chart>(`/api/doctor/patients/${id}`).then((c) => { setChart(c); setError(null); }).catch((e: unknown) => setError(e instanceof Error ? e.message : "Could not open this chart.")); }, [id]);
  useEffect(() => { setChart(null); load(); }, [load]);

  useEffect(() => { if (chart && hash === "#history") document.getElementById("history")?.scrollIntoView({ behavior: "smooth", block: "start" }); }, [chart, hash]);

  if (error) return <DoctorLayout title="Patient chart" crumbs={["Patients"]} active="patients"><ErrorBox message={error} onRetry={load} /></DoctorLayout>;
  if (!chart) return <DoctorLayout title="Patient chart" crumbs={["Patients"]} active="patients"><Spinner label="Opening the chart…" /></DoctorLayout>;
  const open = chart.open_encounter;
  const today = chart.upcoming.find((a) => a.status === "checked_in" || a.status === "in_room");
  const blocked = !open && chart.consent.status !== "valid" ? `Recording consent is ${chart.consent.status}. The front desk collects it.` : null;

  return (
    <DoctorLayout title="Patient chart" crumbs={["Patients", chart.name]} active="patients">
      {visit.toastNode}
      <div className="sticky top-[72px] z-10 -mx-5 mb-6 border-b border-hairline bg-white/90 px-5 py-4 backdrop-blur-xl lg:-mx-8 lg:px-8">
        <div className="flex flex-wrap items-center gap-x-8 gap-y-3">
          <div className="flex items-center gap-3.5"><Avatar name={chart.name} size={52} /><div><h2 className="text-[19px] font-extrabold text-ink">{chart.name}</h2><p className="tnum text-[12.5px] text-ink-muted">{chart.age} y · {SEX_LABEL[chart.sex]} · DOB {fmtDob(chart.dob)}</p></div></div>
          <dl className="flex flex-wrap gap-x-8 gap-y-2 text-[12.5px]">
            <div><dt className="text-ink-muted">Patient ID</dt><dd className="tnum font-bold text-ink">{chart.mrn}</dd></div>
            <div><dt className="text-ink-muted">Insurance</dt><dd className="font-bold text-ink">{chart.insurance_provider ?? "None"}</dd></div>
            <div><dt className="text-ink-muted">Primary physician</dt><dd className="font-bold text-ink">{chart.primary_doctor ?? "Not set"}</dd></div>
          </dl>
          <div className="ml-auto flex flex-wrap items-center gap-2">
            <ConsentBadge status={chart.consent.status} /><InsuranceBadge state={chart.insurance} />
            {chart.access_type === "shared" && <Badge tone="info">Shared with you</Badge>}
          </div>
        </div>
      </div>

      <div className="grid gap-6 xl:grid-cols-[1.5fr_1fr]">
        <div className="space-y-6">
          <Card className={cn("overflow-hidden", open && "ring-2 ring-brand-300")}>
            <div className={cn("flex flex-wrap items-center gap-4 px-5 py-4", open ? "bg-brand-50" : "bg-slate-50")}>
              <span className={cn("grid h-11 w-11 place-items-center rounded-2xl text-white", open ? "bg-brand-600" : "bg-slate-400")}><Mic className="h-5 w-5" aria-hidden /></span>
              <div className="min-w-0 flex-1">
                <p className="text-[15px] font-extrabold text-ink">{open ? "A visit is open" : "Ready to start a visit"}</p>
                <p className="text-[12.5px] text-ink-muted">{blocked ?? (open ? "Pick up where you left off." : "The assistant listens for “Hey Asha” inside the visit. You can also upload a recording.")}</p>
              </div>
              <button type="button" disabled={!!blocked || visit.busy === "chart"} onClick={() => void visit.start(open || !today ? { patient_id: chart.id } : { appointment_id: today.id }, "chart")}
                className="inline-flex h-10 items-center gap-2 rounded-xl bg-brand-600 px-4 text-[13.5px] font-semibold text-white transition hover:bg-brand-700 disabled:cursor-not-allowed disabled:opacity-50">
                {visit.busy === "chart" ? <Loader2 className="h-4 w-4 animate-spin" aria-hidden /> : <ArrowRight className="h-4 w-4" aria-hidden />}{open ? (open.status === "review" ? "Review and sign" : "Continue visit") : "Start visit"}
              </button>
            </div>
            {!open && !today && !blocked && <p className="border-t border-hairline px-5 py-3 text-[12.5px] text-ink-muted">This patient is not checked in today. You can still start a visit (a walk-in) because their consent is valid.</p>}
          </Card>

          <Card id="history" className="scroll-mt-40">
            <CardHead title="Encounter timeline" hint={chart.history_limited ? "You see your own visits and the last two others (shared access)." : "Newest first. Open any visit to read its SOAP note."} right={<Badge tone="neutral">{chart.history.length}</Badge>} />
            {chart.history.length === 0 ? <p className="px-5 pb-6 text-[13.5px] text-ink-muted">No signed visits yet.</p> : (
              <ul className="space-y-2 px-3 pb-4">
                {chart.history.map((h) => (
                  <li key={h.id}>
                    <button type="button" onClick={() => navigate(`/doctor/visit/${h.id}`)} className="group flex w-full items-start gap-4 rounded-xl px-3 py-3 text-left ring-1 ring-hairline transition hover:bg-slate-50 hover:ring-brand-300">
                      <span className="grid w-14 shrink-0 place-items-center rounded-xl bg-brand-50 py-2 text-brand-800"><span className="text-[10.5px] font-bold uppercase">{h.signed_at ? new Date(h.signed_at).toLocaleDateString([], { month: "short" }) : ""}</span><span className="tnum text-[20px] font-extrabold leading-none">{h.signed_at ? new Date(h.signed_at).getDate() : ""}</span><span className="tnum text-[10.5px] text-brand-700">{h.signed_at ? new Date(h.signed_at).getFullYear() : ""}</span></span>
                      <span className="min-w-0 flex-1">
                        <span className="flex flex-wrap items-center gap-2"><span className="text-[14.5px] font-bold text-ink group-hover:text-brand-700">{h.chief_complaint || h.reason || "Visit"}</span><EncBadge status={h.status} />{h.edited && <Badge tone="neutral">Edited</Badge>}</span>
                        {h.assessment_summary && <span className="mt-0.5 block text-[13px] leading-relaxed text-ink-soft">{h.assessment_summary}</span>}
                        <span className="mt-1 block text-[12px] text-ink-muted">{h.doctor.name} · {fmtTime(h.signed_at ?? h.started_at)}{h.duration_s ? ` · ${fmtDuration(h.duration_s)}` : ""}{h.has_note ? " · SOAP note" : ""}</span>
                      </span>
                      <ArrowRight className="mt-1 h-4 w-4 shrink-0 text-slate-300 transition group-hover:translate-x-0.5 group-hover:text-brand-600" aria-hidden />
                    </button>
                  </li>
                ))}
              </ul>
            )}
          </Card>
        </div>

        <div className="space-y-6">
          <Card>
            <CardHead title="Patient details" right={<button type="button" onClick={() => navigate(`/doctor/referrals?new=${chart.id}`)} className="inline-flex items-center gap-1.5 text-[12.5px] font-semibold text-brand-700 hover:underline"><Send className="h-3.5 w-3.5" aria-hidden />Refer</button>} />
            <dl className="grid grid-cols-2 gap-x-4 gap-y-4 px-5 pb-5 text-[13px]">
              {([["Patient ID", chart.mrn], ["Gender", SEX_LABEL[chart.sex]], ["Date of birth", fmtDob(chart.dob)], ["Age", `${chart.age} years`]] as const).map(([k, v]) => (
                <div key={k}><dt className="text-[11.5px] font-semibold uppercase tracking-wide text-ink-faint">{k}</dt><dd className="tnum mt-0.5 font-semibold text-ink">{v}</dd></div>
              ))}
              <div className="col-span-2 flex items-start gap-2"><Phone className="mt-0.5 h-4 w-4 shrink-0 text-ink-faint" aria-hidden /><span className="tnum font-semibold text-ink">{chart.phone}</span></div>
              {chart.email && <div className="col-span-2 flex items-start gap-2"><Mail className="mt-0.5 h-4 w-4 shrink-0 text-ink-faint" aria-hidden /><span className="break-all font-semibold text-ink">{chart.email}</span></div>}
              {(chart.address_line || chart.city) && <div className="col-span-2 flex items-start gap-2"><MapPin className="mt-0.5 h-4 w-4 shrink-0 text-ink-faint" aria-hidden /><span className="font-semibold text-ink">{[chart.address_line, [chart.city, chart.state].filter(Boolean).join(", "), chart.zip_code].filter(Boolean).join(" · ")}</span></div>}
              {chart.emergency_name && <div className="col-span-2 flex items-start gap-2"><UserRound className="mt-0.5 h-4 w-4 shrink-0 text-ink-faint" aria-hidden /><span><span className="block text-[11.5px] font-semibold uppercase tracking-wide text-ink-faint">Emergency contact</span><span className="font-semibold text-ink">{chart.emergency_name}{chart.emergency_phone ? ` · ${chart.emergency_phone}` : ""}</span></span></div>}
            </dl>
          </Card>
          <Card>
            <CardHead title="Booked with you" />
            {chart.upcoming.length === 0 ? <p className="px-5 pb-5 text-[13.5px] text-ink-muted">Nothing booked.</p> : (
              <ul className="space-y-1 px-3 pb-4">{chart.upcoming.map((a) => (
                <li key={a.id} className="flex items-center gap-3 rounded-xl px-2 py-2.5"><CalendarClock className="h-4 w-4 text-ink-faint" aria-hidden /><div className="min-w-0 flex-1"><p className="text-[13.5px] font-semibold text-ink">{fmtDateTime(a.scheduled_at)}</p><p className="truncate text-[12px] text-ink-muted">{a.reason || "No reason given"}</p></div><ApptBadge status={a.status} /></li>
              ))}</ul>
            )}
          </Card>
          <Card>
            <CardHead title="Before the visit" />
            <ul className="space-y-3 px-5 pb-5 text-[13.5px] text-ink-soft">
              <li className="flex items-start gap-2.5"><span className={cn("mt-0.5 grid h-5 w-5 shrink-0 place-items-center rounded-full", chart.consent.status === "valid" ? "bg-emerald-100 text-emerald-700" : "bg-amber-100 text-amber-700")}>{chart.consent.status === "valid" ? <Check className="h-3 w-3" aria-hidden /> : <ShieldCheck className="h-3 w-3" aria-hidden />}</span>{chart.consent.status === "valid" ? `Recording consent on file (version ${chart.consent.version})` : "Recording consent is not valid"}</li>
              <li className="flex items-start gap-2.5"><span className="mt-0.5 grid h-5 w-5 shrink-0 place-items-center rounded-full bg-emerald-100 text-emerald-700"><ClipboardCheck className="h-3 w-3" aria-hidden /></span>Identity and insurance are handled by the front desk</li>
            </ul>
          </Card>
        </div>
      </div>
    </DoctorLayout>
  );
}
