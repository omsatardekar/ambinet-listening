import { useCallback, useEffect, useState } from "react";
import { useNavigate, useParams } from "react-router-dom";
import { Ban, CalendarPlus, Check, Info, Loader2, Mail, MapPin, PenLine, Phone, ShieldCheck, UserPlus, Pencil, LogIn } from "lucide-react";
import { api, ApiError } from "../api";
import { ErrorBox, Modal, Spinner, useToast } from "../components";
import { fmtDateTime, fmtDob, fmtShortDate, fmtTime, fullAddress, relativeDay, SEX_LABEL } from "../lib";
import type { Appt, PatientBrief, PatientDetail } from "../types";
import { Avatar, Badge, Btn, Card, CardHead } from "../../mock/ui";
import { useAppointmentActions } from "./actions";
import { formFromPatient, localProblems, PatientFields, ScheduleForm, type PatientForm } from "./forms";
import { FrontDeskLayout } from "./layout";
import { ApptBadge, ConsentBadge, ConsentPanel, InsuranceBadge, useDoctors, useOptions } from "./shared";

/* ------------------------------------------------------------------ list */
export function PatientsPage() {
  const navigate = useNavigate();
  const [q, setQ] = useState("");
  const [rows, setRows] = useState<PatientBrief[] | null>(null);
  const [error, setError] = useState<string | null>(null);
  useEffect(() => {
    const t = window.setTimeout(() => {
      api<PatientBrief[]>(`/api/patients?q=${encodeURIComponent(q)}&limit=50`).then((r) => { setRows(r); setError(null); }).catch((e: unknown) => setError(e instanceof Error ? e.message : "Could not search."));
    }, q ? 200 : 0);
    return () => window.clearTimeout(t);
  }, [q]);

  return (
    <FrontDeskLayout title="Find a patient" crumbs={["Find a patient"]}>
      <div className="mb-5 flex flex-wrap items-center gap-3">
        <label className="flex h-12 min-w-[280px] flex-1 items-center gap-3 rounded-2xl bg-white px-4 shadow-soft ring-1 ring-hairline focus-within:ring-2 focus-within:ring-brand-500">
          <input value={q} onChange={(e) => setQ(e.target.value)} placeholder="Search by name, date of birth (03/14/1992), ID or phone" aria-label="Search patients" className="h-full flex-1 bg-transparent text-[14px] text-ink outline-none placeholder:text-ink-muted" autoFocus />
        </label>
        <Btn icon={UserPlus} onClick={() => navigate("/front-desk/register")}>New patient</Btn>
      </div>
      <Card>
        {error ? <div className="p-5"><ErrorBox message={error} /></div> : !rows ? <Spinner /> : (
          <div className="overflow-x-auto">
            <table className="w-full min-w-[820px] text-left text-[13.5px]">
              <caption className="sr-only">Patients</caption>
              <thead><tr className="border-b border-hairline bg-slate-50 text-[11px] font-bold uppercase tracking-[0.12em] text-ink-muted"><th className="px-5 py-3">Patient</th><th className="px-3 py-3">Date of birth</th><th className="px-3 py-3">ID</th><th className="px-3 py-3">Phone</th><th className="px-3 py-3">Consent</th><th className="px-3 py-3">Insurance</th><th className="px-3 py-3">Last visit</th><th className="px-3 py-3">Next visit</th><th className="px-5 py-3"><span className="sr-only">Check in</span></th></tr></thead>
              <tbody className="divide-y divide-hairline">
                {rows.map((p) => (
                  <tr key={p.id} tabIndex={0} onClick={() => navigate(`/front-desk/patients/${p.id}`)} onKeyDown={(e) => { if (e.key === "Enter") navigate(`/front-desk/patients/${p.id}`); }} className="cursor-pointer transition hover:bg-slate-50/80 focus:bg-brand-50/40">
                    <td className="px-5 py-3"><div className="flex items-center gap-3"><Avatar name={p.name} size={36} /><div><p className="font-semibold text-ink">{p.name}{p.is_demo && <span className="ml-2 rounded-md bg-ai-50 px-1.5 py-0.5 text-[10px] font-bold uppercase text-ai-700">Demo</span>}</p><p className="text-[12px] text-ink-muted">{p.age} y · {SEX_LABEL[p.sex] ?? p.sex}</p></div></div></td>
                    <td className="tnum px-3 py-3 text-ink-soft">{fmtDob(p.dob)}</td>
                    <td className="tnum px-3 py-3 text-ink-soft">{p.mrn}</td>
                    <td className="tnum px-3 py-3 text-ink-soft">{p.phone}</td>
                    <td className="px-3 py-3"><ConsentBadge status={p.consent.status} /></td>
                    <td className="px-3 py-3"><InsuranceBadge state={p.insurance} /></td>
                    <td className="tnum px-3 py-3 text-ink-soft">{p.last_visit ? fmtShortDate(p.last_visit) : <span className="text-ink-faint">First visit</span>}</td>
                    <td className="px-3 py-3 text-ink-soft">{p.next_appointment ? <span><span className="font-semibold text-ink">{relativeDay(p.next_appointment.scheduled_at)}</span> <span className="tnum">{fmtTime(p.next_appointment.scheduled_at)}</span></span> : <span className="text-ink-faint">None</span>}</td>
                    <td className="px-5 py-3 text-right"><button type="button" onClick={(e) => { e.stopPropagation(); navigate(`/front-desk/check-in?patient=${p.id}`); }} className="rounded-lg px-3 py-1.5 text-[12.5px] font-semibold text-brand-700 hover:bg-brand-50">Check in</button></td>
                  </tr>
                ))}
                {rows.length === 0 && <tr><td colSpan={9} className="px-5 py-16 text-center text-[13.5px] text-ink-muted">{q ? "No patient matches your search." : "No patients are registered yet."}</td></tr>}
              </tbody>
            </table>
          </div>
        )}
      </Card>
    </FrontDeskLayout>
  );
}

/* ------------------------------------------------------------------ edit dialog */
function EditPatientModal({ patient, onClose, onSaved }: { patient: PatientDetail; onClose: () => void; onSaved: (p: PatientDetail) => void }) {
  const options = useOptions();
  const doctors = useDoctors();
  const [form, setForm] = useState<PatientForm>(() => formFromPatient(patient));
  const [errors, setErrors] = useState<Record<string, string>>({});
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const save = async () => {
    const problems = { ...localProblems(form, "identity"), ...localProblems(form, "insurance") };
    setErrors(problems);
    if (Object.keys(problems).length) { setError("Please fix the highlighted fields."); return; }
    setBusy(true); setError(null);
    try { onSaved(await api<PatientDetail>(`/api/patients/${patient.id}`, { method: "PATCH", body: form })); }
    catch (e) { if (e instanceof ApiError) setErrors(e.fields); setError(e instanceof Error ? e.message : "Could not save."); }
    finally { setBusy(false); }
  };
  return (
    <Modal wide title="Edit patient details" subtitle={`${patient.name} · ${patient.mrn}`} onClose={onClose}>
      {!options ? <Spinner /> : (
        <div className="space-y-6">
          <div><h3 className="mb-3 text-[13px] font-extrabold uppercase tracking-wider text-ink-muted">Patient</h3><PatientFields part="identity" form={form} setForm={setForm} errors={errors} options={options} doctors={doctors} /></div>
          <div><h3 className="mb-3 text-[13px] font-extrabold uppercase tracking-wider text-ink-muted">Insurance and care team</h3><PatientFields part="insurance" form={form} setForm={setForm} errors={errors} options={options} doctors={doctors} />
            <p className="mt-2 flex items-center gap-1.5 text-[12px] text-ink-muted"><Info className="h-3.5 w-3.5" aria-hidden />Changing the insurance card means it has to be verified again.</p></div>
          {error && <div role="alert" className="rounded-xl bg-rose-50 px-3.5 py-2.5 text-[13px] text-rose-800 ring-1 ring-rose-200">{error}</div>}
          <div className="flex justify-end gap-2"><button type="button" onClick={onClose} className="h-10 rounded-xl px-4 text-[13.5px] font-semibold text-ink-soft hover:bg-slate-100">Cancel</button><Btn onClick={() => void save()} disabled={busy} icon={busy ? Loader2 : Check}>Save changes</Btn></div>
        </div>
      )}
    </Modal>
  );
}

/* ------------------------------------------------------------------ one patient */
const Row = ({ icon: Icon, label, children }: { icon?: typeof Phone; label: string; children: React.ReactNode }) => (
  <div className="flex items-start gap-3 py-2.5">{Icon && <Icon className="mt-0.5 h-4 w-4 shrink-0 text-ink-faint" aria-hidden />}<div className="min-w-0"><p className="text-[11.5px] font-semibold uppercase tracking-wider text-ink-faint">{label}</p><div className="text-[14px] text-ink">{children}</div></div></div>
);

export function PatientPage() {
  const { id = "" } = useParams();
  const navigate = useNavigate();
  const [p, setP] = useState<PatientDetail | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [dialog, setDialog] = useState<"edit" | "consent" | "withdraw" | "book" | null>(null);
  const [reason, setReason] = useState("");
  const [busy, setBusy] = useState(false);
  const [toast, toastNode] = useToast();

  const load = useCallback(() => { api<PatientDetail>(`/api/patients/${id}`).then((d) => { setP(d); setError(null); }).catch((e: unknown) => setError(e instanceof ApiError && e.status === 404 ? "This patient could not be found." : e instanceof Error ? e.message : "Could not load the patient.")); }, [id]);
  useEffect(() => { setP(null); load(); }, [load]);
  const act = useAppointmentActions(load);

  const mutate = async (fn: () => Promise<PatientDetail>, done: string) => {
    setBusy(true);
    try { setP(await fn()); toast(done); setDialog(null); }
    catch (e) { toast(e instanceof Error ? e.message : "That did not work."); }
    finally { setBusy(false); }
  };

  if (error) return <FrontDeskLayout title="Patient" crumbs={["Patients"]}><ErrorBox message={error} /></FrontDeskLayout>;
  if (!p) return <FrontDeskLayout title="Patient" crumbs={["Patients"]}><Spinner label="Opening the record…" /></FrontDeskLayout>;

  const upcoming = p.appointments.filter((a) => a.status === "checked_in" || a.status === "in_room" || (a.status === "scheduled" && new Date(a.scheduled_at).getTime() > Date.now() - 3 * 3600_000)).sort((a, b) => a.scheduled_at.localeCompare(b.scheduled_at));
  const earlier = p.appointments.filter((a) => !upcoming.includes(a)).slice(0, 8);
  const c = p.consent;

  const ApptRow = ({ a, actions }: { a: Appt; actions: boolean }) => (
    <li className="flex flex-wrap items-center gap-x-4 gap-y-2 px-5 py-3.5">
      <div className="w-[120px]"><p className="text-[13.5px] font-bold text-ink">{relativeDay(a.scheduled_at)}</p><p className="tnum text-[12px] text-ink-muted">{fmtTime(a.scheduled_at)} · {a.duration_min} min</p></div>
      <div className="min-w-0 flex-1"><p className="truncate text-[13.5px] font-semibold text-ink">{a.doctor.name}</p><p className="truncate text-[12px] text-ink-muted">{a.reason || "No reason given"}</p></div>
      <ApptBadge status={a.status} />
      {actions && a.status === "scheduled" && <span className="flex gap-1"><button type="button" onClick={() => void act.checkIn(a)} className="rounded-lg px-2.5 py-1.5 text-[12.5px] font-semibold text-brand-700 hover:bg-brand-50">Check in</button><button type="button" onClick={() => act.askMove(a)} className="rounded-lg px-2.5 py-1.5 text-[12.5px] font-semibold text-ink-soft hover:bg-slate-100">Change</button><button type="button" onClick={() => act.askCancel(a)} className="rounded-lg px-2.5 py-1.5 text-[12.5px] font-semibold text-rose-700 hover:bg-rose-50">Cancel</button></span>}
    </li>
  );

  return (
    <FrontDeskLayout title={p.name} crumbs={["Patients", p.mrn]}>
      {act.modals}{toastNode}
      <Card className="mb-6 p-5">
        <div className="flex flex-wrap items-center gap-x-8 gap-y-4">
          <div className="flex items-center gap-4"><Avatar name={p.name} size={60} />
            <div><h2 className="text-[22px] font-extrabold text-ink">{p.name}{p.is_demo && <span className="ml-2 align-middle rounded-md bg-ai-50 px-1.5 py-0.5 text-[10px] font-bold uppercase text-ai-700">Demo</span>}</h2>
              <p className="tnum text-[13px] text-ink-muted">{p.age} y · {SEX_LABEL[p.sex] ?? p.sex} · DOB {fmtDob(p.dob)}</p></div></div>
          <dl className="flex flex-wrap gap-x-8 gap-y-2 text-[12.5px]"><div><dt className="text-ink-muted">Patient ID</dt><dd className="tnum font-bold text-ink">{p.mrn}</dd></div><div><dt className="text-ink-muted">Phone</dt><dd className="tnum font-bold text-ink">{p.phone}</dd></div><div><dt className="text-ink-muted">Primary doctor</dt><dd className="font-bold text-ink">{p.primary_doctor?.name ?? "Not assigned"}</dd></div></dl>
          <div className="flex items-center gap-2"><ConsentBadge status={c.status} /><InsuranceBadge state={p.insurance} /></div>
          <div className="ml-auto flex gap-2"><Btn variant="ghost" icon={Pencil} onClick={() => setDialog("edit")}>Edit details</Btn><Btn variant="ghost" icon={CalendarPlus} onClick={() => setDialog("book")}>Book a visit</Btn><Btn icon={LogIn} onClick={() => navigate(`/front-desk/check-in?patient=${p.id}`)}>Check in</Btn></div>
        </div>
      </Card>

      <div className="grid gap-6 xl:grid-cols-[1.45fr_1fr]">
        <div className="space-y-6">
          <Card>
            <CardHead title="Appointments" hint="Registration view: visit notes and recordings are visible to the treating clinician only." />
            {upcoming.length === 0 && earlier.length === 0 && <p className="px-5 pb-6 text-[13.5px] text-ink-muted">No appointments yet. Use “Book a visit” to schedule the first one.</p>}
            {upcoming.length > 0 && <><p className="px-5 pb-1 pt-1 text-[11px] font-bold uppercase tracking-[0.14em] text-ink-faint">Upcoming</p><ul className="divide-y divide-hairline">{upcoming.map((a) => <ApptRow key={a.id} a={a} actions />)}</ul></>}
            {earlier.length > 0 && <><p className="px-5 pb-1 pt-4 text-[11px] font-bold uppercase tracking-[0.14em] text-ink-faint">Earlier</p><ul className="divide-y divide-hairline pb-2">{earlier.map((a) => <ApptRow key={a.id} a={a} actions={false} />)}</ul></>}
          </Card>

          <Card>
            <CardHead title="Recording consent" hint={`Wording version ${c.version ?? "–"} · valid for 12 months`} right={<ConsentBadge status={c.status} />} />
            {c.status === "valid" || c.status === "expired" || c.status === "outdated" ? (
              <div className="grid gap-4 px-5 pb-4 sm:grid-cols-[1fr_220px]">
                <dl className="space-y-2.5 text-[13.5px]">
                  <div className="flex justify-between gap-4"><dt className="text-ink-muted">Signed</dt><dd className="tnum font-semibold text-ink">{c.signed_at ? fmtDateTime(c.signed_at) : "–"}</dd></div>
                  <div className="flex justify-between gap-4"><dt className="text-ink-muted">{c.status === "valid" ? "Valid until" : "Expired on"}</dt><dd className="tnum font-semibold text-ink">{c.valid_until ? fmtShortDate(c.valid_until) : "–"}</dd></div>
                  <div className="flex justify-between gap-4"><dt className="text-ink-muted">Signed by</dt><dd className="font-semibold text-ink">{c.signer_name}{c.signed_by === "representative" ? " (representative)" : ""}</dd></div>
                </dl>
                {c.signature_png && <img src={c.signature_png} alt={`Signature of ${c.signer_name}`} className="h-[88px] w-full rounded-xl border border-hairline bg-white object-contain" />}
              </div>
            ) : <p className="px-5 pb-4 text-[13.5px] leading-relaxed text-ink-muted">{c.status === "withdrawn" ? "The patient withdrew consent. Recording is not allowed until a new consent is signed." : "No consent is on file. It must be signed before this patient can be checked in or recorded."}</p>}
            <div className="flex flex-wrap gap-2 px-5 pb-5">
              <Btn variant={c.status === "valid" ? "ghost" : "primary"} icon={PenLine} onClick={() => setDialog("consent")}>{c.status === "valid" ? "Sign again" : "Collect consent"}</Btn>
              {c.id && c.status !== "withdrawn" && <Btn variant="ghost" icon={Ban} className="text-rose-700" onClick={() => { setReason(""); setDialog("withdraw"); }}>Withdraw consent</Btn>}
            </div>
            {p.consents.length > 1 && (
              <div className="border-t border-hairline px-5 py-4"><p className="mb-2 text-[11px] font-bold uppercase tracking-[0.14em] text-ink-faint">History</p>
                <ul className="space-y-1.5 text-[12.5px] text-ink-soft">{p.consents.map((h) => <li key={h.id} className="flex items-center justify-between gap-3"><span className="tnum">{fmtShortDate(h.signed_at)} · version {h.version} · {h.signer_name}</span><Badge tone={h.status === "withdrawn" ? "bad" : "neutral"}>{h.status === "withdrawn" ? `Withdrawn ${h.withdrawn_at ? fmtShortDate(h.withdrawn_at) : ""}` : "Signed"}</Badge></li>)}</ul></div>
            )}
          </Card>
        </div>

        <div className="space-y-6">
          <Card>
            <CardHead title="Contact" />
            <div className="divide-y divide-hairline px-5 pb-3">
              <Row icon={Phone} label="Mobile phone"><span className="tnum">{p.phone}</span></Row>
              <Row icon={Mail} label="E-mail">{p.email ?? <span className="text-ink-faint">Not provided</span>}</Row>
              <Row icon={MapPin} label="Address">{fullAddress(p) || <span className="text-ink-faint">Not provided</span>}</Row>
              <Row label="Emergency contact">{p.emergency_name ? <>{p.emergency_name}{p.emergency_phone && <span className="tnum text-ink-muted"> · {p.emergency_phone}</span>}</> : <span className="text-ink-faint">Not provided</span>}</Row>
            </div>
          </Card>
          <Card>
            <CardHead title="Insurance" right={<InsuranceBadge state={p.insurance} />} />
            <div className="divide-y divide-hairline px-5 pb-3">
              <Row label="Provider">{p.insurance_provider ?? <span className="text-ink-faint">Not provided</span>}</Row>
              {p.insurance_member_id && <Row label="Member ID"><span className="tnum">{p.insurance_member_id}</span>{p.insurance_group && <span className="text-ink-muted"> · group {p.insurance_group}</span>}</Row>}
              {p.insurance_verified_at && <Row label="Checked by the front desk"><span className="tnum">{fmtDateTime(p.insurance_verified_at)}</span></Row>}
            </div>
            {(p.insurance === "unverified") && <div className="px-5 pb-5"><Btn icon={ShieldCheck} disabled={busy} onClick={() => void mutate(() => api<PatientDetail>(`/api/patients/${p.id}/insurance/verify`, { method: "POST", body: {} }), "Insurance marked as verified")}>Mark as verified</Btn><p className="mt-2 text-[11.5px] leading-snug text-ink-muted">Confirms that the card was checked at the desk. This prototype does not contact the insurer.</p></div>}
            {p.insurance === "none" && <p className="px-5 pb-5 text-[12.5px] text-ink-muted">Add the insurance in “Edit details”, or choose Self-pay.</p>}
          </Card>
        </div>
      </div>

      {dialog === "edit" && <EditPatientModal patient={p} onClose={() => setDialog(null)} onSaved={(d) => { setP(d); setDialog(null); toast("Details saved"); }} />}
      {dialog === "consent" && (
        <Modal wide title="Recording consent" subtitle={p.name} onClose={() => setDialog(null)}>
          <ConsentPanel patient={{ id: p.id, name: p.name }} onCancel={() => setDialog(null)} onSaved={(d) => { setP(d); setDialog(null); toast("Consent saved"); }} />
        </Modal>
      )}
      {dialog === "withdraw" && c.id && (
        <Modal title="Withdraw consent?" subtitle={p.name} onClose={() => setDialog(null)}>
          <p className="text-[13.5px] leading-relaxed text-ink-soft">Recording stops being allowed for this patient straight away. Existing notes are kept. They can sign again later.</p>
          <label className="mt-4 block"><span className="mb-1.5 block text-[12.5px] font-semibold text-ink-soft">Reason (optional)</span><input value={reason} onChange={(e) => setReason(e.target.value)} maxLength={300} className="h-11 w-full rounded-xl bg-white px-3.5 text-[14px] ring-1 ring-inset ring-slate-300 focus:outline-none focus:ring-2 focus:ring-brand-500" /></label>
          <div className="mt-6 flex justify-end gap-2"><button type="button" onClick={() => setDialog(null)} className="h-10 rounded-xl px-4 text-[13.5px] font-semibold text-ink-soft hover:bg-slate-100">Keep consent</button>
            <button type="button" disabled={busy} onClick={() => void mutate(() => api<PatientDetail>(`/api/consents/${c.id}/withdraw`, { body: { reason } }), "Consent withdrawn")} className="inline-flex h-10 items-center gap-2 rounded-xl bg-rose-600 px-5 text-[13.5px] font-semibold text-white hover:bg-rose-500 disabled:opacity-60">{busy && <Loader2 className="h-4 w-4 animate-spin" aria-hidden />}Withdraw consent</button></div>
        </Modal>
      )}
      {dialog === "book" && (
        <Modal wide title="Book a visit" subtitle={p.name} onClose={() => setDialog(null)}>
          <ScheduleForm patient={{ id: p.id, name: p.name }} onCancel={() => setDialog(null)} onSaved={() => { setDialog(null); toast("Appointment booked"); load(); }} />
        </Modal>
      )}
    </FrontDeskLayout>
  );
}
