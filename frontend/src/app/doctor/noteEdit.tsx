import { useEffect, useMemo, useState } from "react";
import { ArrowRight, Check, Lightbulb, Loader2, Replace, Search, Undo2 } from "lucide-react";
import { api } from "../api";
import { Modal } from "../components";
import { Btn, cn } from "../../mock/ui";
import { useAshaUi } from "./layout";
import type { SoapNote } from "../../soap/types";
import type { Encounter } from "./types";

type Suggestion = { id: string; path: string | null; label: string | null; current: string | null; snippet?: string | null; replacement?: string | null; suggested: string | null; reason: string; topic: string; source: "model" | "review" };
type Suggestions = { status: "pending" | "ready" | "none"; items: Suggestion[]; model?: boolean };

type Leaf = { path: string; section: string; label: string; value: string };

const SECTIONS: Record<string, string> = { subjective: "Subjective", objective: "Objective", assessment: "Assessment", plan: "Plan" };
const HIDDEN = new Set(["encounter", "clinician_review", "note_type"]);
const NAMES: Record<string, string> = { hpi: "History of present illness", hpi_elements: "History details", icd10_suggestion: "ICD-10 suggestion", ros: "Review of systems" };
const human = (key: string) => NAMES[key] ?? key.replace(/_/g, " ").replace(/^./, (c) => c.toUpperCase());

/** Every piece of text in the note the doctor may correct, with the path the server needs and a plain label. */
export function leaves(note: SoapNote): Leaf[] {
  const out: Leaf[] = [];
  const walk = (node: unknown, path: string[], labels: string[]) => {
    if (typeof node === "string") {
      if (node.trim()) out.push({ path: path.join("."), section: SECTIONS[path[0]] ?? "Note", label: labels.slice(1).join(" · ") || human(path[0]), value: node });
    } else if (Array.isArray(node)) {
      node.forEach((item, i) => walk(item, [...path, String(i)], [...labels.slice(0, -1), `${labels[labels.length - 1]} ${i + 1}`]));
    } else if (node && typeof node === "object") {
      for (const [k, v] of Object.entries(node as Record<string, unknown>)) {
        if (path.length === 0 && HIDDEN.has(k)) continue;
        if (k === "number" || k === "problem_number" || k === "ref") continue;
        walk(v, [...path, k], [...labels, human(k)]);
      }
    }
  };
  walk(note, [], []);
  return out;
}

const replaceAll = (text: string, find: string, by: string, matchCase: boolean) => {
  const re = new RegExp(find.replace(/[.*+?^${}()|[\]\\]/g, "\\$&"), matchCase ? "g" : "gi");
  return text.replace(re, by);
};

export function NoteEditor({ enc, onClose, onSaved }: { enc: Encounter; onClose: () => void; onSaved: (e: Encounter) => void }) {
  const all = useMemo(() => (enc.note ? leaves(enc.note.note) : []), [enc.note]);
  const [tab, setTab] = useState<"suggested" | "edit" | "replace">("suggested");
  const [sugg, setSugg] = useState<Suggestions | null>(null);
  const [skipped, setSkipped] = useState<Set<string>>(new Set());
  const [proposal, setProposal] = useState<Record<string, string>>({});
  const [done, setDone] = useState(0);
  const [q, setQ] = useState("");
  const [draft, setDraft] = useState<Record<string, string>>({});
  const [find, setFind] = useState("");
  const [by, setBy] = useState("");
  const [matchCase, setMatchCase] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  // the model's suggested corrections are prepared while the doctor reads the note; ask until they are ready
  const [round, setRound] = useState(0);
  useEffect(() => {
    let live = true, timer = 0;
    const ask = () => api<Suggestions>(`/api/doctor/encounters/${enc.id}/suggestions`).then((r) => {
      if (!live) return;
      setSugg(r);
      if (r.status === "pending") timer = window.setTimeout(ask, 2500);
    }).catch(() => live && setSugg({ status: "none", items: [] }));
    void ask();
    return () => { live = false; window.clearTimeout(timer); };
  }, [enc.id, round]);
  const checkAgain = async () => { setSugg(null); setSkipped(new Set()); setProposal({}); await api(`/api/doctor/encounters/${enc.id}/suggestions/refresh`, { body: {} }).catch(() => undefined); setRound((n) => n + 1); };
  const open = (sugg?.items ?? []).filter((i) => !skipped.has(i.id));
  const actionable = open.filter((i) => i.path);
  useEffect(() => { if (sugg?.status === "ready" && open.length === 0 && done === 0) setTab((t) => (t === "suggested" ? "edit" : t)); }, [sugg]); // eslint-disable-line react-hooks/exhaustive-deps

  const textOf = (i: Suggestion) => proposal[i.id] ?? i.replacement ?? "";
  const snippetOf = (i: Suggestion) => i.snippet ?? i.current ?? "";
  /** The whole line as it will read once the corrected words are put in place of the original ones. */
  const changeOf = (i: Suggestion) => {
    const text = textOf(i);
    if (!i.path || !i.current || !text.trim() || text === snippetOf(i)) return null;
    const value = snippetOf(i) === i.current ? text.trim() : i.current.replace(snippetOf(i), text);
    return value !== i.current ? { path: i.path, value } : null;
  };

  /** Apply some suggestions and stay in the dialog, so the doctor can go on to the next one. */
  const applyKeep = async (items: Suggestion[]) => {
    const changes = items.map(changeOf).filter((c): c is { path: string; value: string } => c !== null);
    if (!changes.length) return;
    setBusy(true); setError(null);
    try {
      onSaved(await api<Encounter>(`/api/doctor/encounters/${enc.id}/note`, { method: "PUT", body: { changes } }));
      setSugg((r) => (r ? { ...r, items: r.items.filter((i) => !items.some((a) => a.id === i.id)) } : r));
      setDone((n) => n + changes.length);
    } catch (e) { setError(e instanceof Error ? e.message : "The changes could not be applied."); }
    finally { setBusy(false); }
  };

  useAshaUi((d) => {
    if (tab !== "suggested") return;
    if (d.do === "apply" && d.n && open[d.n - 1]) void applyKeep([open[d.n - 1]]);
    else if (d.do === "skip" && d.n && open[d.n - 1]) setSkipped((s2) => new Set(s2).add(open[d.n! - 1].id));
    else if (d.do === "apply_all" || d.do === "confirm") void applyKeep(actionable);
    else if (d.do === "cancel") onClose();
  });

  const shown = all.filter((l) => !q.trim() || `${l.label} ${l.value}`.toLowerCase().includes(q.trim().toLowerCase()));
  const edited = all.filter((l) => draft[l.path] !== undefined && draft[l.path] !== l.value);
  const hits = find.trim() ? all.filter((l) => replaceAll(l.value, find, by, matchCase) !== l.value) : [];

  const send = async (changes: { path: string; value: string }[]) => {
    setBusy(true); setError(null);
    try { onSaved(await api<Encounter>(`/api/doctor/encounters/${enc.id}/note`, { method: "PUT", body: { changes } })); onClose(); }
    catch (e) { setError(e instanceof Error ? e.message : "The changes could not be applied."); }
    finally { setBusy(false); }
  };

  const sections = Object.values(SECTIONS).filter((s) => shown.some((l) => l.section === s));
  return (
    <Modal wide title="Edit the note" subtitle="Change a word or a line. The changes go straight into the note; the model's own version is kept." onClose={onClose}>
      <div className="mb-4 inline-flex rounded-xl bg-slate-100 p-1" role="tablist">
        {([["suggested", `Suggested corrections${sugg?.status === "ready" ? ` (${open.length})` : ""}`, Lightbulb], ["edit", "Edit text", Search], ["replace", "Find and replace", Replace]] as const).map(([id, label, Icon]) => (
          <button key={id} type="button" role="tab" aria-selected={tab === id} onClick={() => setTab(id)} className={cn("inline-flex items-center gap-2 rounded-lg px-3.5 py-1.5 text-[13px] font-semibold transition", tab === id ? "bg-white text-ink shadow-soft" : "text-ink-muted hover:text-ink")}><Icon className="h-3.5 w-3.5" aria-hidden />{label}</button>
        ))}
      </div>

      {tab === "suggested" ? (
        <div className="max-h-[56vh] space-y-4 overflow-y-auto pr-1">
          {sugg === null || sugg.status === "pending" ? (
            <p className="flex items-center justify-center gap-2 py-12 text-[13.5px] text-ink-muted"><Loader2 className="h-4 w-4 animate-spin" aria-hidden />Checking the note against the conversation…</p>
          ) : open.length === 0 ? (
            <p className="rounded-xl bg-emerald-50 px-4 py-8 text-center text-[13.5px] font-medium text-emerald-800 ring-1 ring-emerald-200">{done ? `${done} correction${done === 1 ? "" : "s"} applied. Nothing else is suggested.` : "Nothing needs correcting. You can still change any line under “Edit text”."}</p>
          ) : (
            <>
              <div className="flex flex-wrap items-start justify-between gap-3">
                <p className="max-w-xl text-[13px] text-ink-muted">{sugg.model ? "Each card is a point the note asks you to confirm: the words in the note, and how they should read according to the conversation. Change the wording if you like, then apply." : "The note writer could not suggest wording right now. Each card is a point the note asks you to confirm, with the words it concerns. Type how it should read and apply, or press Check again."}</p>
                <button type="button" onClick={() => void checkAgain()} className="text-[12.5px] font-semibold text-brand-700 hover:underline">Check again</button>
              </div>
              {open.map((i) => (
                <div key={i.id} className="rounded-2xl bg-white p-4 ring-1 ring-hairline">
                  <p className="text-[13.5px] font-bold text-ink">{i.topic || i.label || "Point to confirm"}</p>
                  {i.label && <p className="text-[11.5px] font-medium text-ink-faint">{i.label}</p>}
                  {i.reason && <p className="mt-1 text-[12.5px] leading-relaxed text-ink-muted">{i.reason}</p>}
                  {i.path ? (
                    <div className="mt-3 grid gap-3 md:grid-cols-[1fr_auto_1fr] md:items-start">
                      <div><p className="mb-1 text-[11px] font-bold uppercase tracking-[0.12em] text-ink-faint">Originally (in the note)</p><p className="rounded-xl bg-slate-50 px-3 py-2.5 text-[13.5px] leading-relaxed text-ink-soft line-through decoration-rose-300/80">{snippetOf(i)}</p></div>
                      <ArrowRight className="mt-8 hidden h-4 w-4 text-ink-faint md:block" aria-hidden />
                      <div><p className="mb-1 text-[11px] font-bold uppercase tracking-[0.12em] text-brand-700">{i.replacement ? "Should read" : "Your correction"}</p>
                        <textarea value={textOf(i)} onChange={(e) => setProposal((p) => ({ ...p, [i.id]: e.target.value }))} rows={Math.min(5, Math.max(2, Math.ceil((textOf(i) || snippetOf(i)).length / 48)))} aria-label={`Corrected text for ${i.topic || i.label}`}
                          placeholder={i.replacement ? undefined : "Type the corrected wording, or keep it as written"}
                          className="w-full resize-y rounded-xl bg-brand-50/70 px-3 py-2.5 text-[13.5px] leading-relaxed text-ink ring-1 ring-brand-200 placeholder:text-slate-400 focus:outline-none focus:ring-2 focus:ring-brand-500" /></div>
                    </div>
                  ) : <p className="mt-3 rounded-xl bg-slate-50 px-3 py-2.5 text-[12.5px] text-ink-muted">This point is not about one line of the note. Use “Edit text” if something needs changing.</p>}
                  <div className="mt-3 flex justify-end gap-2">
                    <Btn variant="ghost" onClick={() => setSkipped((s2) => new Set(s2).add(i.id))}>Keep as written</Btn>
                    {i.path && <Btn icon={Check} disabled={busy || !changeOf(i)} onClick={() => void applyKeep([i])}>Apply</Btn>}
                  </div>
                </div>
              ))}
            </>
          )}
        </div>
      ) : tab === "edit" ? (
        <>
          <label className="mb-4 flex h-10 items-center gap-2 rounded-xl bg-white px-3 ring-1 ring-inset ring-slate-300 focus-within:ring-2 focus-within:ring-brand-500">
            <Search className="h-4 w-4 text-ink-muted" aria-hidden /><input value={q} onChange={(e) => setQ(e.target.value)} placeholder="Find the line to change (for example: dose, fever, follow-up)" aria-label="Find a line in the note" className="h-full flex-1 bg-transparent text-[13.5px] focus:outline-none" />
          </label>
          <div className="max-h-[52vh] space-y-6 overflow-y-auto pr-1">
            {sections.map((section) => (
              <div key={section}>
                <p className="mb-2 text-[11px] font-bold uppercase tracking-[0.14em] text-ink-faint">{section}</p>
                <ul className="space-y-3">
                  {shown.filter((l) => l.section === section).map((l) => {
                    const value = draft[l.path] ?? l.value, changed = value !== l.value;
                    return (
                      <li key={l.path} className={cn("rounded-xl p-3 ring-1", changed ? "bg-brand-50/70 ring-brand-300" : "bg-white ring-hairline")}>
                        <div className="mb-1.5 flex items-center justify-between gap-3"><label htmlFor={`f-${l.path}`} className="text-[12px] font-semibold text-ink-soft">{l.label}</label>
                          {changed && <button type="button" onClick={() => setDraft((d) => { const n = { ...d }; delete n[l.path]; return n; })} className="inline-flex items-center gap-1 text-[11.5px] font-semibold text-ink-muted hover:text-ink"><Undo2 className="h-3 w-3" aria-hidden />Undo</button>}</div>
                        <textarea id={`f-${l.path}`} value={value} rows={Math.min(6, Math.max(1, Math.ceil(value.length / 90)))} onChange={(e) => setDraft((d) => ({ ...d, [l.path]: e.target.value }))}
                          className="w-full resize-y rounded-lg bg-transparent text-[13.5px] leading-relaxed text-ink focus:outline-none" />
                      </li>
                    );
                  })}
                </ul>
              </div>
            ))}
            {shown.length === 0 && <p className="py-8 text-center text-[13.5px] text-ink-muted">Nothing in the note matches that.</p>}
          </div>
        </>
      ) : (
        <div className="space-y-4">
          <div className="grid gap-3 sm:grid-cols-2">
            <label className="block"><span className="mb-1.5 block text-[12.5px] font-semibold text-ink-soft">Find</span><input value={find} onChange={(e) => setFind(e.target.value)} className="h-11 w-full rounded-xl bg-white px-3.5 text-[14px] ring-1 ring-inset ring-slate-300 focus:outline-none focus:ring-2 focus:ring-brand-500" placeholder="For example: 20 mg" /></label>
            <label className="block"><span className="mb-1.5 block text-[12.5px] font-semibold text-ink-soft">Replace with</span><input value={by} onChange={(e) => setBy(e.target.value)} className="h-11 w-full rounded-xl bg-white px-3.5 text-[14px] ring-1 ring-inset ring-slate-300 focus:outline-none focus:ring-2 focus:ring-brand-500" placeholder="For example: 10 mg" /></label>
          </div>
          <label className="flex items-center gap-2 text-[13px] text-ink-soft"><input type="checkbox" checked={matchCase} onChange={(e) => setMatchCase(e.target.checked)} className="h-4 w-4 rounded border-slate-300 text-brand-600" />Match capital letters</label>
          <div className="max-h-[38vh] space-y-2 overflow-y-auto">
            {find.trim() && hits.length === 0 && <p className="rounded-xl bg-slate-50 px-4 py-6 text-center text-[13.5px] text-ink-muted">“{find}” is not in the note.</p>}
            {hits.map((l) => (
              <div key={l.path} className="rounded-xl bg-white p-3 ring-1 ring-hairline"><p className="text-[11.5px] font-semibold text-ink-muted">{l.section} · {l.label}</p>
                <p className="mt-1 text-[13px] text-ink-faint line-through decoration-rose-300">{l.value}</p><p className="mt-0.5 text-[13.5px] text-ink">{replaceAll(l.value, find, by, matchCase)}</p></div>
            ))}
          </div>
        </div>
      )}

      {error && <p role="alert" className="mt-4 text-[13px] font-medium text-rose-700">{error}</p>}
      <div className="mt-6 flex flex-wrap items-center justify-between gap-3 border-t border-hairline pt-4">
        <p className="text-[13px] text-ink-muted">{tab === "suggested" ? (sugg?.status === "ready" ? `${open.length} to review${done ? ` · ${done} applied` : ""}` : "Preparing…") : tab === "edit" ? (edited.length ? `${edited.length} line${edited.length > 1 ? "s" : ""} changed` : "No changes yet") : find.trim() ? `${hits.length} line${hits.length === 1 ? "" : "s"} will change` : "Type what to find"}</p>
        <div className="flex gap-2">
          <Btn variant="ghost" onClick={onClose}>{tab === "suggested" && done > 0 ? "Done" : "Cancel"}</Btn>
          {tab === "suggested"
            ? <Btn icon={Check} disabled={busy || actionable.filter((i) => changeOf(i)).length === 0} onClick={() => void applyKeep(actionable)}>{busy ? "Applying…" : `Apply all (${actionable.filter((i) => changeOf(i)).length})`}</Btn>
            : tab === "edit"
            ? <Btn icon={Check} disabled={busy || edited.length === 0} onClick={() => void send(edited.map((l) => ({ path: l.path, value: draft[l.path] })))}>{busy ? "Applying…" : "Apply changes"}</Btn>
            : <Btn icon={Check} disabled={busy || hits.length === 0} onClick={() => void send(hits.map((l) => ({ path: l.path, value: replaceAll(l.value, find, by, matchCase) })))}>{busy ? "Applying…" : "Apply to the note"}</Btn>}
        </div>
      </div>
    </Modal>
  );
}
