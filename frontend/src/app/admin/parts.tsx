import { useState } from "react";
import { Loader2, Pencil, Star } from "lucide-react";
import { api, ApiError } from "../api";
import { Modal, SelectField, TextField } from "../components";
import { SEX_LABEL } from "../lib";
import { cn } from "../../mock/ui";
import { Warn } from "./layout";
import type { PatientDetail, PatientRow } from "./types";

const EDITABLE = ["first_name", "last_name", "dob", "sex", "phone", "email", "address_line", "city", "state", "zip_code", "emergency_name", "emergency_phone", "insurance_provider", "insurance_member_id", "insurance_group"] as const;
type Field = (typeof EDITABLE)[number];
const LABELS: Record<Field, string> = { first_name: "First name", last_name: "Last name", dob: "Date of birth", sex: "Sex", phone: "Phone", email: "E-mail", address_line: "Street address", city: "City", state: "State", zip_code: "ZIP code", emergency_name: "Emergency contact", emergency_phone: "Emergency phone", insurance_provider: "Insurance", insurance_member_id: "Member ID", insurance_group: "Group" };

export function DoctorChips({ doctors }: { doctors: PatientRow["doctors"] }) {
  if (!doctors.length) return <span className="text-[12.5px] text-ink-muted">No doctor yet</span>;
  return <div className="flex flex-wrap gap-1.5">{doctors.map((d) => <span key={d.id} className={cn("inline-flex items-center gap-1 rounded-lg px-2 py-1 text-[11.5px] font-semibold ring-1 ring-inset", d.access_type === "primary" ? "bg-brand-50 text-brand-800 ring-brand-200" : "bg-slate-50 text-ink-soft ring-hairline")} title={d.access_type === "primary" ? "Main doctor" : "Read access to signed notes"}>{d.access_type === "primary" && <Star className="h-3 w-3" aria-hidden />}{d.name}<span className="tnum text-[10.5px] opacity-70">{d.staff_code}</span></span>)}</div>;
}

export const FIELD_LABELS = LABELS;

export function ConfirmModal({ title, children, confirm, danger, onClose, onConfirm }: { title: string; children: React.ReactNode; confirm: string; danger?: boolean; onClose: () => void; onConfirm: () => Promise<void> }) {
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  return (
    <Modal title={title} onClose={onClose}>
      <div className="space-y-3 text-[13.5px] leading-relaxed text-ink-soft">{children}</div>
      {error && <div className="mt-3"><Warn>{error}</Warn></div>}
      <div className="mt-6 flex justify-end gap-2">
        <button type="button" onClick={onClose} className="h-10 rounded-xl px-4 text-[13.5px] font-semibold text-ink-soft hover:bg-slate-100">Cancel</button>
        <button type="button" disabled={busy} onClick={() => { setBusy(true); setError(null); void onConfirm().catch((e: unknown) => setError(e instanceof Error ? e.message : "That did not work.")).finally(() => setBusy(false)); }}
          className={cn("inline-flex h-10 items-center gap-2 rounded-xl px-5 text-[13.5px] font-semibold text-white disabled:opacity-60", danger ? "bg-rose-600 hover:bg-rose-500" : "bg-brand-700 hover:bg-brand-600")}>{busy && <Loader2 className="h-4 w-4 animate-spin" aria-hidden />}{confirm}</button>
      </div>
    </Modal>
  );
}

export function EditForm({ p, onCancel, onSaved }: { p: PatientDetail; onCancel: () => void; onSaved: (p: PatientDetail) => void }) {
  const [form, setForm] = useState<Record<Field, string>>(() => Object.fromEntries(EDITABLE.map((k) => [k, String((p as unknown as Record<string, unknown>)[k] ?? "")])) as Record<Field, string>);
  const [errors, setErrors] = useState<Record<string, string>>({});
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const save = async (e: React.FormEvent) => {
    e.preventDefault();
    const changed: Record<string, string> = {};
    for (const k of EDITABLE) if (form[k] !== String((p as unknown as Record<string, unknown>)[k] ?? "")) changed[k] = form[k];
    if (!Object.keys(changed).length) { onCancel(); return; }
    setBusy(true); setError(null); setErrors({});
    try { onSaved(await api<PatientDetail>(`/api/admin/patients/${p.id}`, { method: "PATCH", body: changed })); }
    catch (err) { if (err instanceof ApiError) { setErrors(err.fields); setError(err.message); } else setError("That did not work."); }
    finally { setBusy(false); }
  };
  const f = (k: Field, extra: Record<string, unknown> = {}) => <TextField key={k} label={LABELS[k]} value={form[k]} error={errors[k]} onChange={(e) => setForm({ ...form, [k]: e.target.value })} {...extra} />;
  return (
    <form onSubmit={save} className="space-y-4">
      {error && <Warn>{error}</Warn>}
      <div className="grid gap-4 sm:grid-cols-2">
        {f("first_name")}{f("last_name")}{f("dob", { type: "date" })}
        <SelectField label="Sex" value={form.sex} onChange={(e) => setForm({ ...form, sex: e.target.value })}>{Object.entries(SEX_LABEL).map(([k, v]) => <option key={k} value={k}>{v}</option>)}</SelectField>
        {f("phone")}{f("email", { type: "email" })}
        <div className="sm:col-span-2">{f("address_line")}</div>
        {f("city")}<div className="grid grid-cols-2 gap-4">{f("state", { maxLength: 2 })}{f("zip_code")}</div>
        {f("emergency_name")}{f("emergency_phone")}
        {f("insurance_provider")}{f("insurance_member_id")}{f("insurance_group")}
      </div>
      <p className="text-[12px] text-ink-muted">Changing insurance details means the front desk has to verify the card again. Every change is written to the audit log.</p>
      <div className="flex justify-end gap-2"><button type="button" onClick={onCancel} className="h-10 rounded-xl px-4 text-[13.5px] font-semibold text-ink-soft hover:bg-slate-100">Cancel</button><button type="submit" disabled={busy} className="inline-flex h-10 items-center gap-2 rounded-xl bg-gradient-to-b from-brand-500 to-brand-700 px-5 text-[13.5px] font-semibold text-white shadow-md shadow-brand-600/25 disabled:opacity-60">{busy ? <Loader2 className="h-4 w-4 animate-spin" aria-hidden /> : <Pencil className="h-4 w-4" aria-hidden />}Save corrections</button></div>
    </form>
  );
}
