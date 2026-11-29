import { useEffect, useState } from "react";
import { useNavigate } from "react-router-dom";
import { CheckCircle2, MicOff, PenLine, Search } from "lucide-react";
import { api } from "../api";
import { ErrorBox, Modal, Spinner, useToast } from "../components";
import { fmtShortDate } from "../lib";
import { Btn, Card, CardHead, cn } from "../../mock/ui";
import { FrontDeskLayout } from "./layout";
import { ConsentPanel } from "./shared";
import { ConsentBadge as Badge } from "../admin/layout";
import type { ConsentView } from "../admin/types";

type Row = { patient: { id: string; mrn: string; name: string; dob: string }; consent: ConsentView };
type Data = { total: number; counts: Record<string, number>; items: Row[] };
const CHIPS: [string, string][] = [["missing", "Not signed"], ["expired", "Expired"], ["withdrawn", "Withdrawn"], ["expiring", "Expires soon"], ["valid", "Valid"]];

function daysText(c: ConsentView) {
  if (c.days_left === null) return "";
  return c.days_left < 0 ? `${-c.days_left} day${c.days_left === -1 ? "" : "s"} ago` : c.days_left === 0 ? "today" : `in ${c.days_left} day${c.days_left === 1 ? "" : "s"}`;
}

export function ConsentsPage() {
  const navigate = useNavigate();
  const [q, setQ] = useState("");
  const [term, setTerm] = useState("");
  const [status, setStatus] = useState("");
  const [data, setData] = useState<Data | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [sign, setSign] = useState<Row["patient"] | null>(null);
  const [toast, toastNode] = useToast();
  useEffect(() => { const t = window.setTimeout(() => setTerm(q), 250); return () => window.clearTimeout(t); }, [q]);
  const load = () => api<Data>(`/api/frontdesk/consents?q=${encodeURIComponent(term)}&status=${status}&limit=100`).then((d) => { setData(d); setError(null); }).catch((e: unknown) => setError(e instanceof Error ? e.message : "Could not load the consents."));
  useEffect(() => { load(); }, [term, status]);       // eslint-disable-line react-hooks/exhaustive-deps

  return (
    <FrontDeskLayout title="Consents" crumbs={["Consents"]}>
      {toastNode}
      <div className="mb-5 grid gap-3 sm:grid-cols-3 xl:grid-cols-5">
        {CHIPS.map(([s, label]) => (
          <button key={s} type="button" aria-pressed={status === s} onClick={() => setStatus(status === s ? "" : s)} className={cn("rounded-2xl bg-white p-4 text-left shadow-soft ring-1 ring-inset transition hover:-translate-y-0.5", status === s ? "ring-2 ring-brand-500" : "ring-hairline")}>
            <p className="tnum text-[26px] font-extrabold leading-none text-ink">{data ? data.counts[s] ?? 0 : "–"}</p><p className="mt-1.5 text-[12.5px] font-semibold text-ink-soft">{label}</p>
          </button>
        ))}
      </div>
      <Card>
        <CardHead title="Recording consent" hint="Every patient must have a valid consent before a visit can be recorded. Without it, check-in and recording are blocked. Trouble is listed first." />
        <div className="border-t border-hairline px-5 py-3">
          <label className="relative block max-w-md"><Search className="pointer-events-none absolute left-3 top-3 h-4 w-4 text-ink-muted" aria-hidden /><input value={q} onChange={(e) => setQ(e.target.value)} placeholder="Search by patient name or ID" aria-label="Search consents" className="h-10 w-full rounded-xl bg-white pl-9 pr-3 text-[13px] text-ink ring-1 ring-inset ring-slate-300 focus:outline-none focus:ring-2 focus:ring-brand-500" /></label>
        </div>
        {error ? <div className="p-5"><ErrorBox message={error} onRetry={() => void load()} /></div> : !data ? <Spinner /> : (
          <div className="overflow-x-auto">
            <table className="w-full min-w-[900px] text-left text-[13.5px]">
              <thead><tr className="border-y border-hairline bg-slate-50 text-[11px] font-bold uppercase tracking-[0.12em] text-ink-muted"><th className="px-5 py-3">Patient</th><th className="px-3 py-3">Consent</th><th className="px-3 py-3">Consent ID</th><th className="px-3 py-3">Version</th><th className="px-3 py-3">Signed</th><th className="px-3 py-3">Expires</th><th className="px-3 py-3">Recording</th><th className="px-5 py-3"><span className="sr-only">Action</span></th></tr></thead>
              <tbody className="divide-y divide-hairline">
                {data.items.map(({ patient: p, consent: c }) => (
                  <tr key={p.id} className="hover:bg-slate-50/70">
                    <td className="px-5 py-3.5"><button type="button" onClick={() => navigate(`/front-desk/patients/${p.id}`)} className="text-left"><span className="block font-semibold text-ink hover:text-brand-700">{p.name}</span><span className="tnum text-[12px] text-ink-muted">{p.mrn}</span></button></td>
                    <td className="px-3 py-3.5"><Badge status={c.status} /></td>
                    <td className="tnum px-3 py-3.5 text-ink-soft">{c.id ? c.id.slice(0, 8).toUpperCase() : "–"}</td>
                    <td className="tnum px-3 py-3.5 text-ink-soft">{c.version ? `v${c.version}` : "–"}</td>
                    <td className="tnum px-3 py-3.5 text-ink-soft">{c.signed_at ? fmtShortDate(c.signed_at) : "–"}</td>
                    <td className="tnum px-3 py-3.5 text-ink-soft">{c.valid_until ? fmtShortDate(c.valid_until) : "–"}{c.days_left !== null && c.status !== "withdrawn" && <span className={cn("block text-[11.5px]", c.days_left < 0 ? "text-rose-600" : c.days_left <= 30 ? "text-amber-700" : "text-ink-muted")}>{daysText(c)}</span>}</td>
                    <td className="px-3 py-3.5">{c.recording_enabled ? <span className="inline-flex items-center gap-1.5 text-[12.5px] font-semibold text-emerald-700"><CheckCircle2 className="h-4 w-4" aria-hidden />Allowed</span> : <span className="inline-flex items-center gap-1.5 text-[12.5px] font-semibold text-rose-700"><MicOff className="h-4 w-4" aria-hidden />Blocked</span>}</td>
                    <td className="px-5 py-3.5 text-right"><Btn variant={c.recording_enabled && c.status !== "expiring" ? "ghost" : "primary"} icon={PenLine} className="h-9" onClick={() => setSign(p)}>{c.status === "missing" ? "Collect" : c.recording_enabled && c.status !== "expiring" ? "Sign again" : "Renew"}</Btn></td>
                  </tr>
                ))}
                {data.items.length === 0 && <tr><td colSpan={8} className="px-5 py-14 text-center text-ink-muted">No patients match.</td></tr>}
              </tbody>
            </table>
          </div>
        )}
      </Card>
      {sign && (
        <Modal wide title="Recording consent" subtitle={`${sign.name} · ${sign.mrn}`} onClose={() => setSign(null)}>
          <ConsentPanel patient={{ id: sign.id, name: sign.name }} onCancel={() => setSign(null)} onSaved={() => { setSign(null); toast("Consent saved: recording is allowed"); void load(); }} />
        </Modal>
      )}
    </FrontDeskLayout>
  );
}
