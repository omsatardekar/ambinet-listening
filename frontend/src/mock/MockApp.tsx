import { useEffect, useState } from "react";
import { DoctorToday, Login, PatientChart, ReviewSign } from "./doctor";
import { Admin, FrontDesk, Register } from "./staff";
import { cn, type AmbientState } from "./ui";

const SCREENS = [
  { id: "login", label: "Login", node: () => <Login /> },
  { id: "today", label: "Doctor · Today", node: (a: AmbientState) => <DoctorToday ambient={a} /> },
  { id: "chart", label: "Doctor · Chart", node: (a: AmbientState) => <PatientChart ambient={a} /> },
  { id: "sign", label: "Doctor · Sign", node: () => <ReviewSign /> },
  { id: "desk", label: "Front desk", node: () => <FrontDesk /> },
  { id: "register", label: "Consent", node: () => <Register /> },
  { id: "admin", label: "Admin", node: () => <Admin /> },
] as const;

const STATES: AmbientState[] = ["listening", "verified", "recording", "processing"];

/** Design preview: a clickable set of the main screens with fake data. Nothing here talks to the backend. */
export function MockApp() {
  const [screen, setScreen] = useState<string>(() => new URLSearchParams(window.location.search).get("s") ?? "login");
  const [ambient, setAmbient] = useState<AmbientState>(() => (new URLSearchParams(window.location.search).get("a") as AmbientState) ?? "recording");
  useEffect(() => { window.scrollTo({ top: 0 }); }, [screen]);
  const current = SCREENS.find((s) => s.id === screen) ?? SCREENS[0];
  return (
    <div className="mock-root">
      {current.node(ambient)}
      <div className="fixed bottom-4 left-1/2 z-50 flex max-w-[96vw] -translate-x-1/2 flex-wrap items-center justify-center gap-1.5 rounded-2xl bg-navy-950/95 p-1.5 text-[12px] font-semibold text-slate-300 shadow-lift ring-1 ring-white/10 backdrop-blur-xl">
        <span className="px-2.5 text-[10.5px] font-bold uppercase tracking-[0.14em] text-brand-300">Design preview</span>
        {SCREENS.map((s) => (
          <button key={s.id} type="button" onClick={() => setScreen(s.id)} className={cn("rounded-xl px-3 py-1.5 transition", s.id === screen ? "bg-white text-navy-900" : "hover:bg-white/10 hover:text-white")}>{s.label}</button>
        ))}
        <span className="mx-1 h-5 w-px bg-white/15" />
        {STATES.map((a) => (
          <button key={a} type="button" onClick={() => setAmbient(a)} className={cn("rounded-xl px-2.5 py-1.5 capitalize transition", a === ambient ? "bg-brand-500 text-white" : "hover:bg-white/10 hover:text-white")}>{a}</button>
        ))}
      </div>
    </div>
  );
}
