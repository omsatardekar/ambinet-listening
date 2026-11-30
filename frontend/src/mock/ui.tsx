import { useEffect, useState, type ReactNode } from "react";
import {
  AudioLines, Bell, ChevronsLeft, ChevronsRight, CalendarDays, Check, ChevronRight, ClipboardList, FileText, LayoutDashboard, LogOut, Mic, MicOff, Search, Settings, ShieldCheck, Sparkles, Users,
  type LucideIcon,
} from "lucide-react";

export const cn = (...c: (string | false | null | undefined)[]) => c.filter(Boolean).join(" ");

/* ---------- brand ---------- */
export function Logo({ dark = false, size = 36, mark = false }: { dark?: boolean; size?: number; mark?: boolean }) {
  return (
    <div className="flex items-center gap-3">
      <span className="relative grid place-items-center rounded-xl bg-gradient-to-br from-brand-400 via-brand-600 to-ai-600 shadow-lg shadow-brand-500/30" style={{ width: size, height: size }}>
        <AudioLines className="text-white" style={{ width: size * 0.52, height: size * 0.52 }} aria-hidden />
      </span>
      <span className={cn("leading-none", mark && "hidden")}>
        <span className={cn("font-display block text-[17px] font-extrabold", dark ? "text-white" : "text-ink")}>Ambient Clinical</span>
        <span className={cn("mt-1 block text-[10px] font-semibold uppercase tracking-[0.18em]", dark ? "text-brand-300" : "text-brand-700")}>Documentation</span>
      </span>
    </div>
  );
}

/* ---------- small atoms ---------- */
const TONES = {
  neutral: "bg-slate-100 text-slate-700 ring-slate-200",
  brand: "bg-brand-50 text-brand-800 ring-brand-200",
  ai: "bg-ai-50 text-ai-700 ring-ai-200",
  ok: "bg-emerald-50 text-emerald-700 ring-emerald-200",
  warn: "bg-amber-50 text-amber-800 ring-amber-200",
  bad: "bg-rose-50 text-rose-700 ring-rose-200",
  info: "bg-sky-50 text-sky-700 ring-sky-200",
} as const;
export type Tone = keyof typeof TONES;

export function Badge({ tone = "neutral", dot = false, children }: { tone?: Tone; dot?: boolean; children: ReactNode }) {
  const dotColor = { neutral: "bg-slate-400", brand: "bg-brand-500", ai: "bg-ai-500", ok: "bg-emerald-500", warn: "bg-amber-500", bad: "bg-rose-500", info: "bg-sky-500" }[tone];
  return (
    <span className={cn("inline-flex items-center gap-1.5 whitespace-nowrap rounded-full px-2.5 py-1 text-[11.5px] font-semibold ring-1 ring-inset", TONES[tone])}>
      {dot && <span className={cn("h-1.5 w-1.5 rounded-full", dotColor)} />}
      {children}
    </span>
  );
}

const AVATAR = ["from-sky-400 to-indigo-500", "from-emerald-400 to-teal-600", "from-fuchsia-400 to-violet-600", "from-amber-400 to-orange-500", "from-rose-400 to-pink-600", "from-cyan-400 to-blue-600"];
export function Avatar({ name, size = 36, ring = false }: { name: string; size?: number; ring?: boolean }) {
  const initials = name.split(" ").filter(Boolean).slice(0, 2).map((w) => w[0]).join("").toUpperCase();
  const tone = AVATAR[[...name].reduce((a, c) => a + c.charCodeAt(0), 0) % AVATAR.length];
  return (
    <span className={cn("grid shrink-0 place-items-center rounded-full bg-gradient-to-br font-bold text-white", tone, ring && "ring-2 ring-white")} style={{ width: size, height: size, fontSize: size * 0.36 }} aria-hidden>
      {initials}
    </span>
  );
}

export function Card({ className = "", id, children }: { className?: string; id?: string; children: ReactNode }) {
  return <section id={id} className={cn("rounded-2xl bg-white shadow-soft ring-1 ring-hairline", className)}>{children}</section>;
}

export function CardHead({ title, hint, right }: { title: string; hint?: string; right?: ReactNode }) {
  return (
    <header className="flex items-start justify-between gap-3 px-5 pb-3 pt-5">
      <div>
        <h3 className="text-[15px] font-bold text-ink">{title}</h3>
        {hint && <p className="mt-0.5 text-[12.5px] text-ink-muted">{hint}</p>}
      </div>
      {right}
    </header>
  );
}

export function Btn({ children, variant = "primary", icon: Icon, className = "", onClick, disabled }: { children: ReactNode; variant?: "primary" | "ghost" | "soft" | "dark"; icon?: LucideIcon; className?: string; onClick?: () => void; disabled?: boolean }) {
  const v = {
    primary: "bg-gradient-to-b from-brand-500 to-brand-700 text-white shadow-md shadow-brand-600/25 hover:from-brand-400 hover:to-brand-600",
    soft: "bg-brand-50 text-brand-800 ring-1 ring-inset ring-brand-200 hover:bg-brand-100",
    ghost: "bg-white text-ink-soft ring-1 ring-inset ring-hairline hover:bg-slate-50",
    dark: "bg-navy-900 text-white hover:bg-navy-800",
  }[variant];
  return (
    <button type="button" onClick={onClick} disabled={disabled} className={cn("inline-flex h-10 items-center justify-center gap-2 rounded-xl px-4 text-[13.5px] font-semibold transition active:scale-[0.98] disabled:opacity-60", v, className)}>
      {Icon && <Icon className="h-4 w-4" aria-hidden />}
      {children}
    </button>
  );
}

export function Field({ label, value, hint, mono = false, wide = false }: { label: string; value: string; hint?: string; mono?: boolean; wide?: boolean }) {
  return (
    <label className={cn("block", wide && "sm:col-span-2")}>
      <span className="mb-1.5 block text-[12px] font-semibold text-ink-soft">{label}</span>
      <span className={cn("flex h-11 items-center rounded-xl bg-white px-3.5 text-[14px] text-ink ring-1 ring-inset ring-slate-200 transition focus-within:ring-2 focus-within:ring-brand-500", mono && "tnum")}>{value}</span>
      {hint && <span className="mt-1 block text-[11.5px] text-ink-muted">{hint}</span>}
    </label>
  );
}

/* ---------- ambient status: read-only, the doctor controls everything by voice ---------- */
export type AmbientState = "listening" | "verified" | "recording" | "processing" | "off";

export function Waveform({ active, bars = 28, tone = "brand", height = 28 }: { active: boolean; bars?: number; tone?: "brand" | "rec" | "ai"; height?: number }) {
  const color = { brand: "bg-brand-500", rec: "bg-rose-500", ai: "bg-ai-500" }[tone];
  return (
    <div className="flex items-center gap-[3px]" style={{ height }} aria-hidden>
      {Array.from({ length: bars }, (_, i) => (
        <span key={i} className={cn("w-[3px] origin-center rounded-full", color, active && "animate-bar")}
          style={{ height: `${28 + ((i * 37) % 62)}%`, animationDelay: `${(i % 9) * 0.11}s`, opacity: active ? 1 : 0.35 }} />
      ))}
    </div>
  );
}

export function useElapsed(running: boolean) {
  const [s, setS] = useState(252);
  useEffect(() => {
    if (!running) return;
    const t = window.setInterval(() => setS((x) => x + 1), 1000);
    return () => window.clearInterval(t);
  }, [running]);
  return `${String(Math.floor(s / 60)).padStart(2, "0")}:${String(s % 60).padStart(2, "0")}`;
}

/** `label` and `sub` replace the sample wording when the real voice assistant reports its own status. */
export function AmbientDock({ state, doctor = "Dr. Maya Patel", label, sub }: { state: AmbientState; doctor?: string; label?: string; sub?: string }) {
  const clock = useElapsed(state === "recording");
  const meta = {
    listening: { icon: Mic, label: "Listening for “Hey Asha”", sub: "Hands-free · voice lock on", ring: "ring-brand-200 bg-white", tone: "brand" as const },
    verified: { icon: ShieldCheck, label: "Voice verified", sub: doctor, ring: "ring-emerald-200 bg-emerald-50/60", tone: "brand" as const },
    recording: { icon: Mic, label: label ?? `Recording · ${clock}`, sub: "Say “Hey Asha, stop recording” to finish", ring: "ring-rose-200 bg-rose-50/70", tone: "rec" as const },
    processing: { icon: Sparkles, label: "Preparing the note", sub: "Transcript and structure in progress", ring: "ring-ai-200 bg-ai-50/70", tone: "ai" as const },
    off: { icon: MicOff, label: "Voice assistant is off", sub: "Open a patient's visit to listen", ring: "ring-amber-200 bg-amber-50/70", tone: "brand" as const },
  }[state];
  if (label) meta.label = label;
  if (sub) meta.sub = sub;
  const Icon = meta.icon;
  return (
    <div className={cn("flex items-center gap-3 rounded-2xl py-1.5 pl-1.5 pr-4 shadow-soft ring-1", meta.ring)} role="status" aria-live="polite">
      <span className={cn("grid h-10 w-10 place-items-center rounded-xl text-white", state === "recording" ? "rec-pulse bg-rose-500" : state === "processing" ? "bg-ai-600" : state === "verified" ? "bg-emerald-500" : "bg-brand-600")}>
        <Icon className="h-[18px] w-[18px]" aria-hidden />
      </span>
      <span className="hidden min-w-0 sm:block">
        <span className="block text-[13px] font-bold leading-tight text-ink">{meta.label}</span>
        <span className="block truncate text-[11.5px] leading-tight text-ink-muted">{meta.sub}</span>
      </span>
      <span className="hidden md:block"><Waveform active={state !== "verified" && state !== "off"} bars={14} tone={meta.tone} height={22} /></span>
    </div>
  );
}

/* ---------- app shell ---------- */
export type NavItem = { id: string; label: string; icon: LucideIcon; badge?: string; live?: boolean };

export const NAV: Record<"doctor" | "front" | "admin", NavItem[]> = {
  doctor: [
    { id: "today", label: "Today", icon: LayoutDashboard },
    { id: "patients", label: "My patients", icon: Users },
    { id: "sign", label: "Notes to sign", icon: FileText, badge: "3" },
    { id: "schedule", label: "Schedule", icon: CalendarDays },
  ],
  front: [
    { id: "desk", label: "Front desk", icon: LayoutDashboard },
    { id: "register", label: "Register patient", icon: ClipboardList },
    { id: "patients", label: "Patients", icon: Users },
    { id: "schedule", label: "Schedule", icon: CalendarDays },
  ],
  admin: [
    { id: "users", label: "Users", icon: Users },
    { id: "roles", label: "Roles & access", icon: ShieldCheck },
    { id: "activity", label: "Activity log", icon: ClipboardList },
    { id: "settings", label: "Settings", icon: Settings },
  ],
};

export function Shell({ role, items, active, title, crumbs, user, ambient, ambientLabel, ambientSub, onSignOut, onNav, search = true, searchNode, topRight, children }: {
  role: string; items: NavItem[]; active: string; title: string; crumbs?: string[]; user: { name: string; sub: string }; ambient?: AmbientState; ambientLabel?: string; ambientSub?: string; onSignOut?: () => void; onNav?: (id: string) => void; search?: boolean; searchNode?: ReactNode; topRight?: ReactNode; children: ReactNode;
}) {
  const [collapsed, setCollapsed] = useState(() => { try { return localStorage.getItem("menuCollapsed") === "1"; } catch { return false; } });
  const fold = (next: boolean) => { try { localStorage.setItem("menuCollapsed", next ? "1" : "0"); } catch { /* remembered only when the browser allows */ } return next; };
  const toggle = () => setCollapsed((c) => fold(!c));
  useEffect(() => {                                                       // "close menu" / "open menu" by voice
    const on = (e: Event) => setCollapsed(fold(Boolean((e as CustomEvent<{ collapsed: boolean }>).detail?.collapsed)));
    window.addEventListener("asha-menu", on);
    return () => window.removeEventListener("asha-menu", on);
  }, []);
  return (
    <div className="flex min-h-screen">
      <aside className={cn("sticky top-0 hidden h-screen shrink-0 flex-col bg-navy-900 py-5 text-slate-300 transition-[width] duration-200 lg:flex", collapsed ? "w-[76px] px-3" : "w-[252px] px-4")}>
        <div className={collapsed ? "grid place-items-center" : "px-2"}>{collapsed ? <Logo dark mark /> : <Logo dark />}</div>
        {!collapsed && <p className="mb-2 mt-8 px-3 text-[10.5px] font-bold uppercase tracking-[0.16em] text-slate-500">{role}</p>}
        <nav className={cn("space-y-1", collapsed && "mt-8")} aria-label="Main">
          {items.map((it) => {
            const on = it.id === active;
            const Icon = it.icon;
            return (
              <a key={it.id} href="#" onClick={(e) => { e.preventDefault(); onNav?.(it.id); }} aria-current={on ? "page" : undefined} title={collapsed ? it.label : undefined} aria-label={it.label}
                className={cn("group relative flex items-center rounded-xl text-[13.5px] font-medium transition", collapsed ? "h-11 justify-center" : "gap-3 px-3 py-2.5", on ? "bg-white/10 text-white" : "hover:bg-white/5 hover:text-white")}>
                {on && <span className={cn("absolute top-2 h-6 w-1 rounded-r-full bg-brand-400", collapsed ? "-left-3" : "-left-4")} />}
                <Icon className={cn("h-[18px] w-[18px] shrink-0", on ? "text-brand-300" : "text-slate-500 group-hover:text-slate-300")} aria-hidden />
                {!collapsed && it.label}
                {!collapsed && it.badge && <span className="ml-auto rounded-full bg-brand-500 px-2 py-0.5 text-[10.5px] font-bold text-white">{it.badge}</span>}
                {!collapsed && it.live && !it.badge && <span className="ml-auto h-2 w-2 rounded-full bg-rose-400 rec-pulse" aria-label="live" />}
                {collapsed && (it.badge || it.live) && <span className={cn("absolute right-1.5 top-1.5 h-2.5 w-2.5 rounded-full ring-2 ring-navy-900", it.live ? "bg-rose-400" : "bg-brand-400")} />}
              </a>
            );
          })}
        </nav>
        <div className="mt-auto space-y-3">
          {!collapsed && (
            <div className="rounded-2xl bg-white/[0.06] p-3.5 ring-1 ring-white/10">
              <div className="flex items-center gap-2 text-[12px] font-semibold text-white"><ShieldCheck className="h-4 w-4 text-emerald-400" aria-hidden /> Secure session</div>
              <p className="mt-1 text-[11.5px] leading-snug text-slate-400">Activity is logged. Sessions end after 15 minutes of inactivity.</p>
            </div>
          )}
          <button type="button" onClick={toggle} aria-label={collapsed ? "Expand the menu" : "Collapse the menu"} title={collapsed ? "Expand the menu" : "Collapse the menu"}
            className={cn("flex h-10 items-center rounded-xl text-[12.5px] font-medium text-slate-400 transition hover:bg-white/5 hover:text-white", collapsed ? "w-full justify-center" : "w-full gap-3 px-3")}>
            {collapsed ? <ChevronsRight className="h-[18px] w-[18px]" aria-hidden /> : <><ChevronsLeft className="h-[18px] w-[18px]" aria-hidden />Collapse menu</>}
          </button>
          <div className={cn("flex items-center rounded-2xl py-1.5", collapsed ? "flex-col gap-2" : "gap-3 px-2")}>
            <Avatar name={user.name} size={collapsed ? 36 : 38} ring />
            {!collapsed && <div className="min-w-0 flex-1"><p className="truncate text-[13px] font-semibold text-white">{user.name}</p><p className="truncate text-[11.5px] text-slate-400">{user.sub}</p></div>}
            <button type="button" onClick={onSignOut} className="rounded-lg p-1.5 text-slate-500 transition hover:bg-white/10 hover:text-white" aria-label="Sign out" title="Sign out"><LogOut className="h-4 w-4" aria-hidden /></button>
          </div>
        </div>
      </aside>
      <div className="min-w-0 flex-1">
        <header className="sticky top-0 z-20 flex h-[72px] items-center gap-4 border-b border-hairline bg-canvas/85 px-5 backdrop-blur-xl lg:px-8">
          <div className="min-w-0">
            {crumbs && <p className="flex items-center gap-1 text-[11.5px] font-medium text-ink-muted">{crumbs.map((c, i) => <span key={c} className="flex items-center gap-1">{i > 0 && <ChevronRight className="h-3 w-3" aria-hidden />}{c}</span>)}</p>}
            <h1 className="truncate text-[20px] font-extrabold text-ink">{title}</h1>
          </div>
          <div className="ml-auto flex items-center gap-3">
            {searchNode}
            {search && <label className="hidden h-10 w-[280px] items-center gap-2 rounded-xl bg-white px-3 text-[13px] text-ink-muted ring-1 ring-inset ring-hairline xl:flex">
              <Search className="h-4 w-4" aria-hidden /> Search patients, notes…<kbd className="ml-auto rounded-md bg-slate-100 px-1.5 py-0.5 text-[10.5px] font-semibold text-slate-500">Ctrl K</kbd>
            </label>}
            {ambient && <AmbientDock state={ambient} label={ambientLabel} sub={ambientSub} />}
            {topRight ?? (            <button type="button" className="relative grid h-10 w-10 place-items-center rounded-xl bg-white text-ink-soft ring-1 ring-inset ring-hairline" aria-label="Notifications">
                <Bell className="h-[18px] w-[18px]" aria-hidden /><span className="absolute right-2.5 top-2.5 h-2 w-2 rounded-full bg-rose-500 ring-2 ring-white" />
              </button>)}
          </div>
        </header>
        <main className="px-5 pb-16 pt-6 lg:px-8">{children}</main>
      </div>
    </div>
  );
}

export const CheckRow = ({ children }: { children: ReactNode }) => (
  <li className="flex items-start gap-2.5 text-[13.5px] text-ink-soft"><span className="mt-0.5 grid h-5 w-5 shrink-0 place-items-center rounded-full bg-emerald-100 text-emerald-700"><Check className="h-3 w-3" aria-hidden /></span>{children}</li>
);
