import { useCallback, useEffect, useRef, useState, type ReactNode } from "react";
import { useLocation, useNavigate } from "react-router-dom";
import { AlertTriangle, ChevronLeft, ChevronRight, Contact, Cpu, FileSignature, LayoutDashboard, Send, ScrollText, ShieldAlert, Users, type LucideIcon } from "lucide-react";
import { api } from "../api";
import { useAuth } from "../auth";
import { Badge, Card, cn, Shell, type NavItem, type Tone } from "../../mock/ui";
import type { Attention, ConsentStatus, Staff } from "./types";

const ITEMS: (NavItem & { path: string })[] = [
  { id: "dashboard", label: "Dashboard", icon: LayoutDashboard, path: "/admin" },
  { id: "users", label: "User management", icon: Users, path: "/admin/users" },
  { id: "patients", label: "Patient management", icon: Contact, path: "/admin/patients" },
  { id: "referrals", label: "Referral management", icon: Send, path: "/admin/referrals" },
  { id: "consents", label: "Consent management", icon: FileSignature, path: "/admin/consents" },
  { id: "audit", label: "Audit logs", icon: ScrollText, path: "/admin/audit" },
  { id: "ai", label: "AI monitoring", icon: Cpu, path: "/admin/ai" },
];

/** What needs an administrator, refreshed every minute and whenever the screen changes. */
export function useAttention(key: string) {
  const [data, setData] = useState<Attention | null>(null);
  useEffect(() => {
    let live = true;
    const load = () => api<Attention>("/api/admin/attention").then((d) => live && setData(d)).catch(() => undefined);
    load();
    const t = window.setInterval(load, 60_000);
    return () => { live = false; window.clearInterval(t); };
  }, [key]);
  return data;
}

function AttentionButton({ data }: { data: Attention | null }) {
  const [open, setOpen] = useState(false);
  const ref = useRef<HTMLDivElement>(null);
  const navigate = useNavigate();
  useEffect(() => {
    if (!open) return;
    const away = (e: MouseEvent) => { if (!ref.current?.contains(e.target as Node)) setOpen(false); };
    const esc = (e: KeyboardEvent) => { if (e.key === "Escape") setOpen(false); };
    document.addEventListener("mousedown", away); document.addEventListener("keydown", esc);
    return () => { document.removeEventListener("mousedown", away); document.removeEventListener("keydown", esc); };
  }, [open]);
  const rows: [string, number, string][] = [["Referrals waiting for approval", data?.pending_referrals ?? 0, "/admin/referrals"], ["Patients booked soon without a valid consent", data?.consent_issues ?? 0, "/admin/consents"], ["Locked accounts", data?.locked_accounts ?? 0, "/admin/users"]];
  return (
    <div ref={ref} className="relative">
      <button type="button" onClick={() => setOpen((o) => !o)} aria-label="Needs attention" aria-expanded={open} className="relative grid h-10 w-10 place-items-center rounded-xl bg-white text-ink-soft ring-1 ring-inset ring-hairline transition hover:text-ink">
        <ShieldAlert className="h-[18px] w-[18px]" aria-hidden />
        {!!data?.total && <span className="absolute -right-1 -top-1 grid h-[18px] min-w-[18px] place-items-center rounded-full bg-rose-500 px-1 text-[10.5px] font-bold text-white ring-2 ring-white">{data.total}</span>}
      </button>
      {open && (
        <div role="dialog" aria-label="Needs attention" className="absolute right-0 top-12 z-50 w-[320px] rounded-2xl bg-white p-2 shadow-lift ring-1 ring-hairline">
          <p className="px-3 pb-1 pt-2 text-[11px] font-bold uppercase tracking-[0.14em] text-ink-muted">Needs attention</p>
          {data && data.total === 0 ? <p className="px-3 pb-3 pt-1 text-[13px] text-ink-muted">Nothing is waiting for you.</p> : rows.filter((r) => r[1] > 0).map(([label, n, to]) => (
            <button key={label} type="button" onClick={() => { setOpen(false); navigate(to); }} className="flex w-full items-center gap-3 rounded-xl px-3 py-2.5 text-left text-[13px] font-medium text-ink hover:bg-slate-50">
              <span className="grid h-7 min-w-[28px] place-items-center rounded-lg bg-rose-50 px-1.5 text-[12.5px] font-bold text-rose-700">{n}</span><span className="flex-1">{label}</span><ChevronRight className="h-4 w-4 text-slate-300" aria-hidden />
            </button>
          ))}
        </div>
      )}
    </div>
  );
}

export function AdminLayout({ title, crumbs, children }: { title: string; crumbs: string[]; children: ReactNode }) {
  const { user, logout } = useAuth();
  const navigate = useNavigate();
  const { pathname } = useLocation();
  const attention = useAttention(pathname);
  if (!user) return null;
  const active = [...ITEMS].reverse().find((i) => i.path === "/admin" ? pathname === "/admin" || pathname === "/admin/" : pathname.startsWith(i.path))?.id ?? "dashboard";
  const items = ITEMS.map((i) => i.id === "referrals" && attention?.pending_referrals ? { ...i, badge: String(attention.pending_referrals) } : i.id === "consents" && attention?.consent_issues ? { ...i, badge: String(attention.consent_issues) } : i);
  return (
    <Shell role="Administration" items={items} active={active} title={title} crumbs={crumbs} user={{ name: user.full_name, sub: user.staff_code ? `Admin · ${user.staff_code}` : "Administrator" }} search={false}
      topRight={<AttentionButton data={attention} />} onNav={(id) => navigate(ITEMS.find((i) => i.id === id)!.path)} onSignOut={() => void logout().then(() => navigate("/login", { replace: true }))}>
      {children}
    </Shell>
  );
}

export function useLoad<T>(path: string | null) {
  const [data, setData] = useState<T | null>(null);
  const [error, setError] = useState<string | null>(null);
  const load = useCallback(() => {
    if (path === null) return;
    setError(null);
    api<T>(path).then(setData).catch((e: unknown) => setError(e instanceof Error ? e.message : "Could not load."));
  }, [path]);
  useEffect(load, [load]);
  return { data, error, reload: load, setData };
}

/** The browser's own idea of "today", as the server needs it to count days correctly. */
export function todayQuery(extra = "") {
  const s = new Date(); s.setHours(0, 0, 0, 0);
  const e = new Date(s); e.setDate(e.getDate() + 1);
  return `start=${encodeURIComponent(s.toISOString())}&end=${encodeURIComponent(e.toISOString())}&tz=${-new Date().getTimezoneOffset()}${extra}`;
}

export const CONSENT_LABEL: Record<ConsentStatus, [string, Tone]> = {
  valid: ["Valid", "ok"], expiring: ["Expires soon", "warn"], expired: ["Expired", "bad"], outdated: ["Old wording", "warn"], withdrawn: ["Withdrawn", "bad"], missing: ["Not signed", "bad"],
};
export const ConsentBadge = ({ status }: { status: ConsentStatus }) => <Badge tone={CONSENT_LABEL[status][1]} dot>{CONSENT_LABEL[status][0]}</Badge>;

/** A person with their staff ID, the way the audit log names them. */
export function StaffTag({ s, className }: { s: Staff | null; className?: string }) {
  if (!s) return <span className="text-ink-muted">–</span>;
  return <span className={cn("inline-flex flex-wrap items-baseline gap-x-1.5", className)}><span className="font-semibold text-ink">{s.name}</span>{s.staff_code && <span className="tnum rounded-md bg-slate-100 px-1.5 py-0.5 text-[10.5px] font-bold text-slate-600">{s.staff_code}</span>}</span>;
}

export function Kpi({ icon: Icon, label, value, sub, tone, onClick }: { icon: LucideIcon; label: string; value: number | string; sub?: string; tone: string; onClick?: () => void }) {
  const body = (
    <Card className={cn("h-full p-5", onClick && "transition group-hover:-translate-y-0.5 group-hover:shadow-lift")}>
      <span className={cn("grid h-10 w-10 place-items-center rounded-xl", tone)}><Icon className="h-5 w-5" aria-hidden /></span>
      <p className="tnum mt-4 text-[30px] font-extrabold leading-none text-ink">{value}</p>
      <p className="mt-1.5 text-[12.5px] font-semibold text-ink-soft">{label}</p>
      {sub && <p className="mt-0.5 text-[11.5px] text-ink-muted">{sub}</p>}
    </Card>
  );
  return onClick ? <button type="button" onClick={onClick} className="group text-left">{body}</button> : body;
}

export function Tabs<T extends string>({ value, onChange, items }: { value: T; onChange: (v: T) => void; items: [T, string, number?][] }) {
  return (
    <div className="mb-5 inline-flex flex-wrap gap-1 rounded-xl bg-white p-1 shadow-soft ring-1 ring-hairline" role="tablist">
      {items.map(([id, label, n]) => (
        <button key={id} type="button" role="tab" aria-selected={value === id} onClick={() => onChange(id)} className={cn("inline-flex items-center gap-2 rounded-lg px-4 py-1.5 text-[13px] font-semibold transition", value === id ? "bg-navy-900 text-white" : "text-ink-muted hover:text-ink")}>
          {label}{!!n && <span className={cn("rounded-full px-1.5 text-[11px] font-bold", value === id ? "bg-white/20 text-white" : "bg-rose-50 text-rose-700")}>{n}</span>}
        </button>
      ))}
    </div>
  );
}

export function Pager({ total, offset, size, onChange }: { total: number; offset: number; size: number; onChange: (o: number) => void }) {
  if (total <= size) return null;
  return (
    <div className="flex items-center justify-between border-t border-hairline px-5 py-3 text-[12.5px] text-ink-muted">
      <span className="tnum">{offset + 1}–{Math.min(offset + size, total)} of {total}</span>
      <div className="flex gap-2">
        <button type="button" disabled={offset === 0} onClick={() => onChange(Math.max(0, offset - size))} className="inline-flex h-9 items-center gap-1 rounded-xl bg-white px-3 font-semibold text-ink-soft ring-1 ring-inset ring-hairline disabled:opacity-40"><ChevronLeft className="h-4 w-4" aria-hidden />Previous</button>
        <button type="button" disabled={offset + size >= total} onClick={() => onChange(offset + size)} className="inline-flex h-9 items-center gap-1 rounded-xl bg-white px-3 font-semibold text-ink-soft ring-1 ring-inset ring-hairline disabled:opacity-40">Next<ChevronRight className="h-4 w-4" aria-hidden /></button>
      </div>
    </div>
  );
}

export const Warn = ({ children }: { children: ReactNode }) => <div role="alert" className="flex gap-2 rounded-xl bg-rose-50 px-3.5 py-2.5 text-[13px] text-rose-800 ring-1 ring-rose-200"><AlertTriangle className="mt-0.5 h-4 w-4 shrink-0" aria-hidden /><span>{children}</span></div>;

export const Th = ({ children, className }: { children?: ReactNode; className?: string }) => <th className={cn("px-3 py-3 first:px-5 last:px-5", className)}>{children}</th>;
export const THEAD = "border-y border-hairline bg-slate-50 text-[11px] font-bold uppercase tracking-[0.12em] text-ink-muted";
export const FIELD = "h-10 rounded-xl bg-white px-3 text-[13px] text-ink ring-1 ring-inset ring-slate-300 focus:outline-none focus:ring-2 focus:ring-brand-500";
