import { useEffect, useMemo, useState } from "react";
import { useNavigate, useSearchParams } from "react-router-dom";
import { ArrowRight, Ban, GitMerge, Pencil, Plus, Search, Star, Trash2, UserCheck } from "lucide-react";
import { api } from "../api";
import { ErrorBox, formatWhen, Modal, SelectField, Spinner, useToast } from "../components";
import { fmtDob, fmtShortDate, SEX_LABEL } from "../lib";
import { Avatar, Badge, Btn, Card, CardHead, cn } from "../../mock/ui";
import { AdminLayout, ConsentBadge, FIELD, Pager, StaffTag, Tabs, THEAD, Th, useLoad } from "./layout";
import { ConfirmModal, DoctorChips, EditForm } from "./parts";
import type { DupPair, PatientDetail, PatientRow, Staff } from "./types";

const PAGE = 40;

function Section({ title, right, children }: { title: string; right?: React.ReactNode; children: React.ReactNode }) {
  return <section className="rounded-2xl bg-white p-5 ring-1 ring-inset ring-hairline"><div className="mb-3 flex items-center justify-between gap-3"><h3 className="text-[13px] font-bold uppercase tracking-[0.1em] text-ink-muted">{title}</h3>{right}</div>{children}</section>;
}
const Row = ({ k, v }: { k: string; v: React.ReactNode }) => <div className="flex justify-between gap-4 py-1.5 text-[13.5px]"><dt className="text-ink-muted">{k}</dt><dd className="text-right font-medium text-ink">{v || "–"}</dd></div>;

function PatientModal({ id, onClose, onChanged }: { id: string; onClose: () => void; onChanged: () => void }) {
  const navigate = useNavigate();
  const { data: p, error, setData } = useLoad<PatientDetail>(`/api/admin/patients/${id}`);
  const doctors = useLoad<{ id: string; name: string; staff_code: string | null; role: string; specialty: string | null }[]>("/api/admin/users");
  const [editing, setEditing] = useState(false);
  const [confirm, setConfirm] = useState<"deactivate" | "activate" | { unmap: Staff } | null>(null);
  const [reason, setReason] = useState("");
  const [pick, setPick] = useState("");
  const [toast, toastNode] = useToast();
  const update = (d: PatientDetail) => { setData(d); onChanged(); };
  const act = async (fn: () => Promise<PatientDetail>, message: string) => { const d = await fn(); update(d); setConfirm(null); setReason(""); toast(message); };
  const available = (doctors.data ?? []).filter((u) => u.role === "doctor" && !p?.doctors.some((d) => d.id === u.id));

  return (
    <Modal xl title={p ? p.name : "Patient"} subtitle={p ? `${p.mrn} · ${p.age} years · ${SEX_LABEL[p.sex] ?? p.sex} · born ${fmtDob(p.dob)}` : undefined} onClose={onClose}>
      {toastNode}
      {error ? <ErrorBox message={error} /> : !p ? <Spinner /> : (
        <div className="space-y-4">
          <div className="flex flex-wrap items-center gap-2">
            {p.is_active ? <Badge tone="ok" dot>Active</Badge> : <Badge tone="neutral" dot>{p.merged_into ? "Merged" : "Deactivated"}</Badge>}
            <ConsentBadge status={p.consent.status} />
            {p.is_demo && <Badge tone="info">Demo patient</Badge>}
            <span className="ml-auto flex flex-wrap gap-2">
              {!p.merged_into && !editing && <Btn variant="ghost" icon={Pencil} onClick={() => setEditing(true)}>Correct details</Btn>}
              {p.is_active && <Btn variant="ghost" icon={Ban} onClick={() => setConfirm("deactivate")}>Deactivate</Btn>}
              {!p.is_active && !p.merged_into && <Btn variant="soft" icon={UserCheck} onClick={() => setConfirm("activate")}>Reactivate</Btn>}
            </span>
          </div>
          {p.merged_into && <div className="rounded-xl bg-slate-50 px-4 py-3 text-[13px] text-ink-soft ring-1 ring-inset ring-hairline">This record was merged into <strong>{p.merged_into.name} ({p.merged_into.mrn})</strong>. Its history lives there now.</div>}
          {p.merged_from.length > 0 && <div className="rounded-xl bg-ai-50 px-4 py-3 text-[13px] text-ai-800 ring-1 ring-inset ring-ai-200">Includes the history of {p.merged_from.map((m) => `${m.name} (${m.mrn})`).join(", ")}.</div>}

          {editing ? <Section title="Correct demographics"><EditForm p={p} onCancel={() => setEditing(false)} onSaved={(d) => { setEditing(false); update(d); toast("Details corrected"); }} /></Section> : (
            <div className="grid gap-4 lg:grid-cols-2">
              <Section title="Demographics"><dl className="divide-y divide-hairline">
                <Row k="Phone" v={p.phone} /><Row k="E-mail" v={p.email} /><Row k="Address" v={[p.address_line, [p.city, p.state].filter(Boolean).join(", "), p.zip_code].filter(Boolean).join(" · ")} />
                <Row k="Emergency contact" v={p.emergency_name ? `${p.emergency_name}${p.emergency_phone ? ` · ${p.emergency_phone}` : ""}` : null} />
                <Row k="Insurance" v={p.insurance_provider ? `${p.insurance_provider}${p.insurance_member_id ? ` · ${p.insurance_member_id}` : ""}` : null} /><Row k="Registered" v={p.created_at ? fmtShortDate(p.created_at) : null} />
              </dl></Section>
              <Section title="Care at a glance"><dl className="divide-y divide-hairline">
                <Row k="Visits" v={p.visits} /><Row k="Signed notes" v={p.signed_notes} /><Row k="Last visit" v={p.last_visit ? formatWhen(p.last_visit) : "No visits yet"} />
                <Row k="Recording consent" v={<span className="inline-flex items-center gap-2"><ConsentBadge status={p.consent.status} /><button type="button" onClick={() => navigate(`/admin/consents?q=${p.mrn}`)} className="text-[12.5px] font-semibold text-brand-700 hover:underline">Manage</button></span>} />
                <Row k="Referrals" v={p.referrals.length} /><Row k="Open visits" v={p.open_visits} />
              </dl></Section>
            </div>
          )}

          <Section title="Mapped doctors" right={<span className="text-[12px] text-ink-muted">A referral approval adds a doctor here automatically</span>}>
            <ul className="divide-y divide-hairline">
              {p.doctors.map((d) => (
                <li key={d.id} className="flex flex-wrap items-center gap-3 py-2.5">
                  <Avatar name={d.name} size={34} />
                  <div className="min-w-0 flex-1"><StaffTag s={d} /><p className="text-[12px] text-ink-muted">{d.specialty ?? "Doctor"} · {d.access_type === "primary" ? "Main doctor" : "Read access to signed notes"}{d.since ? ` · since ${fmtShortDate(d.since)}` : ""}</p></div>
                  {d.access_type !== "primary" && p.is_active && (<>
                    <button type="button" onClick={() => void act(() => api<PatientDetail>(`/api/admin/patients/${p.id}/doctors`, { body: { doctor_id: d.id, make_primary: true } }), `${d.name} is now the main doctor`).catch((e: Error) => toast(e.message))} className="inline-flex items-center gap-1 rounded-lg px-2.5 py-1.5 text-[12.5px] font-semibold text-brand-700 hover:bg-brand-50"><Star className="h-3.5 w-3.5" aria-hidden />Make main</button>
                    <button type="button" onClick={() => setConfirm({ unmap: d })} className="inline-flex items-center gap-1 rounded-lg px-2.5 py-1.5 text-[12.5px] font-semibold text-rose-700 hover:bg-rose-50"><Trash2 className="h-3.5 w-3.5" aria-hidden />Remove</button>
                  </>)}
                </li>
              ))}
              {p.doctors.length === 0 && <li className="py-3 text-[13px] text-ink-muted">No doctor can see this patient yet.</li>}
            </ul>
            {p.is_active && (
              <div className="mt-3 flex flex-wrap items-end gap-2 border-t border-hairline pt-3">
                <div className="min-w-[240px] flex-1"><SelectField label="Give another doctor access" value={pick} onChange={(e) => setPick(e.target.value)}><option value="">Choose a doctor…</option>{available.map((d) => <option key={d.id} value={d.id}>{d.name} · {d.staff_code}{d.specialty ? ` · ${d.specialty}` : ""}</option>)}</SelectField></div>
                <Btn icon={Plus} variant="soft" disabled={!pick} onClick={() => void act(() => api<PatientDetail>(`/api/admin/patients/${p.id}/doctors`, { body: { doctor_id: pick } }), "Doctor added").then(() => setPick("")).catch((e: Error) => toast(e.message))}>Add doctor</Btn>
              </div>
            )}
          </Section>

          {p.referrals.length > 0 && <Section title="Referrals"><ul className="divide-y divide-hairline">{p.referrals.map((r) => <li key={r.id} className="flex flex-wrap items-center gap-3 py-2 text-[13px]"><span className="font-semibold text-ink">{r.specialty}</span><StaffTag s={r.from} /><ArrowRight className="h-3.5 w-3.5 text-slate-400" aria-hidden />{r.to ? <StaffTag s={r.to} /> : <span className="text-ink-muted">any {r.specialty} doctor</span>}<Badge tone={r.status === "approved" || r.status === "completed" ? "ok" : r.status === "pending" ? "warn" : "neutral"}>{r.status}</Badge><span className="ml-auto text-ink-muted">{fmtShortDate(r.created_at)}</span></li>)}</ul></Section>}
          {p.appointments.length > 0 && <Section title="Recent appointments"><ul className="divide-y divide-hairline">{p.appointments.map((a) => <li key={a.id} className="flex flex-wrap items-center gap-3 py-2 text-[13px]"><span className="tnum w-40 text-ink-soft">{formatWhen(a.at)}</span><span className="flex-1 text-ink">{a.reason || "Visit"}</span>{a.doctor && <StaffTag s={a.doctor} />}<Badge tone={a.status === "completed" ? "ok" : a.status === "cancelled" || a.status === "no_show" ? "neutral" : "info"}>{a.status.replace("_", " ")}</Badge></li>)}</ul></Section>}
          <p className="text-[12px] text-ink-muted">Administrators see who and when, never the clinical notes, transcripts or recordings.</p>
        </div>
      )}
      {confirm === "deactivate" && p && <ConfirmModal danger title="Deactivate this patient?" confirm="Deactivate" onClose={() => setConfirm(null)} onConfirm={() => act(() => api<PatientDetail>(`/api/admin/patients/${p.id}/deactivate`, { body: { reason } }), "Patient deactivated")}>
        <p><strong>{p.name}</strong> disappears from the front desk and doctors' lists, and their upcoming appointments are cancelled. Nothing is deleted, and you can reactivate the record later.</p>
        <label className="block"><span className="mb-1 block text-[12.5px] font-semibold">Reason (optional)</span><input value={reason} onChange={(e) => setReason(e.target.value)} className={cn(FIELD, "w-full")} placeholder="For example: moved away" /></label></ConfirmModal>}
      {confirm === "activate" && p && <ConfirmModal title="Reactivate this patient?" confirm="Reactivate" onClose={() => setConfirm(null)} onConfirm={() => act(() => api<PatientDetail>(`/api/admin/patients/${p.id}/activate`, { body: {} }), "Patient reactivated")}><p><strong>{p.name}</strong> will appear again for the front desk and their doctors.</p></ConfirmModal>}
      {confirm && typeof confirm === "object" && p && <ConfirmModal danger title="Remove this doctor's access?" confirm="Remove access" onClose={() => setConfirm(null)} onConfirm={() => act(() => api<PatientDetail>(`/api/admin/patients/${p.id}/doctors/${confirm.unmap.id}`, { method: "DELETE" }), "Access removed")}><p><strong>{confirm.unmap.name}</strong> will no longer see {p.name}. Notes they already wrote stay as they are.</p></ConfirmModal>}
    </Modal>
  );
}

function MergeCard({ pair, onMerged }: { pair: DupPair; onMerged: (msg: string) => void }) {
  const [keep, setKeep] = useState<"a" | "b">(pair.a.visits >= pair.b.visits ? "a" : "b");
  const [ask, setAsk] = useState(false);
  const kept = pair[keep], gone = pair[keep === "a" ? "b" : "a"];
  const col = (k: "a" | "b") => {
    const p = pair[k];
    return (
      <label className={cn("block cursor-pointer rounded-2xl p-4 ring-1 ring-inset transition", keep === k ? "bg-brand-50/60 ring-2 ring-brand-500" : "bg-white ring-hairline hover:bg-slate-50")}>
        <div className="flex items-start gap-3"><input type="radio" name={`keep-${pair.a.id}`} checked={keep === k} onChange={() => setKeep(k)} className="mt-1 h-4 w-4 accent-brand-600" />
          <div className="min-w-0 flex-1"><p className="text-[14.5px] font-bold text-ink">{p.name}</p><p className="tnum text-[12px] text-ink-muted">{p.mrn} · born {fmtDob(p.dob)} · {p.phone}</p>
            <div className="mt-2"><DoctorChips doctors={p.doctors} /></div>
            <p className="mt-2 text-[12px] text-ink-muted">{p.visits} visit{p.visits === 1 ? "" : "s"}{p.last_visit ? ` · last ${fmtShortDate(p.last_visit)}` : ""} · registered {p.created_at ? fmtShortDate(p.created_at) : "–"}</p>
            <div className="mt-2 flex gap-2">{keep === k ? <Badge tone="ok">Keep this record</Badge> : <Badge tone="neutral">Will be closed</Badge>}<ConsentBadge status={p.consent.status} /></div></div></div>
      </label>
    );
  };
  return (
    <Card className="p-5">
      <p className="mb-3 flex items-center gap-2 text-[13px] font-semibold text-amber-800"><span className="rounded-lg bg-amber-50 px-2.5 py-1 ring-1 ring-inset ring-amber-200">Possible duplicate</span>{pair.reason}</p>
      <div className="grid gap-3 lg:grid-cols-2">{col("a")}{col("b")}</div>
      <div className="mt-4 flex justify-end"><Btn icon={GitMerge} onClick={() => setAsk(true)}>Merge into {kept.mrn}</Btn></div>
      {ask && <ConfirmModal title="Merge these records?" confirm="Merge records" onClose={() => setAsk(false)} onConfirm={async () => { const r = await api<{ moved: Record<string, number>; kept: PatientDetail }>("/api/admin/patients/merge", { body: { keep_id: kept.id, merge_id: gone.id } }); setAsk(false); onMerged(`Merged ${gone.mrn} into ${kept.mrn}: ${r.moved.visits} visit(s) and ${r.moved.consents} consent(s) moved`); }}>
        <p>All visits, referrals, appointments, tasks, consents and doctor access of <strong>{gone.name} ({gone.mrn})</strong> move to <strong>{kept.name} ({kept.mrn})</strong>.</p>
        <p>The duplicate is closed, not deleted: it stays in the audit log, and files already stored under its folder stay where they are. Missing details on the kept record are filled in from the duplicate.</p>
        <p className="font-semibold text-ink">This cannot be undone from the app.</p></ConfirmModal>}
    </Card>
  );
}

export function PatientsPage() {
  const [params] = useSearchParams();
  const [tab, setTab] = useState<"all" | "dups">("all");
  const [q, setQ] = useState(params.get("q") ?? "");
  const [status, setStatus] = useState("active");
  const [consent, setConsent] = useState("");
  const [doctor, setDoctor] = useState("");
  const [offset, setOffset] = useState(0);
  const [open, setOpen] = useState<string | null>(null);
  const [toast, toastNode] = useToast();
  const [term, setTerm] = useState(q);
  useEffect(() => { const t = window.setTimeout(() => { setTerm(q); setOffset(0); }, 250); return () => window.clearTimeout(t); }, [q]);
  const path = `/api/admin/patients?q=${encodeURIComponent(term)}&status=${status}&consent=${consent}&doctor_id=${doctor}&limit=${PAGE}&offset=${offset}`;
  const list = useLoad<{ total: number; items: PatientRow[] }>(path);
  const dups = useLoad<DupPair[]>("/api/admin/patients/duplicates");
  const users = useLoad<{ id: string; name: string; staff_code: string | null; role: string }[]>("/api/admin/users");
  const refresh = () => { list.reload(); dups.reload(); };
  const doctors = useMemo(() => (users.data ?? []).filter((u) => u.role === "doctor"), [users.data]);

  return (
    <AdminLayout title="Patient management" crumbs={["Patient management"]}>
      {toastNode}
      <Tabs value={tab} onChange={setTab} items={[["all", "All patients"], ["dups", "Possible duplicates", dups.data?.length]]} />
      {tab === "all" ? (
        <Card>
          <CardHead title="Patient records" hint="The administrator's view: who is registered, which doctors can see them, and their consent. No clinical notes." />
          <div className="grid gap-3 border-t border-hairline px-5 py-4 sm:grid-cols-2 xl:grid-cols-4">
            <label className="relative sm:col-span-2 xl:col-span-1"><Search className="pointer-events-none absolute left-3 top-3 h-4 w-4 text-ink-muted" aria-hidden /><input value={q} onChange={(e) => setQ(e.target.value)} placeholder="Name, patient ID or phone" aria-label="Search patients" className={cn(FIELD, "w-full pl-9")} /></label>
            <select value={status} onChange={(e) => { setStatus(e.target.value); setOffset(0); }} aria-label="Record status" className={FIELD}><option value="active">Active records</option><option value="inactive">Deactivated and merged</option><option value="all">All records</option></select>
            <select value={consent} onChange={(e) => { setConsent(e.target.value); setOffset(0); }} aria-label="Consent" className={FIELD}><option value="">Any consent</option><option value="valid">Valid</option><option value="expiring">Expires soon</option><option value="expired">Expired</option><option value="withdrawn">Withdrawn</option><option value="missing">Not signed</option></select>
            <select value={doctor} onChange={(e) => { setDoctor(e.target.value); setOffset(0); }} aria-label="Doctor" className={FIELD}><option value="">Any doctor</option>{doctors.map((d) => <option key={d.id} value={d.id}>{d.staff_code} · {d.name}</option>)}</select>
          </div>
          {list.error ? <div className="p-5"><ErrorBox message={list.error} onRetry={list.reload} /></div> : !list.data ? <Spinner /> : (
            <>
              <div className="overflow-x-auto">
                <table className="w-full min-w-[900px] text-left text-[13.5px]">
                  <thead><tr className={THEAD}><Th>Patient</Th><Th>Doctors</Th><Th>Consent</Th><Th>Visits</Th><Th>Last visit</Th><Th>Status</Th></tr></thead>
                  <tbody className="divide-y divide-hairline">
                    {list.data.items.map((p) => (
                      <tr key={p.id} tabIndex={0} onClick={() => setOpen(p.id)} onKeyDown={(e) => { if (e.key === "Enter") setOpen(p.id); }} className="cursor-pointer align-top transition hover:bg-slate-50/80 focus:bg-slate-50 focus:outline-none">
                        <td className="px-5 py-3.5"><div className="flex items-center gap-3"><Avatar name={p.name} size={38} /><div><p className="font-semibold text-ink">{p.name}</p><p className="tnum text-[12px] text-ink-muted">{p.mrn} · {p.age} · {SEX_LABEL[p.sex]?.[0] ?? ""}</p></div></div></td>
                        <td className="px-3 py-3.5"><DoctorChips doctors={p.doctors} /></td>
                        <td className="px-3 py-3.5"><ConsentBadge status={p.consent.status} /></td>
                        <td className="tnum px-3 py-3.5 text-ink-soft">{p.visits}</td>
                        <td className="tnum px-3 py-3.5 text-ink-soft">{p.last_visit ? formatWhen(p.last_visit) : "–"}</td>
                        <td className="px-5 py-3.5">{p.is_active ? <Badge tone="ok" dot>Active</Badge> : <Badge tone="neutral" dot>{p.merged_into_id ? "Merged" : "Deactivated"}</Badge>}</td>
                      </tr>
                    ))}
                    {list.data.items.length === 0 && <tr><td colSpan={6} className="px-5 py-14 text-center text-ink-muted">No patients match.</td></tr>}
                  </tbody>
                </table>
              </div>
              <Pager total={list.data.total} offset={offset} size={PAGE} onChange={setOffset} />
            </>
          )}
        </Card>
      ) : (
        <div className="space-y-4">
          <p className="max-w-3xl text-[13.5px] leading-relaxed text-ink-muted">The same person is sometimes registered twice (for example PAT-1001 and PAT-1998). Pick the record to keep and merge the other into it: everything moves over, and the duplicate is closed rather than deleted.</p>
          {dups.error ? <ErrorBox message={dups.error} onRetry={dups.reload} /> : !dups.data ? <Spinner /> : dups.data.length === 0 ? <Card className="p-12 text-center"><p className="text-[15px] font-bold text-ink">No duplicates found</p><p className="mt-1 text-[13px] text-ink-muted">Records with the same date of birth and a similar name or the same phone number would show up here.</p></Card>
            : dups.data.map((pair) => <MergeCard key={pair.a.id + pair.b.id} pair={pair} onMerged={(m) => { toast(m); refresh(); }} />)}
        </div>
      )}
      {open && <PatientModal id={open} onClose={() => setOpen(null)} onChanged={refresh} />}
    </AdminLayout>
  );
}
