import { useEffect, useMemo, useRef, useState } from "react";
import { AlertTriangle, CalendarClock, Loader2, X } from "lucide-react";
import { api } from "../api";
import { SelectField, TextField } from "../components";
import { Avatar, Btn, cn } from "../../mock/ui";
import { addDays, dayRange, fmtTime, localDateKey, toUtcIso } from "../lib";
import type { Appt, Doctor, Options, PatientBrief, PatientDetail } from "../types";
import { PatientPicker, useDoctors } from "./shared";

/* ------------------------------------------------------------------ patient fields */
export type PatientForm = {
  first_name: string; last_name: string; dob: string; sex: string; phone: string; email: string; address_line: string; city: string; state: string; zip_code: string;
  emergency_name: string; emergency_phone: string; insurance_provider: string; insurance_member_id: string; insurance_group: string; primary_doctor_id: string;
};
export const EMPTY_FORM: PatientForm = {
  first_name: "", last_name: "", dob: "", sex: "", phone: "", email: "", address_line: "", city: "", state: "", zip_code: "", emergency_name: "", emergency_phone: "",
  insurance_provider: "", insurance_member_id: "", insurance_group: "", primary_doctor_id: "",
};
export const IDENTITY_FIELDS = ["first_name", "last_name", "dob", "sex", "phone", "email", "address_line", "city", "state", "zip_code", "emergency_name", "emergency_phone"] as const;
export const INSURANCE_FIELDS = ["insurance_provider", "insurance_member_id", "insurance_group", "primary_doctor_id"] as const;

export const formFromPatient = (p: PatientDetail): PatientForm => ({
  first_name: p.first_name, last_name: p.last_name, dob: p.dob, sex: p.sex, phone: p.phone, email: p.email ?? "", address_line: p.address_line ?? "", city: p.city ?? "", state: p.state ?? "",
  zip_code: p.zip_code ?? "", emergency_name: p.emergency_name ?? "", emergency_phone: p.emergency_phone ?? "", insurance_provider: p.insurance_provider ?? "",
  insurance_member_id: p.insurance_member_id ?? "", insurance_group: p.insurance_group ?? "", primary_doctor_id: p.primary_doctor?.id ?? "",
});

/** Shows a US phone number as (617) 555-0142 while it is being typed. */
export function formatPhone(value: string): string {
  const d = value.replace(/\D/g, "").replace(/^1(?=\d{10})/, "").slice(0, 10);
  if (d.length <= 3) return d;
  if (d.length <= 6) return `(${d.slice(0, 3)}) ${d.slice(3)}`;
  return `(${d.slice(0, 3)}) ${d.slice(3, 6)}-${d.slice(6)}`;
}

/** Quick checks while typing; the server repeats and enforces all of them. */
export function localProblems(f: PatientForm, part: "identity" | "insurance"): Record<string, string> {
  const e: Record<string, string> = {};
  if (part === "identity") {
    if (!/[A-Za-z]/.test(f.first_name)) e.first_name = "Enter the first name.";
    if (!/[A-Za-z]/.test(f.last_name)) e.last_name = "Enter the last name.";
    if (!f.dob) e.dob = "Enter the date of birth.";
    else if (f.dob > localDateKey(new Date())) e.dob = "The date of birth cannot be in the future.";
    if (!f.sex) e.sex = "Choose one.";
    if (f.phone.replace(/\D/g, "").replace(/^1(?=\d{10})/, "").length !== 10) e.phone = "Enter a 10-digit phone number.";
    if (f.email && !/^\S+@\S+\.\S+$/.test(f.email)) e.email = "Enter a valid e-mail address.";
    if (f.zip_code && !/^\d{5}(-\d{4})?$/.test(f.zip_code)) e.zip_code = "Enter a 5-digit ZIP code.";
    if (f.emergency_phone && f.emergency_phone.replace(/\D/g, "").replace(/^1(?=\d{10})/, "").length !== 10) e.emergency_phone = "Enter a 10-digit phone number.";
  } else if (f.insurance_provider && f.insurance_provider !== "Self-pay" && !f.insurance_member_id.trim()) e.insurance_member_id = "Enter the member ID from the card, or choose Self-pay.";
  return e;
}

export function PatientFields({ part, form, setForm, errors, options, doctors }: {
  part: "identity" | "insurance"; form: PatientForm; setForm: (f: PatientForm) => void; errors: Record<string, string>; options: Options; doctors: Doctor[] | null;
}) {
  const set = (k: keyof PatientForm) => (e: React.ChangeEvent<HTMLInputElement | HTMLSelectElement>) => setForm({ ...form, [k]: e.target.value });
  const phone = (k: "phone" | "emergency_phone") => (e: React.ChangeEvent<HTMLInputElement>) => setForm({ ...form, [k]: formatPhone(e.target.value) });
  if (part === "identity") {
    return (
      <div className="grid gap-4 sm:grid-cols-2">
        <TextField label="First name" required autoComplete="off" value={form.first_name} onChange={set("first_name")} error={errors.first_name} />
        <TextField label="Last name" required autoComplete="off" value={form.last_name} onChange={set("last_name")} error={errors.last_name} />
        <TextField label="Date of birth" required type="date" max={localDateKey(new Date())} value={form.dob} onChange={set("dob")} error={errors.dob} />
        <SelectField label="Sex" required value={form.sex} onChange={set("sex")} error={errors.sex}>
          <option value="">Choose…</option><option value="female">Female</option><option value="male">Male</option><option value="other">Other</option><option value="unknown">Not stated</option>
        </SelectField>
        <TextField label="Mobile phone" required inputMode="tel" placeholder="(617) 555-0142" value={form.phone} onChange={phone("phone")} error={errors.phone} />
        <TextField label="E-mail" type="email" placeholder="Optional" value={form.email} onChange={set("email")} error={errors.email} />
        <div className="sm:col-span-2"><TextField label="Street address" placeholder="Optional" value={form.address_line} onChange={set("address_line")} error={errors.address_line} /></div>
        <TextField label="City" value={form.city} onChange={set("city")} error={errors.city} />
        <div className="grid grid-cols-2 gap-4">
          <SelectField label="State" value={form.state} onChange={set("state")} error={errors.state}><option value="">–</option>{options.states.map((s) => <option key={s}>{s}</option>)}</SelectField>
          <TextField label="ZIP code" inputMode="numeric" maxLength={10} value={form.zip_code} onChange={set("zip_code")} error={errors.zip_code} />
        </div>
        <TextField label="Emergency contact" placeholder="Name" value={form.emergency_name} onChange={set("emergency_name")} error={errors.emergency_name} />
        <TextField label="Emergency contact phone" inputMode="tel" value={form.emergency_phone} onChange={phone("emergency_phone")} error={errors.emergency_phone} />
      </div>
    );
  }
  const selfPay = form.insurance_provider === "Self-pay";
  return (
    <div className="grid gap-4 sm:grid-cols-2">
      <div className="sm:col-span-2">
        <SelectField label="Insurance provider" value={form.insurance_provider} onChange={set("insurance_provider")} error={errors.insurance_provider}>
          <option value="">Not provided yet</option>{options.insurers.map((i) => <option key={i}>{i}</option>)}
        </SelectField>
      </div>
      <TextField label="Member ID" required={!!form.insurance_provider && !selfPay} disabled={selfPay || !form.insurance_provider} value={form.insurance_member_id} onChange={set("insurance_member_id")} error={errors.insurance_member_id} placeholder={selfPay ? "Not needed" : ""} />
      <TextField label="Group number" disabled={selfPay || !form.insurance_provider} value={form.insurance_group} onChange={set("insurance_group")} error={errors.insurance_group} placeholder="Optional" />
      <div className="sm:col-span-2">
        <SelectField label="Primary doctor" value={form.primary_doctor_id} onChange={set("primary_doctor_id")} error={errors.primary_doctor_id}>
          <option value="">No preference yet</option>{(doctors ?? []).map((d) => <option key={d.id} value={d.id}>{d.name}{d.specialty ? ` · ${d.specialty}` : ""}</option>)}
        </SelectField>
      </div>
    </div>
  );
}

/* ------------------------------------------------------------------ appointment form */
const SLOT_START = 8 * 60;   // 08:00
const SLOT_END = 18 * 60;    // last start before 18:00
const hhmm = (m: number) => `${String(Math.floor(m / 60)).padStart(2, "0")}:${String(m % 60).padStart(2, "0")}`;

export function ScheduleForm({ patient: givenPatient, existing, doctorId, date, onSaved, onCancel, submitLabel = "Book appointment" }: {
  patient?: { id: string; name: string }; existing?: Appt; doctorId?: string; date?: string; onSaved: (a: Appt) => void; onCancel?: () => void; submitLabel?: string;
}) {
  const doctors = useDoctors();
  const today = localDateKey(new Date());
  const given = givenPatient ?? (existing ? { id: existing.patient.id, name: existing.patient.name } : undefined);
  const [patient, setPatient] = useState<{ id: string; name: string } | null>(given ?? null);
  const [doctor, setDoctor] = useState(existing?.doctor.id ?? doctorId ?? "");
  const [day, setDay] = useState(existing ? localDateKey(new Date(existing.scheduled_at)) : date && date >= today ? date : today);
  const [minutes, setMinutes] = useState(existing?.duration_min ?? 30);
  const [slot, setSlot] = useState<string | null>(null);
  const [reason, setReason] = useState(existing?.reason ?? "");
  const [booked, setBooked] = useState<Appt[] | null>(null);
  const autoDay = useRef(!existing && !date);            // until the user picks a date, move on to the next day when today is full
  const [skipped, setSkipped] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => { if (!doctor && doctors?.length) setDoctor(doctors[0].id); }, [doctors, doctor]);
  useEffect(() => {
    if (!doctor) return;
    setBooked(null); setSlot(null);
    const { start, end } = dayRange(day);
    let live = true;
    void api<Appt[]>(`/api/appointments?start=${encodeURIComponent(start)}&end=${encodeURIComponent(end)}&doctor_id=${doctor}`).then((r) => live && setBooked(r.filter((a) => a.id !== existing?.id))).catch(() => live && setBooked([]));
    return () => { live = false; };
  }, [doctor, day, existing?.id]);

  const slots = useMemo(() => {
    const out: { time: string; free: boolean }[] = [];
    const now = Date.now();
    for (let m = SLOT_START; m < SLOT_END; m += 15) {
      const start = new Date(toUtcIso(day, hhmm(m))).getTime();
      const end = start + minutes * 60_000;
      const clash = (booked ?? []).some((a) => { const s = new Date(a.scheduled_at).getTime(); return s < end && s + a.duration_min * 60_000 > start; });
      out.push({ time: hhmm(m), free: !clash && start > now - 10 * 60_000 });
    }
    return out;
  }, [booked, day, minutes]);

  useEffect(() => {
    if (!booked || !autoDay.current || slots.some((s) => s.free) || day >= addDays(today, 60)) return;
    setSkipped(true);
    setDay(addDays(day, 1));
  }, [booked, slots, day, today]);

  const submit = async () => {
    if (!patient || !slot) return;
    setBusy(true); setError(null);
    try {
      const when = toUtcIso(day, slot);
      onSaved(existing
        ? await api<Appt>(`/api/appointments/${existing.id}`, { method: "PATCH", body: { scheduled_at: when, doctor_id: doctor, duration_min: minutes, reason } })
        : await api<Appt>("/api/appointments", { body: { patient_id: patient.id, doctor_id: doctor, scheduled_at: when, duration_min: minutes, reason } }));
    } catch (e) { setError(e instanceof Error ? e.message : "Could not book the appointment."); }
    finally { setBusy(false); }
  };

  return (
    <div className="space-y-4">
      {!given && (patient ? (
        <div className="flex items-center gap-3 rounded-2xl bg-slate-50 p-3 ring-1 ring-hairline"><Avatar name={patient.name} size={36} /><p className="flex-1 text-[14px] font-semibold text-ink">{patient.name}</p>
          <button type="button" onClick={() => setPatient(null)} className="rounded-lg p-1.5 text-slate-400 hover:bg-slate-100" aria-label="Choose a different patient"><X className="h-4 w-4" aria-hidden /></button></div>
      ) : <div><span className="mb-1.5 block text-[12.5px] font-semibold text-ink-soft">Patient</span><PatientPicker autoFocus placeholder="Search by name, date of birth or ID" onPick={(p: PatientBrief) => setPatient({ id: p.id, name: p.name })} /></div>)}
      <div className="grid gap-4 sm:grid-cols-3">
        <div className="sm:col-span-2"><SelectField label="Doctor" required value={doctor} onChange={(e) => setDoctor(e.target.value)}>
          {(doctors ?? []).map((d) => <option key={d.id} value={d.id}>{d.name}{d.specialty ? ` · ${d.specialty}` : ""}</option>)}</SelectField></div>
        <SelectField label="Length" value={minutes} onChange={(e) => { setMinutes(Number(e.target.value)); setSlot(null); }}>{[15, 30, 45, 60].map((m) => <option key={m} value={m}>{m} minutes</option>)}</SelectField>
        <TextField label="Date" required type="date" min={today} max={addDays(today, 365)} value={day} onChange={(e) => { autoDay.current = false; setSkipped(false); if (e.target.value) setDay(e.target.value); }} />
        <div className="sm:col-span-2"><TextField label="Reason for the visit" placeholder="Optional, for example “Cough for two weeks”" value={reason} maxLength={200} onChange={(e) => setReason(e.target.value)} /></div>
      </div>
      <div>
        <span className="mb-2 block text-[12.5px] font-semibold text-ink-soft">Available times <span className="font-normal text-ink-muted">· taken times are greyed out</span></span>
        {skipped && day !== today && <p className="mb-2 rounded-lg bg-sky-50 px-3 py-2 text-[12.5px] text-sky-800 ring-1 ring-sky-200">No free times are left today, so the next day with space is shown.</p>}
        {booked && !slots.some((s) => s.free) && <p className="mb-2 rounded-lg bg-amber-50 px-3 py-2 text-[12.5px] text-amber-900 ring-1 ring-amber-200">This day is full or already over. Choose another date or doctor.</p>}
        {!booked ? <p className="flex items-center gap-2 py-6 text-[13px] text-ink-muted" role="status"><Loader2 className="h-4 w-4 animate-spin" aria-hidden />Checking the schedule…</p> : (
          <div className="grid grid-cols-3 gap-1.5 sm:grid-cols-5" role="listbox" aria-label="Appointment times">
            {slots.map((s) => (
              <button key={s.time} type="button" disabled={!s.free} role="option" aria-selected={slot === s.time} onClick={() => setSlot(s.time)}
                className={cn("tnum h-9 rounded-lg text-[12.5px] font-semibold transition", slot === s.time ? "bg-navy-900 text-white shadow-md" : s.free ? "bg-white text-ink-soft ring-1 ring-inset ring-hairline hover:bg-brand-50 hover:text-brand-800 hover:ring-brand-300" : "cursor-not-allowed bg-slate-100 text-slate-300 line-through")}>
                {fmtTime(toUtcIso(day, s.time))}
              </button>
            ))}
          </div>
        )}
      </div>
      {error && <div role="alert" className="flex items-start gap-2 rounded-xl bg-rose-50 px-3.5 py-2.5 text-[13px] text-rose-800 ring-1 ring-rose-200"><AlertTriangle className="mt-0.5 h-4 w-4 shrink-0" aria-hidden />{error}</div>}
      <div className="flex justify-end gap-2 pt-1">
        {onCancel && <button type="button" onClick={onCancel} className="h-10 rounded-xl px-4 text-[13.5px] font-semibold text-ink-soft hover:bg-slate-100">Cancel</button>}
        <Btn onClick={() => void submit()} disabled={!patient || !slot || busy} icon={busy ? Loader2 : CalendarClock}>{busy ? "Booking…" : submitLabel}</Btn>
      </div>
    </div>
  );
}
