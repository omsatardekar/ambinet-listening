import { useMemo, useState } from "react";
import { Ban, Check, KeyRound, Loader2, Lock, Plus, Search, Stethoscope, UserCheck, UserCog, ClipboardList } from "lucide-react";
import { api, ApiError } from "../api";
import { useAuth, type Role } from "../auth";
import { ErrorBox, formatWhen, Modal, OneTimeSecret, SelectField, Spinner, TextField, useToast } from "../components";
import { Avatar, Badge, Btn, Card, CardHead, cn, type Tone } from "../../mock/ui";
import { AdminLayout, Tabs, THEAD, Th, useLoad, Warn } from "./layout";
import type { PermissionTable } from "./types";

type AdminUser = { id: string; email: string; full_name: string; role: Role; specialty: string | null; staff_code: string | null; is_active: boolean; must_change_password: boolean; locked: boolean; last_login_at: string | null; created_at: string | null };
const ROLE_LABEL: Record<Role, string> = { admin: "Administrator", doctor: "Doctor", receptionist: "Receptionist" };
const ROLE_TONE: Record<Role, Tone> = { admin: "ai", doctor: "brand", receptionist: "info" };
type Secret = { title: string; email: string; password: string };

function statusOf(u: AdminUser): { label: string; tone: Tone } {
  if (!u.is_active) return { label: "Deactivated", tone: "neutral" };
  if (u.locked) return { label: "Locked", tone: "bad" };
  if (u.must_change_password && !u.last_login_at) return { label: "Invited", tone: "warn" };
  if (u.must_change_password) return { label: "Password change due", tone: "warn" };
  return { label: "Active", tone: "ok" };
}

function AddUserModal({ role, onClose, onCreated }: { role: Role; onClose: () => void; onCreated: (u: AdminUser, password: string) => void }) {
  const [form, setForm] = useState({ full_name: "", email: "", role, specialty: "" });
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const submit = async (e: React.FormEvent) => {
    e.preventDefault();
    setBusy(true); setError(null);
    try {
      const r = await api<{ user: AdminUser; temporary_password: string }>("/api/admin/users", { body: { ...form, specialty: form.role === "doctor" ? form.specialty || null : null } });
      onCreated(r.user, r.temporary_password);
    } catch (err) {
      setError(err instanceof ApiError && err.status === 422 ? "Please check the name and e-mail address." : err instanceof Error ? err.message : "Could not create the account.");
    } finally { setBusy(false); }
  };
  const noun = form.role === "doctor" ? "doctor" : form.role === "receptionist" ? "receptionist" : "administrator";
  return (
    <Modal title={`Add a ${noun}`} subtitle="They get a temporary password and must choose their own at first sign-in." onClose={onClose}>
      <form className="space-y-4" onSubmit={submit}>
        {error && <Warn>{error}</Warn>}
        <TextField label="Full name" required value={form.full_name} onChange={(e) => setForm({ ...form, full_name: e.target.value })} placeholder={form.role === "doctor" ? "Dr. Maya Patel" : "Jordan Ellis"} />
        <TextField label="Work e-mail" type="email" required value={form.email} onChange={(e) => setForm({ ...form, email: e.target.value })} placeholder="name@clinic.org" />
        <SelectField label="Role" value={form.role} onChange={(e) => setForm({ ...form, role: e.target.value as Role })}>
          <option value="doctor">Doctor</option><option value="receptionist">Receptionist (front desk)</option><option value="admin">Administrator</option>
        </SelectField>
        {form.role === "doctor" && <TextField label="Specialty" value={form.specialty} onChange={(e) => setForm({ ...form, specialty: e.target.value })} placeholder="Internal medicine" hint="Optional. Specialists such as cardiologists are doctors with a specialty." />}
        <p className="text-[12px] text-ink-muted">A staff ID (for example DOC-004) is given automatically. It is used in the audit log and never changes.</p>
        <div className="flex justify-end gap-2 pt-2">
          <button type="button" onClick={onClose} className="h-10 rounded-xl px-4 text-[13.5px] font-semibold text-ink-soft hover:bg-slate-100">Cancel</button>
          <button type="submit" disabled={busy} className="inline-flex h-10 items-center gap-2 rounded-xl bg-gradient-to-b from-brand-500 to-brand-700 px-5 text-[13.5px] font-semibold text-white shadow-md shadow-brand-600/25 disabled:opacity-60">{busy && <Loader2 className="h-4 w-4 animate-spin" aria-hidden />}Create account</button>
        </div>
      </form>
    </Modal>
  );
}

function SecretModal({ secret, onClose }: { secret: Secret; onClose: () => void }) {
  return (
    <Modal title={secret.title} subtitle={secret.email} onClose={onClose}>
      <p className="mb-3 text-[13.5px] leading-relaxed text-ink-soft">Give this temporary password to the user. <strong>It is shown only once</strong> and cannot be looked up later. They must replace it when they first sign in.</p>
      <OneTimeSecret value={secret.password} />
      <div className="mt-5 flex justify-end"><Btn onClick={onClose} icon={Check}>I have copied it</Btn></div>
    </Modal>
  );
}

function ConfirmModal({ title, body, confirm, danger = false, onClose, onConfirm }: { title: string; body: string; confirm: string; danger?: boolean; onClose: () => void; onConfirm: () => Promise<void> }) {
  const [busy, setBusy] = useState(false);
  return (
    <Modal title={title} onClose={onClose}>
      <p className="text-[13.5px] leading-relaxed text-ink-soft">{body}</p>
      <div className="mt-6 flex justify-end gap-2">
        <button type="button" onClick={onClose} className="h-10 rounded-xl px-4 text-[13.5px] font-semibold text-ink-soft hover:bg-slate-100">Cancel</button>
        <button type="button" disabled={busy} onClick={() => { setBusy(true); void onConfirm().finally(() => setBusy(false)); }}
          className={cn("inline-flex h-10 items-center gap-2 rounded-xl px-5 text-[13.5px] font-semibold text-white disabled:opacity-60", danger ? "bg-rose-600 hover:bg-rose-500" : "bg-brand-700 hover:bg-brand-600")}>
          {busy && <Loader2 className="h-4 w-4 animate-spin" aria-hidden />}{confirm}
        </button>
      </div>
    </Modal>
  );
}

function Accounts() {
  const { user: me } = useAuth();
  const { data, error, reload } = useLoad<AdminUser[]>("/api/admin/users");
  const [query, setQuery] = useState("");
  const [roleFilter, setRoleFilter] = useState<"all" | Role>("all");
  const [adding, setAdding] = useState<Role | null>(null);
  const [secret, setSecret] = useState<Secret | null>(null);
  const [confirm, setConfirm] = useState<{ kind: "reset" | "deactivate" | "activate"; user: AdminUser } | null>(null);
  const [toast, toastNode] = useToast();
  const counts = useMemo(() => Object.fromEntries((["doctor", "receptionist", "admin"] as Role[]).map((r) => [r, (data ?? []).filter((u) => u.role === r && u.is_active).length])) as Record<Role, number>, [data]);
  const rows = useMemo(() => (data ?? []).filter((u) => (roleFilter === "all" || u.role === roleFilter) && `${u.full_name} ${u.email} ${u.staff_code ?? ""}`.toLowerCase().includes(query.toLowerCase())), [data, query, roleFilter]);

  const run = async (kind: "reset" | "deactivate" | "activate", u: AdminUser) => {
    try {
      if (kind === "reset") {
        const r = await api<{ user: AdminUser; temporary_password: string }>(`/api/admin/users/${u.id}/reset-password`, { method: "POST", body: {} });
        setSecret({ title: "Password reset", email: u.email, password: r.temporary_password });
      } else {
        await api(`/api/admin/users/${u.id}`, { method: "PATCH", body: { is_active: kind === "activate" } });
        toast(kind === "activate" ? `${u.full_name} is active again` : `${u.full_name} was deactivated`);
      }
      setConfirm(null);
      reload();
    } catch (e) { setConfirm(null); toast(e instanceof Error ? e.message : "That did not work."); }
  };

  return (
    <>
      {toastNode}
      <div className="mb-6 grid gap-4 sm:grid-cols-3">
        {([["doctor", "Doctors", "bg-brand-50 text-brand-700", Stethoscope], ["receptionist", "Front desk", "bg-sky-50 text-sky-700", ClipboardList], ["admin", "Administrators", "bg-ai-50 text-ai-700", UserCog]] as const).map(([r, l, t, Icon]) => (
          <Card key={r} className="flex items-center gap-4 p-5"><span className={cn("grid h-12 w-12 place-items-center rounded-2xl", t)}><Icon className="h-5 w-5" aria-hidden /></span><div><p className="tnum text-[22px] font-extrabold leading-none text-ink">{data ? counts[r] : "–"}</p><p className="mt-1 text-[12.5px] text-ink-muted">{l} · active</p></div></Card>
        ))}
      </div>
      <Card>
        <CardHead title="Accounts" hint="New users get a temporary password and must change it at first sign-in." right={
          <div className="flex flex-wrap gap-2"><Btn icon={Plus} variant="soft" onClick={() => setAdding("doctor")}>Add doctor</Btn><Btn icon={Plus} variant="soft" onClick={() => setAdding("receptionist")}>Add receptionist</Btn><Btn icon={Plus} variant="soft" onClick={() => setAdding("admin")}>Add admin</Btn></div>} />
        <div className="flex flex-wrap items-center gap-3 border-t border-hairline px-5 py-3">
          <label className="flex h-10 min-w-[240px] flex-1 items-center gap-2 rounded-xl bg-slate-50 px-3 text-[13px] text-ink-muted ring-1 ring-inset ring-hairline focus-within:ring-2 focus-within:ring-brand-500">
            <Search className="h-4 w-4" aria-hidden /><input value={query} onChange={(e) => setQuery(e.target.value)} placeholder="Search by name, e-mail or staff ID" aria-label="Search users" className="h-full flex-1 bg-transparent text-ink outline-none placeholder:text-ink-muted" />
          </label>
          <div className="flex gap-1.5" role="group" aria-label="Filter by role">
            {(["all", "doctor", "receptionist", "admin"] as const).map((r) => (
              <button key={r} type="button" onClick={() => setRoleFilter(r)} aria-pressed={roleFilter === r} className={cn("h-9 rounded-xl px-3.5 text-[12.5px] font-semibold transition", roleFilter === r ? "bg-navy-900 text-white" : "bg-white text-ink-soft ring-1 ring-inset ring-hairline hover:bg-slate-50")}>{r === "all" ? "All" : ROLE_LABEL[r]}</button>
            ))}
          </div>
        </div>
        {error ? <div className="p-5"><ErrorBox message={error} onRetry={reload} /></div> : !data ? <Spinner /> : (
          <div className="overflow-x-auto">
            <table className="w-full min-w-[820px] text-left text-[13.5px]">
              <thead><tr className={THEAD}><Th>User</Th><Th>Staff ID</Th><Th>Role</Th><Th>Last sign-in</Th><Th>Status</Th><Th><span className="sr-only">Actions</span></Th></tr></thead>
              <tbody className="divide-y divide-hairline">
                {rows.map((u) => {
                  const st = statusOf(u);
                  const self = u.id === me?.id;
                  return (
                    <tr key={u.id} className={cn("transition hover:bg-slate-50/70", !u.is_active && "opacity-60")}>
                      <td className="px-5 py-3.5"><div className="flex items-center gap-3"><Avatar name={u.full_name} size={38} /><div className="min-w-0"><p className="truncate font-semibold text-ink">{u.full_name}{self && <span className="ml-2 rounded-md bg-slate-100 px-1.5 py-0.5 text-[10.5px] font-bold uppercase text-slate-500">You</span>}</p><p className="truncate text-[12px] text-ink-muted">{u.email}</p></div></div></td>
                      <td className="tnum px-3 py-3.5 font-semibold text-ink-soft">{u.staff_code ?? "–"}</td>
                      <td className="px-3 py-3.5"><Badge tone={ROLE_TONE[u.role]}>{ROLE_LABEL[u.role]}</Badge>{u.specialty && <p className="mt-1 text-[11.5px] text-ink-muted">{u.specialty}</p>}</td>
                      <td className="tnum px-3 py-3.5 text-ink-soft">{formatWhen(u.last_login_at)}</td>
                      <td className="px-3 py-3.5"><Badge tone={st.tone} dot>{st.label}</Badge></td>
                      <td className="px-5 py-3.5 text-right">
                        {!self && (
                          <span className="inline-flex gap-1">
                            <button type="button" onClick={() => setConfirm({ kind: "reset", user: u })} className="inline-flex items-center gap-1.5 rounded-lg px-2.5 py-1.5 text-[12.5px] font-semibold text-brand-700 hover:bg-brand-50"><KeyRound className="h-3.5 w-3.5" aria-hidden />Reset</button>
                            {u.is_active
                              ? <button type="button" onClick={() => setConfirm({ kind: "deactivate", user: u })} className="inline-flex items-center gap-1.5 rounded-lg px-2.5 py-1.5 text-[12.5px] font-semibold text-rose-700 hover:bg-rose-50"><Ban className="h-3.5 w-3.5" aria-hidden />Deactivate</button>
                              : <button type="button" onClick={() => setConfirm({ kind: "activate", user: u })} className="inline-flex items-center gap-1.5 rounded-lg px-2.5 py-1.5 text-[12.5px] font-semibold text-emerald-700 hover:bg-emerald-50"><UserCheck className="h-3.5 w-3.5" aria-hidden />Activate</button>}
                          </span>
                        )}
                      </td>
                    </tr>
                  );
                })}
                {rows.length === 0 && <tr><td colSpan={6} className="px-5 py-14 text-center text-[13.5px] text-ink-muted">No users match your search.</td></tr>}
              </tbody>
            </table>
          </div>
        )}
      </Card>
      {adding && <AddUserModal role={adding} onClose={() => setAdding(null)} onCreated={(u, p) => { setAdding(null); setSecret({ title: "Account created", email: `${u.email} · ${u.staff_code ?? ""}`, password: p }); reload(); }} />}
      {secret && <SecretModal secret={secret} onClose={() => setSecret(null)} />}
      {confirm?.kind === "reset" && <ConfirmModal title="Reset password?" body={`${confirm.user.full_name} will be signed out and must choose a new password with a temporary one you give them. Any lock on the account is cleared.`} confirm="Reset password" onClose={() => setConfirm(null)} onConfirm={() => run("reset", confirm.user)} />}
      {confirm?.kind === "deactivate" && <ConfirmModal danger title="Deactivate this user?" body={`${confirm.user.full_name} will be signed out and will not be able to sign in. Their records stay. You can activate the account again at any time.`} confirm="Deactivate" onClose={() => setConfirm(null)} onConfirm={() => run("deactivate", confirm.user)} />}
      {confirm?.kind === "activate" && <ConfirmModal title="Activate this user?" body={`${confirm.user.full_name} will be able to sign in again.`} confirm="Activate" onClose={() => setConfirm(null)} onConfirm={() => run("activate", confirm.user)} />}
    </>
  );
}

function Switch({ on, disabled, label, onChange }: { on: boolean; disabled?: boolean; label: string; onChange: (v: boolean) => void }) {
  return (
    <button type="button" role="switch" aria-checked={on} aria-label={label} disabled={disabled} onClick={() => onChange(!on)}
      className={cn("relative inline-flex h-6 w-11 shrink-0 items-center rounded-full transition focus:outline-none focus-visible:ring-2 focus-visible:ring-brand-500 focus-visible:ring-offset-2", on ? "bg-emerald-500" : "bg-slate-300", disabled && "cursor-not-allowed opacity-50")}>
      <span className={cn("h-5 w-5 rounded-full bg-white shadow transition", on ? "translate-x-[22px]" : "translate-x-0.5")} />
    </button>
  );
}

const FIXED: [string, string][] = [
  ["Consent comes first", "A doctor cannot start a recording for a patient without a valid recording consent. This cannot be switched off."],
  ["A doctor sees their own patients", "Other doctors can read a signed note only after a referral to them is approved."],
  ["Signed notes are locked", "Once a doctor signs, the note cannot be changed. It carries a fingerprint that proves this."],
  ["Administrators never read clinical notes", "Administrators manage people, records and consent. They do not see notes, transcripts or recordings."],
];

function Permissions() {
  const { data, error, reload, setData } = useLoad<PermissionTable>("/api/admin/permissions");
  const [toast, toastNode] = useToast();
  const [busy, setBusy] = useState<string | null>(null);
  const change = async (permission: string, role: string, allowed: boolean) => {
    setBusy(`${permission}:${role}`);
    try {
      setData(await api<PermissionTable>("/api/admin/permissions", { method: "PUT", body: { permission, role, allowed } }));
      toast(`${allowed ? "Allowed" : "Switched off"} for ${role === "doctor" ? "doctors" : "the front desk"}`);
    } catch (e) { toast(e instanceof Error ? e.message : "That did not work."); reload(); }
    finally { setBusy(null); }
  };
  return (
    <>
      {toastNode}
      <Card>
        <CardHead title="Who can do what" hint="Switch a capability on or off for a whole role. The server checks it on every request, so a switched-off capability stops working immediately, even for people who are signed in." />
        {error ? <div className="p-5"><ErrorBox message={error} onRetry={reload} /></div> : !data ? <Spinner /> : (
          <div className="overflow-x-auto">
            <table className="w-full min-w-[640px] text-left text-[13.5px]">
              <thead><tr className={THEAD}><Th>Capability</Th><Th className="text-center">Administrator</Th><Th className="text-center">Doctor</Th><Th className="text-center">Receptionist</Th></tr></thead>
              <tbody className="divide-y divide-hairline">
                {data.items.map((i) => (
                  <tr key={i.key}>
                    <td className="px-5 py-3.5"><p className="font-semibold text-ink">{i.label}</p><p className="text-[12px] text-ink-muted">{i.help}</p></td>
                    <td className="px-3 py-3.5 text-center"><span className="inline-flex items-center gap-1 text-[12px] font-semibold text-ink-muted"><Lock className="h-3.5 w-3.5" aria-hidden />Always</span></td>
                    {(["doctor", "receptionist"] as const).map((r) => (
                      <td key={r} className="px-3 py-3.5 text-center">
                        {i.roles.includes(r) ? <span className="inline-flex"><Switch on={i.values[r]} disabled={busy === `${i.key}:${r}`} label={`${i.label} for ${r === "doctor" ? "doctors" : "receptionists"}`} onChange={(v) => void change(i.key, r, v)} /></span> : <span className="text-slate-300" aria-label="Not applicable">–</span>}
                      </td>
                    ))}
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
      </Card>
      <Card className="mt-6">
        <CardHead title="Rules that always apply" hint="These protect patients and cannot be changed here." />
        <ul className="grid gap-3 px-5 pb-5 md:grid-cols-2">
          {FIXED.map(([t, d]) => <li key={t} className="flex gap-3 rounded-2xl bg-slate-50 p-4 ring-1 ring-inset ring-hairline"><Lock className="mt-0.5 h-4 w-4 shrink-0 text-ink-muted" aria-hidden /><div><p className="text-[13.5px] font-semibold text-ink">{t}</p><p className="mt-0.5 text-[12.5px] leading-relaxed text-ink-muted">{d}</p></div></li>)}
        </ul>
      </Card>
    </>
  );
}

export function UsersPage() {
  const [tab, setTab] = useState<"accounts" | "access">("accounts");
  return (
    <AdminLayout title="User management" crumbs={["User management"]}>
      <Tabs value={tab} onChange={setTab} items={[["accounts", "Accounts"], ["access", "Roles & permissions"]]} />
      {tab === "accounts" ? <Accounts /> : <Permissions />}
    </AdminLayout>
  );
}

