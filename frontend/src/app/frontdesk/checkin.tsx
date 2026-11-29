import { useCallback, useEffect, useMemo, useState } from "react";
import { useNavigate, useSearchParams } from "react-router-dom";
import { ArrowRight, CalendarClock, Check, CheckCircle2, Loader2, LogIn, PenLine, ShieldCheck, Stethoscope } from "lucide-react";
import { api, ApiError } from "../api";
import { ErrorBox, Modal, Spinner } from "../components";
import { fmtDob, fmtShortDate, fmtTime, relativeDay, SEX_LABEL } from "../lib";
import type { Appt, PatientBrief, PatientDetail } from "../types";
import { Avatar, Btn, Card, cn } from "../../mock/ui";
import { DoctorStatus, todayWindow, type BoardDoctor } from "./dashboard";
import { FrontDeskLayout } from "./layout";
import { ConsentBadge, ConsentPanel, InsuranceBadge, PatientPicker } from "./shared";

type Done = { appointment: Appt; walk_in: boolean; ahead: number };

function Step({ n, title, children, done }: { n: number; title: string; children: React.ReactNode; done?: boolean }) {
  return (
    <Card className="p-5">
      <div className="mb-4 flex items-center gap-3"><span className={cn("grid h-7 w-7 place-items-center rounded-full text-[13px] font-extrabold", done ? "bg-emerald-100 text-emerald-700" : "bg-navy-900 text-white")}>{done ? <Check className="h-4 w-4" aria-hidden /> : n}</span><h2 className="text-[15px] font-extrabold text-ink">{title}</h2></div>
      {children}
    </Card>
  );
}

export function CheckInPage() {
  const navigate = useNavigate();
  const [params, setParams] = useSearchParams();
  const patientId = params.get("patient");
  const [p, setP] = useState<PatientDetail | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [doctors, setDoctors] = useState<BoardDoctor[] | null>(null);
  const [specialty, setSpecialty] = useState("");
  const [doctorId, setDoctorId] = useState("");
  const [touched, setTouched] = useState(false);
  const [reason, setReason] = useState("");
  const [busy, setBusy] = useState(false);
  const [problem, setProblem] = useState<string | null>(null);
  const [consent, setConsent] = useState(false);
  const [done, setDone] = useState<Done | null>(null);
  const query = useMemo(todayWindow, []);

  const load = useCallback(() => { if (patientId) api<PatientDetail>(`/api/patients/${patientId}`).then((d) => { setP(d); setError(null); }).catch((e: unknown) => setError(e instanceof Error ? e.message : "Could not open the patient.")); }, [patientId]);
  useEffect(() => { setP(null); setDone(null); setTouched(false); setDoctorId(""); setProblem(null); load(); }, [load]);
  useEffect(() => {
    const get = () => api<BoardDoctor[]>(`/api/frontdesk/doctors?${query}`).then(setDoctors).catch(() => undefined);
    get();
    const t = window.setInterval(get, 10_000);
    return () => window.clearInterval(t);
  }, [query]);

  const booked = useMemo(() => p?.appointments.filter((a) => a.status === "scheduled" && Math.abs(new Date(a.scheduled_at).getTime() - Date.now()) < 12 * 3600_000).sort((a, b) => a.scheduled_at.localeCompare(b.scheduled_at))[0] ?? null, [p]);
  const here = useMemo(() => p?.appointments.find((a) => (a.status === "checked_in" || a.status === "in_room") && Math.abs(new Date(a.scheduled_at).getTime() - Date.now()) < 12 * 3600_000) ?? null, [p]);
  const last = useMemo(() => p?.appointments.filter((a) => a.status === "completed").sort((a, b) => b.scheduled_at.localeCompare(a.scheduled_at))[0] ?? null, [p]);
  // a sensible default: the booked doctor, otherwise the patient's own doctor
  useEffect(() => { if (!touched && p && doctors) setDoctorId(booked?.doctor.id ?? p.primary_doctor?.id ?? ""); }, [p, doctors, booked, touched]);
  useEffect(() => { if (booked && !reason && !touched) setReason(booked.reason); }, [booked, touched]);       // eslint-disable-line react-hooks/exhaustive-deps

  const specialties = useMemo(() => [...new Set((doctors ?? []).map((d) => d.specialty).filter((s): s is string => !!s))].sort(), [doctors]);
  const shown = (doctors ?? []).filter((d) => !specialty || d.specialty === specialty);
  const chosen = doctors?.find((d) => d.id === doctorId) ?? null;
  const consentOk = p?.consent.status === "valid";

  const checkIn = async () => {
    if (!p) return;
    setBusy(true); setProblem(null);
    try { setDone(await api<Done>("/api/frontdesk/arrivals", { body: { patient_id: p.id, doctor_id: doctorId || null, reason } })); }
    catch (e) {
      if (e instanceof ApiError && e.code === "consent_required") { setConsent(true); load(); }
      else setProblem(e instanceof Error ? e.message : "Could not check in.");
    } finally { setBusy(false); }
  };
  const pick = (b: PatientBrief) => setParams({ patient: b.id });
  const again = () => { setParams({}); setP(null); setDone(null); setReason(""); setSpecialty(""); };

  return (
    <FrontDeskLayout title="Check-in" crumbs={["Check-in"]}>
      {!patientId ? (
        <div className="mx-auto max-w-2xl">
          <Card className="p-6">
            <h2 className="text-[18px] font-extrabold text-ink">Who has arrived?</h2>
            <p className="mb-4 mt-1 text-[13.5px] text-ink-muted">Search by name, patient ID (for example PAT-100101), date of birth or phone. A new patient? Register them first.</p>
            <PatientPicker autoFocus onPick={pick} footer={<button type="button" onClick={() => navigate("/front-desk/register")} className="text-[13px] font-semibold text-brand-700">Register a new patient</button>} />
          </Card>
        </div>
      ) : error ? <ErrorBox message={error} /> : !p ? <Spinner label="Opening the record…" /> : done ? (
        <div className="mx-auto max-w-xl">
          <Card className="p-8 text-center">
            <span className="mx-auto grid h-14 w-14 place-items-center rounded-2xl bg-emerald-50 text-emerald-600"><CheckCircle2 className="h-7 w-7" aria-hidden /></span>
            <h2 className="mt-4 text-[20px] font-extrabold text-ink">{p.name} is checked in</h2>
            <p className="mt-2 text-[14px] leading-relaxed text-ink-soft">Waiting for <strong>{done.appointment.doctor.name}</strong>{done.ahead > 0 ? <> · {done.ahead} {done.ahead === 1 ? "person is" : "people are"} ahead</> : " · next in line"}.<br />{done.walk_in ? "Added as a walk-in." : "Their booked visit is now in the doctor's queue."} The doctor's screen is already updated.</p>
            <div className="mt-6 flex flex-wrap justify-center gap-2"><Btn variant="ghost" onClick={again}>Check in another patient</Btn><Btn icon={ArrowRight} onClick={() => navigate("/front-desk")}>Back to the dashboard</Btn></div>
          </Card>
        </div>
      ) : (
        <div className="grid gap-6 xl:grid-cols-[1fr_1.15fr]">
          <Step n={1} title="Verify the patient" done={!!here}>
            <div className="flex items-center gap-4"><Avatar name={p.name} size={56} />
              <div className="min-w-0 flex-1"><p className="text-[18px] font-extrabold text-ink">{p.name}</p><p className="tnum text-[13px] text-ink-muted">{p.mrn} · {p.age} y · {SEX_LABEL[p.sex] ?? p.sex} · born {fmtDob(p.dob)}</p></div>
              <button type="button" onClick={again} className="rounded-lg px-2.5 py-1.5 text-[12.5px] font-semibold text-ink-soft hover:bg-slate-100">Change</button></div>
            <p className="mt-3 rounded-xl bg-amber-50 px-3.5 py-2 text-[12.5px] text-amber-900 ring-1 ring-inset ring-amber-200">Ask the patient to confirm their name, date of birth and phone number: <strong className="tnum">{p.phone}</strong>.</p>
            <dl className="mt-4 divide-y divide-hairline text-[13.5px]">
              <div className="flex justify-between gap-4 py-2.5"><dt className="text-ink-muted">Last visit</dt><dd className="font-semibold text-ink">{last ? fmtShortDate(last.scheduled_at) : "None on record: first visit"}</dd></div>
              <div className="flex justify-between gap-4 py-2.5"><dt className="text-ink-muted">Today's booking</dt><dd className="text-right font-semibold text-ink">{here ? <span className="text-emerald-700">Already checked in</span> : booked ? `${relativeDay(booked.scheduled_at)} ${fmtTime(booked.scheduled_at)} · ${booked.doctor.name}` : "None: walk-in"}</dd></div>
              <div className="flex items-center justify-between gap-4 py-2.5"><dt className="text-ink-muted">Insurance</dt><dd className="flex items-center gap-2"><InsuranceBadge state={p.insurance} />{p.insurance === "unverified" && <button type="button" onClick={() => void api<PatientDetail>(`/api/patients/${p.id}/insurance/verify`, { method: "POST", body: {} }).then(setP)} className="inline-flex items-center gap-1 text-[12.5px] font-semibold text-brand-700"><ShieldCheck className="h-3.5 w-3.5" aria-hidden />Mark checked</button>}</dd></div>
              <div className="flex items-center justify-between gap-4 py-2.5"><dt className="text-ink-muted">Recording consent</dt><dd className="flex items-center gap-2"><ConsentBadge status={p.consent.status} />{!consentOk && <button type="button" onClick={() => setConsent(true)} className="inline-flex items-center gap-1 text-[12.5px] font-semibold text-brand-700"><PenLine className="h-3.5 w-3.5" aria-hidden />Collect now</button>}</dd></div>
            </dl>
            {!consentOk && <p className="mt-3 rounded-xl bg-rose-50 px-3.5 py-2.5 text-[12.5px] leading-relaxed text-rose-800 ring-1 ring-inset ring-rose-200">Without a valid consent the visit cannot be recorded, so the patient cannot be checked in yet.</p>}
            <button type="button" onClick={() => navigate(`/front-desk/patients/${p.id}`)} className="mt-3 text-[12.5px] font-semibold text-brand-700 hover:underline">Open the full record to correct details</button>
          </Step>

          <Step n={2} title="Assign a doctor and check in">
            {here ? <p className="rounded-xl bg-emerald-50 px-4 py-3 text-[13.5px] text-emerald-900 ring-1 ring-inset ring-emerald-200">{p.name} is already {here.status === "in_room" ? "with" : "waiting for"} {here.doctor.name}.</p> : (
              <>
                {specialties.length > 0 && (
                  <div className="mb-3"><p className="mb-1.5 text-[12.5px] font-semibold text-ink-soft">Needs a specialty?</p>
                    <div className="flex flex-wrap gap-1.5" role="group" aria-label="Specialty">
                      {["", ...specialties].map((s) => <button key={s || "any"} type="button" aria-pressed={specialty === s} onClick={() => setSpecialty(s)} className={cn("rounded-full px-3.5 py-1.5 text-[12.5px] font-semibold ring-1 ring-inset transition", specialty === s ? "bg-brand-50 text-brand-800 ring-brand-300" : "bg-white text-ink-muted ring-hairline hover:text-ink")}>{s || "Any"}</button>)}
                    </div></div>
                )}
                {!doctors ? <Spinner /> : (
                  <ul className="space-y-2" role="radiogroup" aria-label="Doctor">
                    {shown.map((d) => (
                      <li key={d.id}>
                        <label className={cn("flex cursor-pointer items-center gap-3 rounded-2xl p-3.5 ring-1 ring-inset transition", doctorId === d.id ? "bg-brand-50/60 ring-2 ring-brand-500" : "bg-white ring-hairline hover:bg-slate-50")}>
                          <input type="radio" name="doctor" checked={doctorId === d.id} onChange={() => { setDoctorId(d.id); setTouched(true); }} className="h-4 w-4 accent-brand-600" />
                          <Avatar name={d.name} size={38} />
                          <div className="min-w-0 flex-1"><p className="truncate text-[14px] font-bold text-ink">{d.name}{booked?.doctor.id === d.id && <span className="ml-2 text-[11px] font-semibold text-brand-700">booked</span>}</p>
                            <p className="truncate text-[12px] text-ink-muted">{d.specialty ?? "Doctor"} · {d.waiting > 0 ? `${d.waiting} waiting` : "no one waiting"}{d.current_patient ? ` · with ${d.current_patient}` : ""}</p></div>
                          <DoctorStatus d={d} />
                        </label>
                      </li>
                    ))}
                    {shown.length === 0 && <li className="rounded-xl border border-dashed border-slate-300 px-4 py-6 text-center text-[13px] text-ink-muted">No doctor with that specialty.</li>}
                  </ul>
                )}
                <label className="mt-4 block"><span className="mb-1.5 block text-[12.5px] font-semibold text-ink-soft">Reason for the visit</span>
                  <input value={reason} onChange={(e) => { setReason(e.target.value); setTouched(true); }} maxLength={200} placeholder="For example: chest pain, needs cardiology" className="h-11 w-full rounded-xl bg-white px-3.5 text-[14px] ring-1 ring-inset ring-slate-300 focus:outline-none focus:ring-2 focus:ring-brand-500" /></label>
                {problem && <p role="alert" className="mt-3 text-[13px] font-medium text-rose-700">{problem}</p>}
                <div className="mt-5 flex flex-wrap items-center gap-3">
                  <Btn icon={busy ? Loader2 : LogIn} disabled={busy || !doctorId} onClick={() => void checkIn()}>Check in{chosen ? ` · ${chosen.name}` : ""}</Btn>
                  {chosen?.status === "busy" && <p className="flex items-center gap-1.5 text-[12.5px] text-ink-muted"><Stethoscope className="h-4 w-4" aria-hidden />The doctor is busy: the patient will wait in line.</p>}
                  {!booked && !here && <p className="flex items-center gap-1.5 text-[12.5px] text-ink-muted"><CalendarClock className="h-4 w-4" aria-hidden />No booking: this adds a walk-in.</p>}
                </div>
              </>
            )}
          </Step>
        </div>
      )}
      {consent && p && (
        <Modal wide title="Recording consent is needed" subtitle={`${p.name} cannot be checked in until the consent is signed.`} onClose={() => setConsent(false)}>
          <ConsentPanel patient={{ id: p.id, name: p.name }} submitLabel="Save consent" onCancel={() => setConsent(false)} onSaved={(d) => { setP(d); setConsent(false); }} />
        </Modal>
      )}
    </FrontDeskLayout>
  );
}
