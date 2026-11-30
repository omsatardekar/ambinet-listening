import { createContext, useCallback, useContext, useEffect, useMemo, useRef, useState, type ReactNode } from "react";
import { Outlet, useLocation, useNavigate } from "react-router-dom";
import { AudioLines, BarChart3, FileText, History, LayoutDashboard, ListChecks, Mic, Search, Send, Stethoscope, Users, X } from "lucide-react";
import VoiceAssistant, { speak, type Recording, type VoiceIntent, type VoiceStatus } from "../../VoiceAssistant";
import { api } from "../api";
import { useAuth } from "../auth";
import { useToast } from "../components";
import { Avatar, Shell, type AmbientState, type NavItem } from "../../mock/ui";
import type { Chart, Dashboard, EncounterBrief, MyPatient, Today } from "./types";
import { dayRange, fmtTime, localDateKey } from "../lib";
import { scrollPage, startAutoScroll, stopAutoScroll } from "./pageScroll";

const ITEMS: (NavItem & { path: string })[] = [
  { id: "dashboard", label: "Dashboard", icon: LayoutDashboard, path: "/doctor" },
  { id: "patients", label: "Patients", icon: Users, path: "/doctor/patients" },
  { id: "active", label: "Active encounter", icon: Stethoscope, path: "/doctor/active" },
  { id: "notes", label: "Notes to sign", icon: FileText, path: "/doctor/notes" },
  { id: "history", label: "Encounter history", icon: History, path: "/doctor/history" },
  { id: "referrals", label: "Referrals", icon: Send, path: "/doctor/referrals" },
  { id: "tasks", label: "Tasks", icon: ListChecks, path: "/doctor/tasks" },
  { id: "analytics", label: "Analytics", icon: BarChart3, path: "/doctor/analytics" },
];

type Meta = { title: string; crumbs: string[]; active?: string; ambient?: AmbientState };
type Frame = { setMeta: (m: Meta) => void; voice: VoiceStatus; clip: Recording | null; clearClip: () => void; say: (text: string) => void; setContextPatient: (id: string | null) => void };
const FrameCtx = createContext<Frame | null>(null);
export const useFrame = (): Frame => { const f = useContext(FrameCtx); if (!f) throw new Error("outside the doctor frame"); return f; };

/** Spoken commands that act on the screen in front of the doctor (switch tab, apply a correction, confirm a form). The page that owns the thing listens. */
export type AshaUi = { do: "tab" | "suggestions" | "apply" | "skip" | "apply_all" | "confirm" | "cancel"; tab?: "note" | "summary" | "transcript"; n?: number };
export function useAshaUi(handler: (d: AshaUi) => void) {
  const ref = useRef(handler);
  ref.current = handler;
  useEffect(() => {
    const on = (e: Event) => ref.current((e as CustomEvent<AshaUi>).detail);
    window.addEventListener("asha-ui", on);
    return () => window.removeEventListener("asha-ui", on);
  }, []);
}

/** Tell the voice assistant which patient is open, so "create a referral" needs no name. */
export function useContextPatient(id: string | null | undefined) {
  const { setContextPatient } = useFrame();
  useEffect(() => { setContextPatient(id ?? null); return () => setContextPatient(null); }, [id]); // eslint-disable-line react-hooks/exhaustive-deps
}

/** Each page says what its title and breadcrumb are; the frame (menu, voice, search) stays mounted while the doctor moves around. */
export function DoctorLayout({ title, crumbs, active, ambient, children }: { title: string; crumbs: string[]; active?: string; ambient?: AmbientState; children: ReactNode }) {
  const { setMeta } = useFrame();
  const key = crumbs.join("|");
  useEffect(() => { setMeta({ title, crumbs: key.split("|"), active, ambient }); }, [title, key, active, ambient]); // eslint-disable-line react-hooks/exhaustive-deps
  return <>{children}</>;
}

type Counts = { review: number; active: number; referrals: number; tasks: number };
/** The small numbers next to the menu entries. */
function useCounts(): Counts {
  const [n, setN] = useState<Counts>({ review: 0, active: 0, referrals: 0, tasks: 0 });
  const { pathname } = useLocation();
  useEffect(() => {
    let live = true;
    const load = () => api<Counts>("/api/doctor/counts").then((r) => live && setN(r)).catch(() => undefined);
    void load();
    const t = window.setInterval(load, 30000);
    return () => { live = false; window.clearInterval(t); };
  }, [pathname]);
  return n;
}

const COMMANDS: { title: string; items: string[] }[] = [
  { title: "Record", items: ["start recording", "stop recording", "cancel recording", "play recording", "delete recording"] },
  { title: "Hands-free", items: ["Hey Asha, start listening", "stop listening"] },
  { title: "Move around", items: ["show appointments", "show my patients", "show notes", "show referrals", "show tasks", "show history", "show analytics", "show active encounter", "go back", "close menu", "open menu"] },
  { title: "Patients and visits", items: ["next patient", "open patient number two", "show summary of Raman", "open Raman", "start visit with Raman"] },
  { title: "A patient's visits", items: ["open encounter history of Raman", "show latest encounter of Raman", "show encounter of Raman on 30 November", "show latest encounter of patient one zero zero zero zero three"] },
  { title: "Inside a visit", items: ["show transcript", "show summary", "show SOAP note", "open suggested corrections", "apply suggestion one", "skip suggestion two", "apply all corrections"] },
  { title: "Scroll", items: ["scroll down", "scroll up", "keep scrolling", "stop scrolling", "scroll to the top", "scroll to the bottom"] },
  { title: "Ask Asha", items: ["who is waiting", "how many patients are left", "read my queue", "what is the next appointment"] },
  { title: "Create", items: ["create a referral for Raman", "create a referral (patient open)", "add a task", "add a task for Raman", "confirm", "cancel"] },
];

/** What the doctor can say, always one click away. */
function VoiceHelp() {
  const [open, setOpen] = useState(false);
  const box = useRef<HTMLDivElement>(null);
  useEffect(() => {
    if (!open) return;
    const away = (e: MouseEvent) => { if (box.current && !box.current.contains(e.target as Node)) setOpen(false); };
    const esc = (e: KeyboardEvent) => { if (e.key === "Escape") setOpen(false); };
    document.addEventListener("mousedown", away);
    document.addEventListener("keydown", esc);
    return () => { document.removeEventListener("mousedown", away); document.removeEventListener("keydown", esc); };
  }, [open]);
  return (
    <div ref={box} className="relative">
      <button type="button" onClick={() => setOpen((o) => !o)} aria-expanded={open} aria-label="What can I say?" title="What can I say?"
        className="relative grid h-10 w-10 place-items-center rounded-xl bg-white text-brand-700 ring-1 ring-inset ring-hairline transition hover:bg-brand-50"><AudioLines className="h-[18px] w-[18px]" aria-hidden /></button>
      {open && (
        <div role="dialog" aria-label="Voice commands" className="absolute right-0 top-12 z-40 max-h-[calc(100vh-110px)] w-[min(440px,calc(100vw-32px))] overflow-y-auto rounded-2xl bg-white p-5 shadow-lift ring-1 ring-hairline">
          <div className="flex items-start gap-3">
            <span className="grid h-10 w-10 shrink-0 place-items-center rounded-xl bg-gradient-to-br from-brand-500 to-ai-600 text-white"><Mic className="h-5 w-5" aria-hidden /></span>
            <div className="min-w-0 flex-1"><p className="text-[15px] font-extrabold text-ink">Talk to Asha</p><p className="text-[12.5px] leading-relaxed text-ink-muted">Say <strong className="font-semibold text-ink">“Hey Asha”</strong>, wait for her to answer, then say the command. Or say both in one breath.</p></div>
            <button type="button" onClick={() => setOpen(false)} aria-label="Close" className="grid h-8 w-8 place-items-center rounded-lg text-ink-muted hover:bg-slate-100"><X className="h-4 w-4" aria-hidden /></button>
          </div>
          <div className="mt-4 space-y-4">
            {COMMANDS.map((g) => (
              <div key={g.title}>
                <p className="mb-1.5 text-[11px] font-bold uppercase tracking-[0.14em] text-ink-faint">{g.title}</p>
                <div className="flex flex-wrap gap-1.5">{g.items.map((c) => <span key={c} className="rounded-full bg-slate-100 px-2.5 py-1 text-[12.5px] font-medium text-ink-soft">“{c}”</span>)}</div>
              </div>
            ))}
          </div>
          <p className="mt-4 rounded-xl bg-slate-50 px-3 py-2.5 text-[12px] leading-relaxed text-ink-muted">Patients are named by first or last name, or by their ID said digit by digit. If two patients share a name, Asha asks which one. When she asks a question you can also tap or type the answer. After “Hey Asha, start listening” you can give one command after another without saying “Hey Asha”; she pauses while you record, and switches off after two quiet minutes or when you say “stop listening”.</p>
        </div>
      )}
    </div>
  );
}

/** Find a patient from anywhere (Ctrl K), by name or patient ID. */
function QuickFind() {
  const navigate = useNavigate();
  const input = useRef<HTMLInputElement>(null);
  const [q, setQ] = useState("");
  const [rows, setRows] = useState<MyPatient[]>([]);
  const [open, setOpen] = useState(false);
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => { if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === "k") { e.preventDefault(); input.current?.focus(); } };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, []);
  useEffect(() => {
    if (!q.trim()) { setRows([]); return; }
    const t = window.setTimeout(() => api<MyPatient[]>(`/api/doctor/patients?q=${encodeURIComponent(q)}&limit=6`).then(setRows).catch(() => setRows([])), 160);
    return () => window.clearTimeout(t);
  }, [q]);
  const pick = (p: MyPatient) => { setQ(""); setOpen(false); input.current?.blur(); navigate(`/doctor/patients/${p.id}`); };
  return (
    <div className="relative hidden xl:block">
      <label className="flex h-10 w-[300px] items-center gap-2 rounded-xl bg-white px-3 text-[13px] ring-1 ring-inset ring-hairline focus-within:ring-2 focus-within:ring-brand-500">
        <Search className="h-4 w-4 text-ink-muted" aria-hidden />
        <input ref={input} value={q} onChange={(e) => { setQ(e.target.value); setOpen(true); }} onFocus={() => setOpen(true)} onBlur={() => window.setTimeout(() => setOpen(false), 150)}
          onKeyDown={(e) => { if (e.key === "Enter" && rows[0]) pick(rows[0]); if (e.key === "Escape") { setQ(""); input.current?.blur(); } }}
          placeholder="Find a patient by name or ID" aria-label="Find a patient" className="h-full flex-1 bg-transparent text-ink placeholder:text-ink-muted focus:outline-none" />
        <kbd className="rounded-md bg-slate-100 px-1.5 py-0.5 text-[10.5px] font-semibold text-slate-500">Ctrl K</kbd>
      </label>
      {open && q.trim() && (
        <ul role="listbox" className="absolute right-0 top-12 z-40 w-[360px] overflow-hidden rounded-2xl bg-white p-1.5 shadow-lift ring-1 ring-hairline">
          {rows.length === 0 ? <li className="px-3 py-3 text-[13px] text-ink-muted">No patient on your list matches.</li> : rows.map((p) => (
            <li key={p.id}><button type="button" role="option" aria-selected={false} onMouseDown={(e) => e.preventDefault()} onClick={() => pick(p)} className="flex w-full items-center gap-3 rounded-xl px-2.5 py-2 text-left hover:bg-slate-50">
              <Avatar name={p.name} size={32} /><span className="min-w-0 flex-1"><span className="block truncate text-[13.5px] font-semibold text-ink">{p.name}</span><span className="tnum block text-[11.5px] text-ink-muted">{p.mrn} · {p.age} y</span></span></button></li>
          ))}
        </ul>
      )}
    </div>
  );
}

/** The doctor's workspace: menu, patient search and the voice assistant, which stays on while the doctor moves between screens. */
export function DoctorFrame() {
  const { user, logout } = useAuth();
  const navigate = useNavigate();
  const { pathname } = useLocation();
  const counts = useCounts();
  const [toast, toastNode] = useToast();
  const [meta, setMeta] = useState<Meta>({ title: "", crumbs: [] });
  const [voice, setVoice] = useState<VoiceStatus>({ good: false, label: "Starting voice" });
  const [clip, setClip] = useState<Recording | null>(null);
  const [online, setOnline] = useState(false);
  const setContextPatient = useCallback((id: string | null) => { void fetch("/api/wake/context", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ patient_id: id }) }).catch(() => undefined); }, []);

  useEffect(() => {
    let live = true;
    const check = () => fetch("/api/health").then((r) => live && setOnline(r.ok)).catch(() => live && setOnline(false));
    void check();
    const t = window.setInterval(check, 30000);
    return () => { live = false; window.clearInterval(t); };
  }, []);

  // the assistant needs the names and numbers of this doctor's patients to recognise them
  useEffect(() => {
    const send = () => { void api("/api/doctor/voice/directory", { method: "POST", body: {} }).catch(() => undefined); };
    send();
    const t = window.setInterval(send, 120000);
    return () => window.clearInterval(t);
  }, []);

  const say = useCallback((text: string) => { toast(text); speak(text); }, [toast]);

  const openPatient = useCallback(async (id: string, view: string, label: string, extra?: { visitId?: string; when?: string }) => {
    if (view === "visit" && extra?.visitId) {                        // "show encounter of Raman on 30 November": that visit, with its date said back
      say(`Showing the visit of ${label}${extra.when ? ` on ${extra.when}` : ""}`);
      navigate(`/doctor/visit/${extra.visitId}`);
      return;
    }
    if (view === "latest") {                                          // "show latest encounter of Raman": the newest visit, open or signed
      try {
        const chart = await api<Chart>(`/api/doctor/patients/${id}`);
        const newest = [chart.open_encounter, ...chart.history].filter((v): v is NonNullable<typeof v> => Boolean(v)).sort((a, b) => b.started_at.localeCompare(a.started_at))[0];
        if (newest) {
          const day = new Date(newest.started_at.endsWith("Z") ? newest.started_at : `${newest.started_at}Z`);
          say(`Showing the latest visit of ${label}, ${day.toLocaleDateString(undefined, { day: "numeric", month: "long" })}`);
          navigate(`/doctor/visit/${newest.id}`);
          return;
        }
        say(`${label} has no visits yet`);
      } catch { /* the chart page shows the problem */ }
      navigate(`/doctor/patients/${id}`);
      return;
    }
    if (view === "start_visit") {
      try { const e = await api<{ id: string }>("/api/doctor/encounters", { body: { patient_id: id } }); say(`Visit opened for ${label}`); navigate(`/doctor/visit/${e.id}`); }
      catch (err) { say(err instanceof Error ? err.message : "The visit could not be opened."); }
      return;
    }
    if (view === "summary") {
      try {
        const chart = await api<Chart>(`/api/doctor/patients/${id}`);
        const last = chart.history.find((h) => h.has_note) ?? chart.history[0];
        if (last) { say(`Showing the latest note of ${label}`); navigate(`/doctor/visit/${last.id}`); return; }
        say(`${label} has no signed visit yet`);
      } catch { /* the chart page shows the problem */ }
    } else say(`Opening ${label}`);
    navigate(`/doctor/patients/${id}${view === "history" ? "#history" : ""}`);
  }, [navigate, say]);

  /** Questions Asha answers aloud, worked out from the doctor's own day. */
  const answer = useCallback(async (what: "waiting" | "left" | "queue" | "next") => {
    const { start, end } = dayRange(localDateKey(new Date()));
    try {
      const d = await api<Dashboard>(`/api/doctor/dashboard?start=${encodeURIComponent(start)}&end=${encodeURIComponent(end)}`);
      const first = (n: string) => n.split(" ")[0];
      const q = d.queue;
      const waiting = q.filter((x) => x.status === "checked_in");
      if (what === "waiting") {
        say(waiting.length === 0 ? "Nobody is waiting right now." : `${waiting.length === 1 ? "One patient is" : `${d.kpis.waiting} patients are`} waiting: ${waiting.map((w) => `${w.patient.name}${w.wait_min ? `, ${w.wait_min} minutes` : ""}`).join("; ")}.`);
      } else if (what === "left") {
        const left = d.kpis.appointments - d.kpis.completed;
        say(left === 0 ? "You have seen everyone for today." : `You have ${left} patient${left === 1 ? "" : "s"} left today, ${d.kpis.waiting} of them waiting.`);
      } else if (what === "queue") {
        if (q.length === 0) { say("Your queue is empty."); return; }
        const parts = q.map((x, i) => `${i === 0 ? (x.status === "in_room" ? "Now seeing" : "Next") : "Then"} ${first(x.patient.name)} ${x.patient.name.split(" ").slice(1).join(" ")}`);
        say(`${parts.join(". ")}.${d.queue_more ? ` And ${d.queue_more} more later.` : ""}`);
      } else {
        const next = q.find((x) => x.status !== "in_room") ?? q[0];
        if (!next) { say("You have no more appointments today."); return; }
        say(`${q[0].status === "in_room" && next !== q[0] ? `${q[0].patient.name} is with you now. ` : ""}Your next appointment is ${next.patient.name} at ${fmtTime(next.scheduled_at)}${next.reason ? `, for ${next.reason.toLowerCase()}` : ""}.`);
      }
    } catch { say("I could not read your day."); }
  }, [say]);

  useEffect(() => { stopAutoScroll(); return stopAutoScroll; }, [pathname]);       // a steady scroll belongs to the page it was started on

  const onIntent = useCallback(async (i: VoiceIntent) => {
    if (i.action !== "scroll") stopAutoScroll();                                   // any other command ends a steady scroll
    if (i.action === "go") {
      const to: Record<string, string> = { appointments: "/doctor/appointments", today: "/doctor", patients: "/doctor/patients", notes: "/doctor/notes", referrals: "/doctor/referrals", tasks: "/doctor/tasks", history: "/doctor/history", analytics: "/doctor/analytics", active: "/doctor/active" };
      const names: Record<string, string> = { today: "your day", notes: "notes to sign", patients: "your patients", appointments: "your appointments", referrals: "your referrals", tasks: "your tasks", history: "encounter history", analytics: "your analytics", active: "the active encounter" };
      if (i.target === "back") navigate(-1);
      else if (i.target !== "stay") { say(`Showing ${names[i.target]}`); navigate(to[i.target]); }
    } else if (i.action === "patient") {
      await openPatient(i.patient_id, i.view, i.label, { visitId: i.visit_id, when: i.when });
    } else if (i.action === "ui") {
      window.dispatchEvent(new CustomEvent<AshaUi>("asha-ui", { detail: { do: i.do, tab: i.tab, n: i.n } }));
    } else if (i.action === "ask") {
      await answer(i.what);
    } else if (i.action === "say") {
      say(i.text);
    } else if (i.action === "referral_draft") {
      say(`Referral to ${i.specialty ?? "a specialist"} for ${i.label}. Check it, then say confirm.`);
      const q = new URLSearchParams({ new: i.patient_id, urgency: i.urgency, reason: i.reason });
      if (i.specialty) q.set("specialty", i.specialty);
      navigate(`/doctor/referrals?${q.toString()}`);
    } else if (i.action === "task_draft") {
      say("New task. Check it, then say confirm.");
      const q = new URLSearchParams({ new: "1", title: i.title });
      if (i.patient_id && i.label) { q.set("patient", i.patient_id); q.set("pname", i.label); }
      navigate(`/doctor/tasks?${q.toString()}`);
    } else if (i.action === "menu") {
      window.dispatchEvent(new CustomEvent("asha-menu", { detail: { collapsed: i.do === "close" } }));          // the menu on the left listens (mock/ui.tsx, Shell)
    } else if (i.action === "scroll") {
      if (i.do === "keep") {
        startAutoScroll((why) => { if (why === "end") toast("End of the page"); });
        toast("Scrolling slowly. Say “stop scrolling” or touch the page to stop.");
      } else if (i.do === "stop") stopAutoScroll();
      else scrollPage(i.do);
    } else if (i.action === "recording") {
      return;                                          // "play / delete recording" are carried out by the voice assistant itself
    } else {
      const { start, end } = dayRange(localDateKey(new Date()));
      try {
        const day = await api<Today>(`/api/doctor/today?start=${encodeURIComponent(start)}&end=${encodeURIComponent(end)}`);
        const open = day.appointments.filter((a) => a.status !== "completed");
        const target = i.action === "next_patient" ? open.find((a) => a.status === "in_room" || a.status === "checked_in") : day.appointments[i.position - 1];
        if (!target) { say(i.action === "next_patient" ? "No one is waiting right now" : "There is no patient in that position"); return; }
        await openPatient(target.patient.id, i.action === "next_patient" || target.status === "checked_in" || target.status === "in_room" ? "start_visit" : "chart", target.patient.name);
      } catch { say("Your day could not be loaded."); }
    }
  }, [navigate, openPatient, say, answer, toast]);

  const ctx = useMemo<Frame>(() => ({ setMeta, voice, clip, clearClip: () => setClip(null), say, setContextPatient }), [voice, clip, say, setContextPatient]);
  if (!user) return null;
  const on = meta.active ?? (pathname.startsWith("/doctor/visit") ? "active" : ITEMS.slice(1).find((i) => pathname.startsWith(i.path))?.id ?? "dashboard");
  const items = ITEMS.map((i) => {
    if (i.id === "notes" && counts.review > 0) return { ...i, badge: String(counts.review) };
    if (i.id === "referrals" && counts.referrals > 0) return { ...i, badge: String(counts.referrals) };
    if (i.id === "tasks" && counts.tasks > 0) return { ...i, badge: String(counts.tasks) };
    if (i.id === "active" && counts.active > 0) return { ...i, live: true };
    return i;
  });
  const recording = voice.label.startsWith("Recording");
  const ambient: AmbientState = meta.ambient ?? (recording ? "recording" : voice.good ? "listening" : "off");

  return (
    <FrameCtx.Provider value={ctx}>
      <Shell role="Doctor" items={items} active={on} title={meta.title} crumbs={meta.crumbs} user={{ name: user.full_name, sub: user.specialty ?? "Doctor" }} search={false} searchNode={<QuickFind />} topRight={<VoiceHelp />}
        ambient={ambient} ambientLabel={meta.ambient ? undefined : voice.label} ambientSub={ambient === "off" ? "Use the buttons or upload instead" : ambient === "listening" ? "Say “Hey Asha” and a command" : undefined}
        onNav={(id) => navigate(ITEMS.find((i) => i.id === id)!.path)} onSignOut={() => void logout().then(() => navigate("/login", { replace: true }))}>
        <Outlet />
      </Shell>
      <VoiceAssistant backendOnline={online} onStatusChange={setVoice} onClipSaved={setClip} onIntent={(i) => void onIntent(i)} onClipDeleted={(id) => setClip((c) => (c && c.session_id === id ? null : c))} />
      {toastNode}
    </FrameCtx.Provider>
  );
}
