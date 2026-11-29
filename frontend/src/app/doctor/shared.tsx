import { useEffect, useState } from "react";
import { useNavigate } from "react-router-dom";
import { api } from "../api";
import { useToast } from "../components";
import { X } from "lucide-react";
import { Avatar, Badge, type Tone } from "../../mock/ui";
import type { EncStatus } from "./types";

export const ENC: Record<EncStatus, [string, Tone]> = {
  in_progress: ["Visit open", "brand"], processing: ["Preparing the note", "ai"], review: ["Ready to sign", "ai"], signed: ["Signed", "ok"], cancelled: ["Discarded", "neutral"],
};
export const EncBadge = ({ status }: { status: EncStatus }) => <Badge tone={ENC[status][1]} dot>{ENC[status][0]}</Badge>;

/** Opens (or continues) the visit for an appointment or a patient and goes to it. The server refuses while consent is missing or the patient is not checked in. */
export function useStartVisit() {
  const navigate = useNavigate();
  const [toast, toastNode] = useToast();
  const [busy, setBusy] = useState<string | null>(null);
  const start = async (target: { appointment_id?: string; patient_id?: string }, key: string) => {
    setBusy(key);
    try {
      const enc = await api<{ id: string }>("/api/doctor/encounters", { body: target });
      navigate(`/doctor/visit/${enc.id}`);
    } catch (e) {
      toast(e instanceof Error ? e.message : "The visit could not be opened.");
    } finally { setBusy(null); }
  };
  return { start, busy, toastNode };
}

export const SEX = (s: string) => ({ female: "F", male: "M", other: "Other", unknown: "" }[s] ?? "");

/** Pick one of the doctor's own patients by name or patient ID. */
export function PatientSelect({ value, onChange, optional = false }: { value: { id: string; name: string } | null; onChange: (p: { id: string; name: string } | null) => void; optional?: boolean }) {
  const [q, setQ] = useState("");
  const [rows, setRows] = useState<{ id: string; name: string; mrn: string; age: number }[]>([]);
  useEffect(() => {
    if (!q.trim()) { setRows([]); return; }
    const t = window.setTimeout(() => api<typeof rows>(`/api/doctor/patients?q=${encodeURIComponent(q)}&limit=6`).then(setRows).catch(() => setRows([])), 200);
    return () => window.clearTimeout(t);
  }, [q]);
  if (value) {
    return (
      <div className="flex items-center gap-3 rounded-xl bg-brand-50/70 px-3 py-2 ring-1 ring-brand-200">
        <Avatar name={value.name} size={30} /><span className="flex-1 text-[14px] font-semibold text-ink">{value.name}</span>
        <button type="button" onClick={() => onChange(null)} aria-label="Choose another patient" className="grid h-7 w-7 place-items-center rounded-lg text-ink-muted hover:bg-white"><X className="h-4 w-4" aria-hidden /></button>
      </div>
    );
  }
  return (
    <div className="relative">
      <input value={q} onChange={(e) => setQ(e.target.value)} placeholder={optional ? "Search by name or patient ID (optional)" : "Search by name or patient ID"} aria-label="Search your patients"
        className="h-11 w-full rounded-xl bg-white px-3.5 text-[14px] ring-1 ring-inset ring-slate-300 focus:outline-none focus:ring-2 focus:ring-brand-500" />
      {q.trim() && (
        <ul role="listbox" className="absolute z-20 mt-1.5 w-full overflow-hidden rounded-xl bg-white p-1 shadow-lift ring-1 ring-hairline">
          {rows.length === 0 ? <li className="px-3 py-2.5 text-[13px] text-ink-muted">No patient on your list matches.</li> : rows.map((r) => (
            <li key={r.id}><button type="button" role="option" aria-selected={false} onClick={() => { onChange({ id: r.id, name: r.name }); setQ(""); }} className="flex w-full items-center gap-3 rounded-lg px-2.5 py-2 text-left hover:bg-slate-50">
              <Avatar name={r.name} size={30} /><span><span className="block text-[13.5px] font-semibold text-ink">{r.name}</span><span className="tnum block text-[11.5px] text-ink-muted">{r.mrn} · {r.age} y</span></span></button></li>
          ))}
        </ul>
      )}
    </div>
  );
}
