import { useEffect, useRef, useState } from "react";
import { AlertTriangle, Eraser, Loader2, PenLine, Search, ShieldCheck } from "lucide-react";
import { api } from "../api";
import { Avatar, Badge, Btn, cn, type Tone } from "../../mock/ui";
import type { ApptStatus, ConsentStatus, Doctor, InsuranceState, Options, PatientBrief, PatientDetail } from "../types";
import { fmtDob } from "../lib";

/* ---------- badges ---------- */
const CONSENT: Record<ConsentStatus, [string, Tone]> = {
  valid: ["Consent valid", "ok"], missing: ["Consent needed", "warn"], expired: ["Consent expired", "warn"], outdated: ["Re-sign needed", "warn"], withdrawn: ["Consent withdrawn", "bad"],
};
export const ConsentBadge = ({ status }: { status: ConsentStatus }) => <Badge tone={CONSENT[status][1]} dot>{CONSENT[status][0]}</Badge>;

const INSURANCE: Record<InsuranceState, [string, Tone]> = {
  verified: ["Insurance verified", "ok"], unverified: ["Insurance to verify", "warn"], self_pay: ["Self-pay", "neutral"], none: ["No insurance", "warn"],
};
export const InsuranceBadge = ({ state }: { state: InsuranceState }) => <Badge tone={INSURANCE[state][1]} dot>{INSURANCE[state][0]}</Badge>;

export const APPT: Record<ApptStatus, [string, Tone]> = {
  scheduled: ["Scheduled", "neutral"], checked_in: ["Checked in", "info"], in_room: ["With doctor", "brand"], completed: ["Completed", "ok"], cancelled: ["Cancelled", "bad"], no_show: ["No-show", "bad"],
};
export const ApptBadge = ({ status }: { status: ApptStatus }) => <Badge tone={APPT[status][1]} dot>{APPT[status][0]}</Badge>;

/* ---------- reference data, loaded once ---------- */
let optionsPromise: Promise<Options> | null = null;
export function useOptions(): Options | null {
  const [value, setValue] = useState<Options | null>(null);
  useEffect(() => { optionsPromise ??= api<Options>("/api/frontdesk/options"); void optionsPromise.then(setValue).catch(() => { optionsPromise = null; }); }, []);
  return value;
}
export function useDoctors(): Doctor[] | null {
  const [value, setValue] = useState<Doctor[] | null>(null);
  useEffect(() => { void api<Doctor[]>("/api/doctors").then(setValue).catch(() => setValue([])); }, []);
  return value;
}

/* ---------- signature pad (mouse, touch or pen) ---------- */
export function SignaturePad({ onChange, disabled = false }: { onChange: (png: string | null) => void; disabled?: boolean }) {
  const ref = useRef<HTMLCanvasElement>(null);
  const drawing = useRef(false);
  const last = useRef<{ x: number; y: number } | null>(null);
  const [empty, setEmpty] = useState(true);

  const paintBackground = () => {
    const c = ref.current!;
    const ctx = c.getContext("2d")!;
    ctx.setTransform(1, 0, 0, 1, 0, 0);
    ctx.fillStyle = "#fff";
    ctx.fillRect(0, 0, c.width, c.height);
    const ratio = c.width / c.getBoundingClientRect().width;
    ctx.scale(ratio, ratio);
    ctx.lineWidth = 2.4; ctx.lineCap = "round"; ctx.lineJoin = "round"; ctx.strokeStyle = "#0b1b2b";
  };
  useEffect(() => {
    const c = ref.current!;
    const ratio = window.devicePixelRatio || 1;
    const rect = c.getBoundingClientRect();
    c.width = Math.round(rect.width * ratio); c.height = Math.round(rect.height * ratio);
    paintBackground();
  }, []);

  const point = (e: React.PointerEvent<HTMLCanvasElement>) => { const r = ref.current!.getBoundingClientRect(); return { x: e.clientX - r.left, y: e.clientY - r.top }; };
  const start = (e: React.PointerEvent<HTMLCanvasElement>) => {
    if (disabled) return;
    ref.current!.setPointerCapture(e.pointerId);
    drawing.current = true; last.current = point(e);
    const ctx = ref.current!.getContext("2d")!;
    ctx.beginPath(); ctx.arc(last.current.x, last.current.y, 0.6, 0, 6.3); ctx.stroke();
  };
  const move = (e: React.PointerEvent<HTMLCanvasElement>) => {
    if (!drawing.current || !last.current) return;
    const p = point(e); const ctx = ref.current!.getContext("2d")!;
    ctx.beginPath(); ctx.moveTo(last.current.x, last.current.y); ctx.lineTo(p.x, p.y); ctx.stroke();
    last.current = p;
    if (empty) setEmpty(false);
  };
  const end = () => {
    if (!drawing.current) return;
    drawing.current = false; last.current = null;
    onChange(ref.current!.toDataURL("image/png"));
  };
  const clear = () => { paintBackground(); setEmpty(true); onChange(null); };

  return (
    <div>
      <div className="relative overflow-hidden rounded-2xl border-2 border-dashed border-slate-300 bg-white">
        <canvas ref={ref} onPointerDown={start} onPointerMove={move} onPointerUp={end} onPointerCancel={end} aria-label="Signature area. Sign with a mouse, finger or pen."
          className="block h-[150px] w-full cursor-crosshair" style={{ touchAction: "none" }} />
        {empty && <span className="pointer-events-none absolute inset-0 grid place-items-center text-[13.5px] text-slate-400"><span className="flex items-center gap-2"><PenLine className="h-4 w-4" aria-hidden />Sign here</span></span>}
        <span className="pointer-events-none absolute inset-x-6 bottom-9 border-b border-slate-200" />
      </div>
      <button type="button" onClick={clear} className="mt-2 inline-flex items-center gap-1.5 rounded-lg px-2.5 py-1.5 text-[12.5px] font-semibold text-ink-muted hover:bg-slate-100 hover:text-ink"><Eraser className="h-3.5 w-3.5" aria-hidden />Clear signature</button>
    </div>
  );
}

/* ---------- consent form ---------- */
export function ConsentPanel({ patient, submitLabel = "Save consent", onSaved, onCancel }: { patient: { id: string; name: string }; submitLabel?: string; onSaved: (p: PatientDetail) => void; onCancel?: () => void }) {
  const options = useOptions();
  const [signedBy, setSignedBy] = useState<"patient" | "representative">("patient");
  const [name, setName] = useState(patient.name);
  const [relationship, setRelationship] = useState("");
  const [png, setPng] = useState<string | null>(null);
  const [agree, setAgree] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  if (!options) return <div className="flex items-center gap-2 py-8 text-[13.5px] text-ink-muted" role="status"><Loader2 className="h-4 w-4 animate-spin" aria-hidden />Loading the consent form…</div>;
  const c = options.consent;
  const ready = agree && !!png && name.trim().length >= 2 && (signedBy === "patient" || relationship.trim().length > 0);

  const submit = async () => {
    setBusy(true); setError(null);
    try {
      onSaved(await api<PatientDetail>(`/api/patients/${patient.id}/consents`, { body: { signed_by: signedBy, signer_name: name.trim(), relationship: signedBy === "representative" ? relationship.trim() : null, signature_png: png, agree } }));
    } catch (e) { setError(e instanceof Error ? e.message : "Could not save the consent."); }
    finally { setBusy(false); }
  };
  const input = "h-11 w-full rounded-xl bg-white px-3.5 text-[14px] text-ink ring-1 ring-inset ring-slate-300 focus:outline-none focus:ring-2 focus:ring-brand-500";

  return (
    <div>
      <div className="rounded-2xl bg-slate-50 p-5 text-[13.5px] leading-relaxed text-ink-soft ring-1 ring-hairline">
        <div className="flex items-start justify-between gap-3"><p className="font-bold text-ink">{c.title}</p><span className="shrink-0 rounded-full bg-brand-50 px-2.5 py-1 text-[11px] font-bold text-brand-800 ring-1 ring-inset ring-brand-200">Version {c.version}</span></div>
        <p className="mt-2">{c.intro}</p>
        <ul className="mt-2 list-disc space-y-1 pl-5">{c.points.map((t) => <li key={t}>{t}</li>)}</ul>
      </div>

      <fieldset className="mt-5"><legend className="mb-2 text-[12.5px] font-semibold text-ink-soft">Who is signing?</legend>
        <div className="flex flex-wrap gap-2">
          {([["patient", "The patient"], ["representative", "A legal representative"]] as const).map(([v, l]) => (
            <label key={v} className={cn("flex cursor-pointer items-center gap-2 rounded-xl px-3.5 py-2.5 text-[13.5px] font-semibold ring-1 ring-inset transition", signedBy === v ? "bg-brand-50 text-brand-800 ring-brand-300" : "bg-white text-ink-soft ring-hairline hover:bg-slate-50")}>
              <input type="radio" name="signer" checked={signedBy === v} onChange={() => { setSignedBy(v); setName(v === "patient" ? patient.name : ""); }} className="accent-brand-600" />{l}
            </label>
          ))}
        </div>
      </fieldset>

      <div className="mt-4 grid gap-4 sm:grid-cols-2">
        <label className="block"><span className="mb-1.5 block text-[12.5px] font-semibold text-ink-soft">Printed name<span className="ml-0.5 text-rose-500" aria-hidden>*</span></span><input className={input} value={name} onChange={(e) => setName(e.target.value)} /></label>
        {signedBy === "representative" && <label className="block"><span className="mb-1.5 block text-[12.5px] font-semibold text-ink-soft">Relationship to the patient<span className="ml-0.5 text-rose-500" aria-hidden>*</span></span><input className={input} value={relationship} onChange={(e) => setRelationship(e.target.value)} placeholder="Parent, guardian, power of attorney…" /></label>}
      </div>

      <div className="mt-5"><span className="mb-1.5 block text-[12.5px] font-semibold text-ink-soft">Signature<span className="ml-0.5 text-rose-500" aria-hidden>*</span></span><SignaturePad onChange={setPng} /></div>

      <label className="mt-5 flex cursor-pointer items-start gap-3 rounded-xl bg-white p-3.5 text-[13.5px] text-ink-soft ring-1 ring-hairline">
        <input type="checkbox" checked={agree} onChange={(e) => setAgree(e.target.checked)} className="mt-0.5 h-4 w-4 accent-brand-600" />
        <span>{signedBy === "patient" ? "I have read this consent and I agree." : `I am the patient's ${relationship.trim() || "legal representative"}, I have read this consent and I agree on the patient's behalf.`}</span>
      </label>

      {error && <div role="alert" className="mt-4 flex items-start gap-2 rounded-xl bg-rose-50 px-3.5 py-2.5 text-[13px] text-rose-800 ring-1 ring-rose-200"><AlertTriangle className="mt-0.5 h-4 w-4 shrink-0" aria-hidden />{error}</div>}
      <div className="mt-5 flex items-center justify-between gap-3">
        <p className="flex items-center gap-1.5 text-[12px] text-ink-muted"><ShieldCheck className="h-4 w-4 text-brand-700" aria-hidden />Valid for {c.valid_days} days. The patient can withdraw it at any time.</p>
        <div className="flex gap-2">
          {onCancel && <button type="button" onClick={onCancel} className="h-10 rounded-xl px-4 text-[13.5px] font-semibold text-ink-soft hover:bg-slate-100">Cancel</button>}
          <Btn onClick={() => void submit()} disabled={!ready || busy} icon={busy ? Loader2 : ShieldCheck}>{busy ? "Saving…" : submitLabel}</Btn>
        </div>
      </div>
    </div>
  );
}

/* ---------- patient search box ---------- */
export function PatientPicker({ onPick, placeholder = "Find a patient by name, date of birth, ID or phone", autoFocus = false, footer }: { onPick: (p: PatientBrief) => void; placeholder?: string; autoFocus?: boolean; footer?: React.ReactNode }) {
  const [q, setQ] = useState("");
  const [rows, setRows] = useState<PatientBrief[] | null>(null);
  const [open, setOpen] = useState(false);
  const [cursor, setCursor] = useState(0);
  const box = useRef<HTMLDivElement>(null);

  useEffect(() => {
    if (!q.trim()) { setRows(null); return; }
    const t = window.setTimeout(() => { api<PatientBrief[]>(`/api/patients?q=${encodeURIComponent(q)}&limit=8`).then((r) => { setRows(r); setCursor(0); }).catch(() => setRows([])); }, 180);
    return () => window.clearTimeout(t);
  }, [q]);
  useEffect(() => {
    const away = (e: MouseEvent) => { if (box.current && !box.current.contains(e.target as Node)) setOpen(false); };
    document.addEventListener("mousedown", away);
    return () => document.removeEventListener("mousedown", away);
  }, []);

  const pick = (p: PatientBrief) => { setOpen(false); setQ(""); setRows(null); onPick(p); };
  const onKey = (e: React.KeyboardEvent) => {
    if (!rows?.length) return;
    if (e.key === "ArrowDown") { e.preventDefault(); setCursor((c) => Math.min(c + 1, rows.length - 1)); }
    if (e.key === "ArrowUp") { e.preventDefault(); setCursor((c) => Math.max(c - 1, 0)); }
    if (e.key === "Enter") { e.preventDefault(); pick(rows[cursor]); }
    if (e.key === "Escape") setOpen(false);
  };

  return (
    <div ref={box} className="relative">
      <label className="flex h-12 items-center gap-3 rounded-2xl bg-white px-4 text-[14px] shadow-soft ring-1 ring-hairline focus-within:ring-2 focus-within:ring-brand-500">
        <Search className="h-[18px] w-[18px] text-ink-muted" aria-hidden />
        <input value={q} autoFocus={autoFocus} onChange={(e) => { setQ(e.target.value); setOpen(true); }} onFocus={() => setOpen(true)} onKeyDown={onKey} placeholder={placeholder} aria-label="Find a patient"
          className="h-full flex-1 bg-transparent text-ink outline-none placeholder:text-ink-muted" role="combobox" aria-expanded={open && rows !== null} aria-controls="patient-results" />
      </label>
      {open && rows !== null && (
        <div id="patient-results" role="listbox" className="absolute left-0 right-0 top-[54px] z-30 overflow-hidden rounded-2xl bg-white shadow-lift ring-1 ring-hairline">
          {rows.length === 0 ? <p className="px-4 py-5 text-center text-[13.5px] text-ink-muted">No patient found for “{q}”.</p> : rows.map((p, i) => (
            <button key={p.id} type="button" role="option" aria-selected={i === cursor} onMouseEnter={() => setCursor(i)} onClick={() => pick(p)}
              className={cn("flex w-full items-center gap-3 px-4 py-3 text-left transition", i === cursor ? "bg-brand-50/70" : "hover:bg-slate-50")}>
              <Avatar name={p.name} size={36} />
              <span className="min-w-0 flex-1"><span className="block truncate text-[14px] font-semibold text-ink">{p.name} <span className="font-normal text-ink-muted">· {p.age} y</span></span>
                <span className="tnum block truncate text-[12px] text-ink-muted">DOB {fmtDob(p.dob)} · {p.mrn} · {p.phone}</span></span>
              <ConsentBadge status={p.consent.status} />
            </button>
          ))}
          {footer && <div className="border-t border-hairline bg-slate-50 px-4 py-2.5">{footer}</div>}
        </div>
      )}
    </div>
  );
}
