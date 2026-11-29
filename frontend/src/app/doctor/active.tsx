import { useEffect, useState } from "react";
import { Navigate, useNavigate } from "react-router-dom";
import { AudioLines, ArrowRight, FileText, Mic, Sparkles, Stethoscope, UploadCloud } from "lucide-react";
import { api } from "../api";
import { ErrorBox, Spinner } from "../components";
import { dayRange, fmtDateTime, localDateKey } from "../lib";
import { Avatar, Btn, Card, CardHead } from "../../mock/ui";
import { DoctorLayout } from "./layout";
import { EncBadge, useStartVisit } from "./shared";
import type { Dashboard, EncounterBrief } from "./types";

const STEPS: [typeof Mic, string, string][] = [
  [Mic, "Record", "Say “Hey Asha, start recording”, or upload a WAV file."],
  [AudioLines, "Speech to text", "The conversation is transcribed with who said what."],
  [Sparkles, "Clinical summary", "Symptoms, history, medicines and plan are pulled out, each linked to what was said."],
  [FileText, "SOAP note", "A draft note you review, correct and sign."],
];

/** The visit the doctor is working on right now. One open visit goes straight to its screen; none shows how to start one. */
export function ActivePage() {
  const navigate = useNavigate();
  const visit = useStartVisit();
  const [open, setOpen] = useState<EncounterBrief[] | null>(null);
  const [next, setNext] = useState<Dashboard["queue"][number] | null>(null);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    api<EncounterBrief[]>("/api/doctor/active").then(setOpen).catch((e: unknown) => setError(e instanceof Error ? e.message : "Could not load your visits."));
  }, []);
  useEffect(() => {
    const { start, end } = dayRange(localDateKey(new Date()));
    api<Dashboard>(`/api/doctor/dashboard?start=${encodeURIComponent(start)}&end=${encodeURIComponent(end)}`).then((d) => setNext(d.queue.find((q) => q.status === "checked_in" || q.status === "in_room") ?? null)).catch(() => undefined);
  }, []);

  if (open && open.length === 1) return <Navigate to={`/doctor/visit/${open[0].id}`} replace />;
  return (
    <DoctorLayout title="Active encounter" crumbs={["Active encounter"]} active="active">
      {visit.toastNode}
      {error && <ErrorBox message={error} />}
      {!open ? <Spinner /> : open.length > 1 ? (
        <Card>
          <CardHead title="You have more than one open visit" hint="Choose the one to continue." />
          <ul className="divide-y divide-hairline">
            {open.map((e) => (
              <li key={e.id}><button type="button" onClick={() => navigate(`/doctor/visit/${e.id}`)} className="flex w-full items-center gap-4 px-5 py-4 text-left hover:bg-slate-50">
                <Avatar name={e.patient?.name ?? "?"} size={42} /><span className="min-w-0 flex-1"><span className="block truncate text-[14.5px] font-semibold text-ink">{e.patient?.name}</span><span className="block truncate text-[12.5px] text-ink-muted">{e.reason || "Visit"} · started {fmtDateTime(e.started_at)}</span></span>
                <EncBadge status={e.status} /><ArrowRight className="h-4 w-4 text-slate-300" aria-hidden /></button></li>
            ))}
          </ul>
        </Card>
      ) : (
        <div className="grid gap-6 xl:grid-cols-[1.2fr_1fr]">
          <Card className="overflow-hidden">
            <div className="flex flex-col items-center px-6 py-12 text-center">
              <span className="grid h-16 w-16 place-items-center rounded-3xl bg-brand-50 text-brand-700"><Stethoscope className="h-8 w-8" aria-hidden /></span>
              <h2 className="mt-5 text-[22px] font-extrabold text-ink">No visit is open</h2>
              <p className="mt-2 max-w-md text-[14px] leading-relaxed text-ink-muted">Open a patient's visit to record, or upload a recording. The visit appears here while you work on it.</p>
              <div className="mt-6 flex flex-wrap justify-center gap-3">
                {next && <Btn icon={Stethoscope} onClick={() => void visit.start({ appointment_id: next.id }, next.id)}>Start with {next.patient.name}</Btn>}
                <Btn variant="ghost" icon={UploadCloud} onClick={() => navigate("/doctor/patients")}>Choose a patient</Btn>
              </div>
              <p className="mt-5 text-[12.5px] text-ink-muted">Or say “Hey Asha, next patient”.</p>
            </div>
          </Card>
          <Card>
            <CardHead title="How a visit works" hint="From the conversation to a signed note." />
            <ol className="space-y-4 px-5 pb-6">
              {STEPS.map(([Icon, title, text], i) => (
                <li key={title} className="flex gap-4"><span className="relative grid h-10 w-10 shrink-0 place-items-center rounded-xl bg-slate-100 text-ink-soft"><Icon className="h-5 w-5" aria-hidden /><span className="absolute -right-1.5 -top-1.5 grid h-5 w-5 place-items-center rounded-full bg-brand-600 text-[10.5px] font-bold text-white">{i + 1}</span></span>
                  <span><span className="block text-[14px] font-bold text-ink">{title}</span><span className="block text-[13px] leading-relaxed text-ink-muted">{text}</span></span></li>
              ))}
            </ol>
          </Card>
        </div>
      )}
    </DoctorLayout>
  );
}
