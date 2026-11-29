import { useEffect, useState } from "react";
import { useSearchParams } from "react-router-dom";
import { Ban, CheckCircle2, Mic, MicOff, Plus, Search, Pencil } from "lucide-react";
import { api, ApiError } from "../api";
import { ErrorBox, Modal, SelectField, Spinner, TextField, useToast } from "../components";
import { fmtShortDate } from "../lib";
import { Badge, Btn, Card, CardHead, cn } from "../../mock/ui";
import { localDateKey, addDays } from "../lib";
import { AdminLayout, CONSENT_LABEL, ConsentBadge, FIELD, Pager, THEAD, Th, useLoad, Warn } from "./layout";
import type { ConsentHistory, ConsentStatus, ConsentView, PatientDetail } from "./types";

const PAGE = 50;
type Row = { patient: { id: string; mrn: string; name: string; dob: string }; consent: ConsentView };
type Data = { total: number; counts: Record<string, number>; items: Row[] };
type Versions = { current: string; versions: { version: string; title: string }[] };
const ORDER: ConsentStatus[] = ["missing", "expired", "outdated", "withdrawn", "expiring", "valid"];

function daysText(c: ConsentView) {
  if (c.days_left === null) return "";
  return c.days_left < 0 ? `${-c.days_left} day${c.days_left === -1 ? "" : "s"} ago` : c.days_left === 0 ? "today" : `in ${c.days_left} day${c.days_left === 1 ? "" : "s"}`;
}

function Entry({ patientId, versions, initial, consentId, onSaved, onCancel }: { patientId: string; versions: Versions; initial?: ConsentHistory; consentId?: string; onSaved: (p: PatientDetail) => void; onCancel: () => void }) {
  const today = localDateKey(new Date());
  const [f, setF] = useState({
    version: initial?.version ?? versions.current, signed_on: initial ? initial.signed_at.slice(0, 10) : today, expires_on: initial ? initial.expires_at.slice(0, 10) : addDays(today, 365),
    signed_by: initial?.signed_by ?? "patient", signer_name: initial?.signer_name ?? "", relationship: initial?.relationship ?? "", note: initial?.note ?? "",
  });
  const [err, setErr] = useState<string | null>(null);
  const [fields, setFields] = useState<Record<string, string>>({});
  const [busy, setBusy] = useState(false);
  const save = async (e: React.FormEvent) => {
    e.preventDefault(); setBusy(true); setErr(null); setFields({});
    try {
      const body = consentId ? { version: f.version, signed_on: f.signed_on, expires_on: f.expires_on, note: f.note } : { ...f, relationship: f.signed_by === "representative" ? f.relationship : null };
      onSaved(await api<PatientDetail>(consentId ? `/api/admin/consents/${consentId}` : `/api/admin/patients/${patientId}/consents`, { method: consentId ? "PATCH" : "POST", body }));
    } catch (e2) { if (e2 instanceof ApiError) { setErr(e2.message); setFields(e2.fields); } else setErr("That did not work."); setBusy(false); }
  };
  const set = (k: keyof typeof f) => (e: React.ChangeEvent<HTMLInputElement | HTMLSelectElement>) => setF({ ...f, [k]: e.target.value });
  return (
    <form onSubmit={save} className="space-y-4 rounded-2xl bg-slate-50 p-4 ring-1 ring-inset ring-hairline">
      {err && <Warn>{err}</Warn>}
      <div className="grid gap-4 sm:grid-cols-3">
        <SelectField label="Consent version" value={f.version} onChange={set("version")}>{versions.versions.map((v) => <option key={v.version} value={v.version}>v{v.version}{v.version === versions.current ? " (current)" : ""}</option>)}</SelectField>
        <TextField label="Signed on" type="date" required max={today} value={f.signed_on} onChange={set("signed_on")} error={fields.signed_on} />
        <TextField label="Expires on" type="date" required value={f.expires_on} onChange={set("expires_on")} error={fields.expires_on} hint="Usually 12 months" />
      </div>
      {!consentId && (
        <div className="grid gap-4 sm:grid-cols-3">
          <SelectField label="Signed by" value={f.signed_by} onChange={set("signed_by")}><option value="patient">The patient</option><option value="representative">A representative</option></SelectField>
          <TextField label="Signer's full name" required minLength={2} value={f.signer_name} onChange={set("signer_name")} error={fields.signer_name} />
          {f.signed_by === "representative" && <TextField label="Relationship" required value={f.relationship} onChange={set("relationship")} placeholder="Parent, guardian…" />}
        </div>
      )}
      <TextField label="Note (optional)" value={f.note} maxLength={300} onChange={set("note")} placeholder="For example: signed on the paper form at the front desk" />
      <div className="flex justify-end gap-2"><button type="button" onClick={onCancel} className="h-10 rounded-xl px-4 text-[13.5px] font-semibold text-ink-soft hover:bg-slate-100">Cancel</button>
        <button type="submit" disabled={busy} className="h-10 rounded-xl bg-gradient-to-b from-brand-500 to-brand-700 px-5 text-[13.5px] font-semibold text-white shadow-md shadow-brand-600/25 disabled:opacity-60">{consentId ? "Save changes" : "Store consent"}</button></div>
    </form>
  );
}

function ConsentModal({ patientId, onClose, onChanged }: { patientId: string; onClose: () => void; onChanged: () => void }) {
  const { data: p, error, setData } = useLoad<PatientDetail>(`/api/admin/patients/${patientId}`);
  const versions = useLoad<Versions>("/api/admin/consents/versions");
  const [mode, setMode] = useState<"new" | { edit: ConsentHistory } | null>(null);
  const [withdraw, setWithdraw] = useState<ConsentHistory | null>(null);
  const [reason, setReason] = useState("");
  const [toast, toastNode] = useToast();
  const saved = (d: PatientDetail, msg: string) => { setData(d); setMode(null); setWithdraw(null); onChanged(); toast(msg); };
  const c = p?.consent;
  return (
    <Modal xl title={p ? `Consent · ${p.name}` : "Consent"} subtitle={p ? `${p.mrn}` : undefined} onClose={onClose}>
      {toastNode}
      {error ? <ErrorBox message={error} /> : !p || !c || !versions.data ? <Spinner /> : (
        <div className="space-y-4">
          <div className={cn("flex flex-wrap items-center gap-4 rounded-2xl p-4 ring-1 ring-inset", c.recording_enabled ? "bg-emerald-50 ring-emerald-200" : "bg-rose-50 ring-rose-200")}>
            <span className={cn("grid h-11 w-11 place-items-center rounded-xl", c.recording_enabled ? "bg-emerald-100 text-emerald-700" : "bg-rose-100 text-rose-700")}>{c.recording_enabled ? <Mic className="h-5 w-5" aria-hidden /> : <MicOff className="h-5 w-5" aria-hidden />}</span>
            <div className="flex-1"><p className="text-[14.5px] font-bold text-ink">{c.recording_enabled ? "Recording is allowed" : "Recording is switched off"}</p>
              <p className="text-[13px] text-ink-soft">{c.status === "missing" ? "This patient has not signed a consent. Doctors cannot start a recording." : c.recording_enabled ? `Valid until ${fmtShortDate(c.valid_until!)} (${daysText(c)}).` : `Consent is ${CONSENT_LABEL[c.status][0].toLowerCase()}. Doctors cannot start a recording until a valid one is stored.`}</p></div>
            <ConsentBadge status={c.status} />
          </div>

          {mode === "new" ? <Entry patientId={p.id} versions={versions.data} onCancel={() => setMode(null)} onSaved={(d) => saved(d, "Consent stored")} /> : (
            <div className="flex justify-end"><Btn icon={Plus} onClick={() => setMode("new")}>Store a consent</Btn></div>
          )}

          <section className="rounded-2xl bg-white ring-1 ring-inset ring-hairline">
            <h3 className="px-5 pt-4 text-[13px] font-bold uppercase tracking-[0.1em] text-ink-muted">History</h3>
            <ul className="divide-y divide-hairline px-5 pb-2">
              {p.consents.map((h) => (
                <li key={h.id} className="py-3">
                  <div className="flex flex-wrap items-center gap-2 text-[13.5px]">
                    <span className="font-semibold text-ink">Version {h.version}</span>
                    {h.status === "withdrawn" ? <Badge tone="bad" dot>Withdrawn</Badge> : new Date(h.expires_at) < new Date() ? <Badge tone="bad" dot>Expired</Badge> : <Badge tone="ok" dot>Active</Badge>}
                    <Badge tone="neutral">{h.source === "admin_entry" ? "Stored by an administrator" : "Signed at the front desk"}</Badge>
                    <span className="ml-auto flex gap-1">
                      {h.status !== "withdrawn" && <button type="button" onClick={() => setMode({ edit: h })} className="inline-flex items-center gap-1 rounded-lg px-2.5 py-1.5 text-[12.5px] font-semibold text-brand-700 hover:bg-brand-50"><Pencil className="h-3.5 w-3.5" aria-hidden />Correct dates</button>}
                      {h.status !== "withdrawn" && <button type="button" onClick={() => setWithdraw(h)} className="inline-flex items-center gap-1 rounded-lg px-2.5 py-1.5 text-[12.5px] font-semibold text-rose-700 hover:bg-rose-50"><Ban className="h-3.5 w-3.5" aria-hidden />Withdraw</button>}
                    </span>
                  </div>
                  <p className="mt-1 text-[12.5px] text-ink-muted">Signed {fmtShortDate(h.signed_at)} by {h.signer_name}{h.relationship ? ` (${h.relationship})` : ""} · expires {fmtShortDate(h.expires_at)}{h.note ? ` · ${h.note}` : ""}{h.withdrawn_at ? ` · withdrawn ${fmtShortDate(h.withdrawn_at)}${h.withdrawn_reason ? `: ${h.withdrawn_reason}` : ""}` : ""}</p>
                  {typeof mode === "object" && mode && mode.edit.id === h.id && <div className="mt-3"><Entry patientId={p.id} consentId={h.id} initial={h} versions={versions.data!} onCancel={() => setMode(null)} onSaved={(d) => saved(d, "Consent updated")} /></div>}
                </li>
              ))}
              {p.consents.length === 0 && <li className="py-6 text-center text-[13px] text-ink-muted">No consent has been stored for this patient.</li>}
            </ul>
          </section>
        </div>
      )}
      {withdraw && p && (
        <Modal title="Withdraw this consent?" onClose={() => setWithdraw(null)}>
          <p className="text-[13.5px] leading-relaxed text-ink-soft">Recording is switched off for <strong>{p.name}</strong> straight away, until a new consent is stored.</p>
          <input value={reason} onChange={(e) => setReason(e.target.value)} placeholder="Reason (optional)" aria-label="Reason" className={cn(FIELD, "mt-3 w-full")} />
          <div className="mt-5 flex justify-end gap-2"><button type="button" onClick={() => setWithdraw(null)} className="h-10 rounded-xl px-4 text-[13.5px] font-semibold text-ink-soft hover:bg-slate-100">Cancel</button>
            <button type="button" onClick={() => void api<PatientDetail>(`/api/admin/consents/${withdraw.id}/withdraw`, { body: { reason } }).then((d) => { setReason(""); saved(d, "Consent withdrawn"); }).catch((e: Error) => toast(e.message))} className="h-10 rounded-xl bg-rose-600 px-5 text-[13.5px] font-semibold text-white hover:bg-rose-500">Withdraw consent</button></div>
        </Modal>
      )}
    </Modal>
  );
}

export function ConsentsPage() {
  const [params] = useSearchParams();
  const [q, setQ] = useState(params.get("q") ?? "");
  const [term, setTerm] = useState(q);
  const [status, setStatus] = useState("");
  const [offset, setOffset] = useState(0);
  const [open, setOpen] = useState<string | null>(null);
  useEffect(() => { const t = window.setTimeout(() => { setTerm(q); setOffset(0); }, 250); return () => window.clearTimeout(t); }, [q]);
  const { data, error, reload } = useLoad<Data>(`/api/admin/consents?q=${encodeURIComponent(term)}&status=${status}&limit=${PAGE}&offset=${offset}`);
  return (
    <AdminLayout title="Consent management" crumbs={["Consent management"]}>
      <div className="mb-5 grid gap-3 sm:grid-cols-3 xl:grid-cols-6">
        {ORDER.slice().reverse().map((s) => (
          <button key={s} type="button" onClick={() => { setStatus(status === s ? "" : s); setOffset(0); }} aria-pressed={status === s}
            className={cn("rounded-2xl bg-white p-4 text-left shadow-soft ring-1 ring-inset transition hover:-translate-y-0.5", status === s ? "ring-2 ring-brand-500" : "ring-hairline")}>
            <p className="tnum text-[26px] font-extrabold leading-none text-ink">{data ? data.counts[s] ?? 0 : "–"}</p><p className="mt-1.5 text-[12.5px] font-semibold text-ink-soft">{CONSENT_LABEL[s][0]}</p>
          </button>
        ))}
      </div>
      <Card>
        <CardHead title="Recording consent" hint="No valid consent means recording is switched off for that patient: the doctor sees why and cannot start. Trouble is listed first." />
        <div className="border-t border-hairline px-5 py-3">
          <label className="relative block max-w-md"><Search className="pointer-events-none absolute left-3 top-3 h-4 w-4 text-ink-muted" aria-hidden /><input value={q} onChange={(e) => setQ(e.target.value)} placeholder="Search by patient name or ID" aria-label="Search consents" className={cn(FIELD, "w-full pl-9")} /></label>
        </div>
        {error ? <div className="p-5"><ErrorBox message={error} onRetry={reload} /></div> : !data ? <Spinner /> : (
          <>
            <div className="overflow-x-auto">
              <table className="w-full min-w-[860px] text-left text-[13.5px]">
                <thead><tr className={THEAD}><Th>Patient</Th><Th>Consent</Th><Th>Version</Th><Th>Signed</Th><Th>Expires</Th><Th>Recording</Th><Th><span className="sr-only">Open</span></Th></tr></thead>
                <tbody className="divide-y divide-hairline">
                  {data.items.map(({ patient: p, consent: c }) => (
                    <tr key={p.id} tabIndex={0} onClick={() => setOpen(p.id)} onKeyDown={(e) => { if (e.key === "Enter") setOpen(p.id); }} className="cursor-pointer transition hover:bg-slate-50/80 focus:bg-slate-50 focus:outline-none">
                      <td className="px-5 py-3.5"><p className="font-semibold text-ink">{p.name}</p><p className="tnum text-[12px] text-ink-muted">{p.mrn}</p></td>
                      <td className="px-3 py-3.5"><ConsentBadge status={c.status} /></td>
                      <td className="tnum px-3 py-3.5 text-ink-soft">{c.version ? `v${c.version}` : "–"}</td>
                      <td className="tnum px-3 py-3.5 text-ink-soft">{c.signed_at ? fmtShortDate(c.signed_at) : "–"}{c.signer_name && c.signed_by === "representative" ? <span className="block text-[11.5px] text-ink-muted">by {c.signer_name}</span> : null}</td>
                      <td className="tnum px-3 py-3.5 text-ink-soft">{c.valid_until ? fmtShortDate(c.valid_until) : "–"}{c.days_left !== null && c.status !== "withdrawn" && <span className={cn("block text-[11.5px]", c.days_left < 0 ? "text-rose-600" : c.days_left <= 30 ? "text-amber-700" : "text-ink-muted")}>{daysText(c)}</span>}</td>
                      <td className="px-3 py-3.5">{c.recording_enabled ? <span className="inline-flex items-center gap-1.5 text-[12.5px] font-semibold text-emerald-700"><CheckCircle2 className="h-4 w-4" aria-hidden />Allowed</span> : <span className="inline-flex items-center gap-1.5 text-[12.5px] font-semibold text-rose-700"><MicOff className="h-4 w-4" aria-hidden />Switched off</span>}</td>
                      <td className="px-5 py-3.5 text-right text-[12.5px] font-semibold text-brand-700">Open</td>
                    </tr>
                  ))}
                  {data.items.length === 0 && <tr><td colSpan={7} className="px-5 py-14 text-center text-ink-muted">No patients match.</td></tr>}
                </tbody>
              </table>
            </div>
            <Pager total={data.total} offset={offset} size={PAGE} onChange={setOffset} />
          </>
        )}
      </Card>
      {open && <ConsentModal patientId={open} onClose={() => setOpen(null)} onChanged={reload} />}
    </AdminLayout>
  );
}
