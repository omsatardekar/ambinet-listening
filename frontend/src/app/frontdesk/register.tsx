import { useState } from "react";
import { useNavigate } from "react-router-dom";
import { ArrowRight, Check, ChevronRight, Loader2, UserPlus } from "lucide-react";
import { api, ApiError } from "../api";
import { Modal, Spinner } from "../components";
import { fmtDateTime, fmtDob } from "../lib";
import type { Appt, PatientBrief, PatientDetail } from "../types";
import { Avatar, Btn, Card, CardHead, cn } from "../../mock/ui";
import { EMPTY_FORM, IDENTITY_FIELDS, localProblems, PatientFields, ScheduleForm, type PatientForm } from "./forms";
import { FrontDeskLayout } from "./layout";
import { ConsentBadge, ConsentPanel, useDoctors, useOptions } from "./shared";

const STEPS = ["Patient", "Insurance", "Consent", "Schedule"];

export function RegisterPage() {
  const navigate = useNavigate();
  const options = useOptions();
  const doctors = useDoctors();
  const [step, setStep] = useState(0);
  const [form, setForm] = useState<PatientForm>(EMPTY_FORM);
  const [errors, setErrors] = useState<Record<string, string>>({});
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [patient, setPatient] = useState<PatientDetail | null>(null);
  const [appt, setAppt] = useState<Appt | null>(null);
  const [twin, setTwin] = useState<PatientBrief | null>(null);

  const next = () => {
    const problems = localProblems(form, "identity");
    setErrors(problems);
    if (Object.keys(problems).length) { setError("Please fix the highlighted fields."); return; }
    setError(null); setStep(1);
  };

  const create = async (confirmDuplicate = false) => {
    const problems = localProblems(form, "insurance");
    setErrors(problems);
    if (Object.keys(problems).length) { setError("Please fix the highlighted fields."); return; }
    setBusy(true); setError(null);
    try {
      setPatient(await api<PatientDetail>("/api/patients", { body: { ...form, confirm_duplicate: confirmDuplicate } }));
      setTwin(null); setStep(2);
    } catch (e) {
      if (e instanceof ApiError && e.code === "possible_duplicate") setTwin(e.data?.patient as PatientBrief);
      else if (e instanceof ApiError) {
        setErrors(e.fields); setError(e.message);
        if (Object.keys(e.fields).some((f) => (IDENTITY_FIELDS as readonly string[]).includes(f))) setStep(0);          // the problem is on the first page: go back to it
      } else setError("Could not register the patient.");
    } finally { setBusy(false); }
  };

  const reset = () => { setForm(EMPTY_FORM); setErrors({}); setError(null); setPatient(null); setAppt(null); setTwin(null); setStep(0); };
  const done = step === 4;

  return (
    <FrontDeskLayout title="Register patient" crumbs={["Patients", "New registration"]}>
      <ol className="mb-6 flex flex-wrap items-center gap-2" aria-label="Registration steps">
        {STEPS.map((s, i) => {
          const complete = i < step || done;
          return (
            <li key={s} className="flex items-center gap-2" aria-current={i === step ? "step" : undefined}>
              <span className={cn("flex items-center gap-2.5 rounded-full py-1.5 pl-1.5 pr-4 text-[13px] font-bold ring-1", complete ? "bg-emerald-50 text-emerald-800 ring-emerald-200" : i === step ? "bg-navy-900 text-white shadow-lift ring-navy-900" : "bg-white text-ink-muted ring-hairline")}>
                <span className={cn("grid h-7 w-7 place-items-center rounded-full text-[12px]", complete ? "bg-emerald-500 text-white" : i === step ? "bg-brand-500 text-white" : "bg-slate-100")}>{complete ? <Check className="h-3.5 w-3.5" aria-hidden /> : i + 1}</span>{s}
              </span>
              {i < STEPS.length - 1 && <ChevronRight className="h-4 w-4 text-slate-300" aria-hidden />}
            </li>
          );
        })}
      </ol>

      {!options ? <Spinner /> : done && patient ? (
        <Card className="mx-auto max-w-2xl p-8 text-center">
          <span className="mx-auto grid h-16 w-16 place-items-center rounded-full bg-emerald-100 text-emerald-600"><Check className="h-8 w-8" aria-hidden /></span>
          <h2 className="mt-5 text-[24px] font-extrabold text-ink">{patient.name} is registered</h2>
          <p className="tnum mt-1 text-[14px] text-ink-muted">Patient ID {patient.mrn}</p>
          <ul className="mx-auto mt-6 max-w-sm space-y-2 text-left text-[13.5px]">
            <li className="flex items-center justify-between rounded-xl bg-slate-50 px-4 py-2.5 ring-1 ring-hairline"><span className="text-ink-soft">Recording consent</span><ConsentBadge status={patient.consent.status} /></li>
            <li className="flex items-center justify-between rounded-xl bg-slate-50 px-4 py-2.5 ring-1 ring-hairline"><span className="text-ink-soft">First visit</span><span className="tnum font-semibold text-ink">{appt ? `${fmtDateTime(appt.scheduled_at)} · ${appt.doctor.name}` : "Not booked yet"}</span></li>
          </ul>
          <div className="mt-8 flex flex-wrap justify-center gap-2"><Btn variant="ghost" onClick={reset}>Register another patient</Btn><Btn variant="ghost" onClick={() => navigate(`/front-desk/patients/${patient.id}`)}>Open patient record</Btn><Btn variant="ghost" onClick={() => navigate("/front-desk")}>Back to the dashboard</Btn><Btn icon={ArrowRight} onClick={() => navigate(`/front-desk/check-in?patient=${patient.id}`)}>Check in now</Btn></div>
        </Card>
      ) : (
        <div className="grid gap-6 xl:grid-cols-[1.5fr_1fr]">
          <Card>
            {step === 0 && (<>
              <CardHead title="Patient details" hint="As shown on a photo ID. Fields marked * are required." />
              <div className="px-5 pb-5"><PatientFields part="identity" form={form} setForm={setForm} errors={errors} options={options} doctors={doctors} /></div>
              {error && <p role="alert" className="mx-5 mb-4 rounded-xl bg-rose-50 px-3.5 py-2.5 text-[13px] text-rose-800 ring-1 ring-rose-200">{error}</p>}
              <div className="flex items-center justify-end gap-2 border-t border-hairline px-5 py-4"><Btn icon={ChevronRight} onClick={next}>Continue to insurance</Btn></div>
            </>)}
            {step === 1 && (<>
              <CardHead title="Insurance and care team" hint="Choose Self-pay if the patient has no insurance." />
              <div className="px-5 pb-5"><PatientFields part="insurance" form={form} setForm={setForm} errors={errors} options={options} doctors={doctors} /></div>
              {error && <p role="alert" className="mx-5 mb-4 rounded-xl bg-rose-50 px-3.5 py-2.5 text-[13px] text-rose-800 ring-1 ring-rose-200">{error}</p>}
              <div className="flex items-center justify-between border-t border-hairline px-5 py-4"><Btn variant="ghost" onClick={() => { setError(null); setStep(0); }}>Back</Btn><Btn icon={busy ? Loader2 : UserPlus} disabled={busy} onClick={() => void create()}>{busy ? "Registering…" : "Register patient"}</Btn></div>
            </>)}
            {step === 2 && patient && (<>
              <CardHead title="Recording consent" hint="Required before any visit can be recorded. The patient reads and signs." />
              <div className="px-5 pb-5"><ConsentPanel patient={{ id: patient.id, name: patient.name }} submitLabel="Save and continue" onSaved={(d) => { setPatient(d); setStep(3); }} /></div>
              <div className="border-t border-hairline px-5 py-3.5"><button type="button" onClick={() => setStep(3)} className="text-[13px] font-semibold text-ink-muted hover:text-ink">Skip for now (the patient cannot be checked in without it)</button></div>
            </>)}
            {step === 3 && patient && (<>
              <CardHead title="First visit" hint="Pick a doctor and a free time, or skip and book later." />
              <div className="px-5 pb-5"><ScheduleForm patient={{ id: patient.id, name: patient.name }} doctorId={patient.primary_doctor?.id} submitLabel="Book and finish" onSaved={(a) => { setAppt(a); setStep(4); }} /></div>
              <div className="border-t border-hairline px-5 py-3.5"><button type="button" onClick={() => setStep(4)} className="text-[13px] font-semibold text-ink-muted hover:text-ink">Skip, I will book later</button></div>
            </>)}
          </Card>

          <div className="space-y-6">
            <Card>
              <CardHead title="Summary" />
              <div className="flex items-center gap-3.5 px-5 pb-4"><Avatar name={`${form.first_name} ${form.last_name}`.trim() || "New patient"} size={52} />
                <div><p className="text-[16px] font-extrabold text-ink">{`${form.first_name} ${form.last_name}`.trim() || "New patient"}</p><p className="tnum text-[12.5px] text-ink-muted">{form.dob ? `DOB ${fmtDob(form.dob)}` : "Date of birth not entered"}</p></div></div>
              <dl className="space-y-3 border-t border-hairline px-5 py-4 text-[13px]">
                <div className="flex justify-between gap-4"><dt className="text-ink-muted">Patient ID</dt><dd className="tnum font-bold text-ink">{patient?.mrn ?? "Assigned when registered"}</dd></div>
                <div className="flex justify-between gap-4"><dt className="text-ink-muted">Phone</dt><dd className="tnum font-bold text-ink">{form.phone || "–"}</dd></div>
                <div className="flex justify-between gap-4"><dt className="text-ink-muted">Insurance</dt><dd className="font-bold text-ink">{form.insurance_provider || "–"}</dd></div>
              </dl>
            </Card>
            <Card className="bg-gradient-to-br from-brand-50 to-white"><p className="p-5 text-[12.5px] leading-relaxed text-ink-soft">The front desk sees registration, insurance and consent. Clinical notes and recordings are visible to the treating clinician only.</p></Card>
          </div>
        </div>
      )}

      {twin && (
        <Modal title="This patient may already be registered" subtitle="A patient with the same name and date of birth exists." onClose={() => setTwin(null)}>
          <div className="flex items-center gap-3 rounded-2xl bg-slate-50 p-4 ring-1 ring-hairline"><Avatar name={twin.name} size={44} />
            <div><p className="text-[15px] font-bold text-ink">{twin.name}</p><p className="tnum text-[12.5px] text-ink-muted">DOB {fmtDob(twin.dob)} · {twin.mrn} · {twin.phone}</p></div></div>
          <p className="mt-4 text-[13px] leading-relaxed text-ink-soft">Registering the same person twice splits their record. Open the existing patient unless this is really a different person.</p>
          <div className="mt-6 flex flex-wrap justify-end gap-2">
            <button type="button" onClick={() => void create(true)} disabled={busy} className="h-10 rounded-xl px-4 text-[13.5px] font-semibold text-ink-soft hover:bg-slate-100">Different person, register anyway</button>
            <Btn onClick={() => navigate(`/front-desk/patients/${twin.id}`)}>Open existing patient</Btn>
          </div>
        </Modal>
      )}
    </FrontDeskLayout>
  );
}
