import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { useNavigate, useParams, useSearchParams } from "react-router-dom";
import { AlertTriangle, AudioLines, Check, CloudUpload, FileAudio, FileText, Loader2, Lock, Mic, Pencil, Play, RotateCcw, ShieldCheck, Sparkles, Square, Trash2, UploadCloud } from "lucide-react";
import ExtractionPanel from "../../ExtractionPanel";
import SoapPanel from "../../SoapPanel";
import NoteView from "../../soap/NoteView";
import type { Recording, VoiceStatus } from "../../VoiceAssistant";
import { api } from "../api";
import { ErrorBox, Modal, Spinner } from "../components";
import { fmtDateTime, SEX_LABEL } from "../lib";
import { Avatar, Badge, Btn, Card, CardHead, cn, Waveform } from "../../mock/ui";
import { DoctorLayout, useAshaUi, useContextPatient, useFrame } from "./layout";
import { NoteEditor } from "./noteEdit";
import { EncBadge } from "./shared";
import type { Encounter, Transcript } from "./types";

type Health = { azure_configured?: boolean; speech_providers?: Record<string, { label: string; configured: boolean }> };
const PROVIDER_NAME: Record<string, string> = { azure_speech: "Standard transcription", foundry_fast: "Enhanced transcription" };
const STAGES: [string, string][] = [["audio_upload", "Recording received"], ["speech_transcription", "Speech to text"], ["llm_reconstruction", "Who said what"], ["final_transcript", "Transcript ready"]];

const fmtClock = (s: number) => `${String(Math.floor(s / 60)).padStart(2, "0")}:${String(Math.floor(s % 60)).padStart(2, "0")}`;
const fmtBytes = (n: number) => (n < 1048576 ? `${Math.round(n / 1024)} KB` : `${(n / 1048576).toFixed(1)} MB`);

/* ------------------------------------------------------------------ pieces */
function Banner({ enc }: { enc: Encounter }) {
  const p = enc.patient;
  if (!p) return null;
  return (
    <div className="sticky top-[72px] z-10 -mx-5 mb-6 border-b border-hairline bg-white/90 px-5 py-3 backdrop-blur-xl lg:-mx-8 lg:px-8">
      <div className="flex flex-wrap items-center gap-x-8 gap-y-3">
        <div className="flex items-center gap-3.5"><Avatar name={p.name} size={52} /><div><h2 className="text-[19px] font-extrabold text-ink">{p.name}</h2><p className="tnum text-[12.5px] text-ink-muted">{p.age} y · {SEX_LABEL[p.sex]} · {p.mrn}</p></div></div>
        <dl className="flex flex-wrap gap-x-8 gap-y-2 text-[12.5px]">
          <div><dt className="text-ink-muted">Reason for visit</dt><dd className="font-bold text-ink">{enc.reason || "Not stated"}</dd></div>
          <div><dt className="text-ink-muted">Started</dt><dd className="font-bold text-ink">{fmtDateTime(enc.started_at)}</dd></div>
        </dl>
        <div className="ml-auto flex items-center gap-2"><EncBadge status={enc.status} />{enc.status === "signed" && <Badge tone="ok"><Lock className="h-3 w-3" aria-hidden /> Locked</Badge>}</div>
      </div>
    </div>
  );
}

function Dropzone({ file, onFile, disabled }: { file: File | null; onFile: (f: File | null) => void; disabled?: boolean }) {
  const input = useRef<HTMLInputElement>(null);
  const [over, setOver] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [length, setLength] = useState<number | null>(null);
  useEffect(() => {
    setLength(null);
    if (!file) return;
    const url = URL.createObjectURL(file);
    const a = new Audio(url);
    a.preload = "metadata";
    a.onloadedmetadata = () => Number.isFinite(a.duration) && setLength(a.duration);
    return () => URL.revokeObjectURL(url);
  }, [file]);
  const choose = (f?: File) => {
    if (!f) return;
    if (!f.name.toLowerCase().endsWith(".wav")) { setError("Please choose a WAV recording."); return; }
    setError(null); onFile(f);
  };
  return (
    <div>
      <div onDragOver={(e) => { e.preventDefault(); setOver(true); }} onDragLeave={() => setOver(false)} onDrop={(e) => { e.preventDefault(); setOver(false); if (!disabled) choose(e.dataTransfer.files[0]); }}
        className={cn("flex flex-wrap items-center gap-4 rounded-2xl border-2 border-dashed px-5 py-5 transition", over ? "border-brand-400 bg-brand-50" : "border-slate-300 bg-slate-50/60")}>
        <span className="grid h-11 w-11 place-items-center rounded-xl bg-white text-brand-700 ring-1 ring-hairline"><UploadCloud className="h-5 w-5" aria-hidden /></span>
        <div className="min-w-0 flex-1">
          {file ? <><p className="truncate text-[14px] font-semibold text-ink">{file.name}</p><p className="text-[12.5px] text-ink-muted">{fmtBytes(file.size)}{length ? ` · ${fmtClock(length)}` : ""}</p></> : <><p className="text-[14px] font-semibold text-ink">Upload a recording</p><p className="text-[12.5px] text-ink-muted">Drop a WAV file here, or choose one. Use this for a recording that contains the whole conversation.</p></>}
        </div>
        <input ref={input} type="file" accept=".wav,audio/wav" className="sr-only" aria-label="Choose a WAV recording" disabled={disabled} onChange={(e) => { choose(e.target.files?.[0]); e.target.value = ""; }} />
        {file && <button type="button" onClick={() => onFile(null)} className="rounded-lg px-2.5 py-1.5 text-[12.5px] font-semibold text-ink-muted hover:bg-slate-100">Remove</button>}
        <Btn variant="ghost" onClick={() => input.current?.click()} disabled={disabled}>{file ? "Change" : "Choose file"}</Btn>
      </div>
      {error && <p role="alert" className="mt-2 text-[12.5px] font-medium text-rose-700">{error}</p>}
    </div>
  );
}

const PROVIDER_HINT: Record<string, string> = { foundry_fast: "Faster", azure_speech: "Slower, batch" };
function ProviderPicker({ providers, value, onChange }: { providers: string[]; value: string; onChange: (k: string) => void }) {
  return (
    <div role="radiogroup" aria-label="Transcription service" className="inline-flex rounded-xl bg-slate-100 p-1">
      {providers.map((k) => (
        <button key={k} type="button" role="radio" aria-checked={value === k} onClick={() => onChange(k)}
          className={cn("rounded-lg px-3 py-1.5 text-left text-[12.5px] font-semibold transition", value === k ? "bg-white text-ink shadow-soft" : "text-ink-muted hover:text-ink")}>
          {PROVIDER_NAME[k] ?? k}<span className="block text-[10.5px] font-medium text-ink-faint">{PROVIDER_HINT[k] ?? ""}</span>
        </button>
      ))}
    </div>
  );
}

function RecordCard({ enc, voice, clip, health, onSubmit, busy, error }: {
  enc: Encounter; voice: VoiceStatus; clip: Recording | null; health: Health | null; busy: boolean; error: string | null;
  onSubmit: (file: File, source: "ambient" | "upload", provider: string, localId?: string) => void;
}) {
  const { clearClip } = useFrame();
  const [file, setFile] = useState<File | null>(null);
  const [provider, setProvider] = useState(() => { try { return localStorage.getItem("speechProvider") ?? ""; } catch { return ""; } });
  const [fallbackError, setFallbackError] = useState<string | null>(null);
  const [fallbackBusy, setFallbackBusy] = useState(false);
  const providers = useMemo(() => Object.entries(health?.speech_providers ?? {}).filter(([, v]) => v.configured).map(([k]) => k), [health]);
  useEffect(() => {
    if (providers.length && !providers.includes(provider)) setProvider(providers.includes("foundry_fast") ? "foundry_fast" : providers[0]);   // the fast service unless the doctor picks the other
  }, [providers, provider]);
  const pickProvider = (k: string) => { setProvider(k); try { localStorage.setItem("speechProvider", k); } catch { /* not remembered */ } };
  const recording = voice.label.startsWith("Recording");
  const ready = Boolean(health?.azure_configured) && Boolean(provider);

  const fallback = async (cmd: "start" | "stop") => {
    setFallbackBusy(true); setFallbackError(null);
    try { await api(`/api/wake/recording/${cmd}`, { method: "POST", body: {} }); }
    catch (e) { setFallbackError(e instanceof Error ? e.message : "The recorder did not respond."); }
    finally { setFallbackBusy(false); }
  };
  const dropClip = async () => {
    if (!clip) return;
    try { await api(`/api/wake/recordings/${clip.session_id}`, { method: "DELETE" }); } catch { /* already gone: still hide it */ }
    clearClip();
  };
  const useClip = async () => {
    if (!clip) return;
    const blob = await (await fetch(clip.audio_url)).blob();
    onSubmit(new File([blob], `${clip.session_id}.wav`, { type: "audio/wav" }), "ambient", provider, clip.session_id);
  };

  return (
    <Card className={cn("overflow-hidden", recording && "ring-2 ring-rose-300")}>
      <div className={cn("flex flex-wrap items-center gap-4 px-5 py-4", recording ? "bg-rose-50" : "bg-brand-50/60")}>
        <span className={cn("grid h-11 w-11 place-items-center rounded-2xl text-white", recording ? "rec-pulse bg-rose-500" : "bg-brand-600")}><Mic className="h-5 w-5" aria-hidden /></span>
        <div className="min-w-0 flex-1">
          <p className="text-[15px] font-extrabold text-ink">{recording ? "Recording the visit" : "Ambient recording"}</p>
          <p className="text-[12.5px] text-ink-muted">{recording ? "Hands-free. Say “Hey Asha, stop recording” when the visit is over." : voice.good ? "Say “Hey Asha, start recording” when you are ready." : voice.label}</p>
        </div>
        <div className="hidden sm:block"><Waveform active={recording} tone={recording ? "rec" : "brand"} bars={26} height={28} /></div>
      </div>

      <div className="space-y-5 px-5 py-5">
        {clip && !recording && (
          <div className="rounded-2xl bg-emerald-50/70 p-4 ring-1 ring-emerald-200">
            <div className="flex flex-wrap items-center gap-3">
              <span className="grid h-9 w-9 place-items-center rounded-xl bg-emerald-100 text-emerald-700"><FileAudio className="h-[18px] w-[18px]" aria-hidden /></span>
              <div className="min-w-0 flex-1"><p className="text-[14px] font-bold text-ink">Recording saved on this computer</p><p className="text-[12.5px] text-ink-muted">{fmtClock(clip.duration_s)} · {clip.started_at ? fmtDateTime(clip.started_at) : clip.session_id}</p></div>
              {providers.length > 1 && <ProviderPicker providers={providers} value={provider} onChange={pickProvider} />}
              <Btn icon={Sparkles} onClick={() => void useClip()} disabled={busy || !ready}>Prepare the note from this recording</Btn>
              <button type="button" onClick={() => void dropClip()} disabled={busy} aria-label="Delete this recording" title="Delete this recording" className="grid h-10 w-10 place-items-center rounded-xl text-ink-muted ring-1 ring-inset ring-emerald-200 transition hover:bg-rose-50 hover:text-rose-700 disabled:opacity-40"><Trash2 className="h-4 w-4" aria-hidden /></button>
            </div>
            <audio controls preload="metadata" src={clip.audio_url} className="mt-3 h-10 w-full" />
            <p className="mt-2 text-[12px] text-ink-muted">A microphone recording on a test computer only has your own voice. To see the whole flow, upload a recording that contains the doctor and the patient below.</p>
          </div>
        )}

        <div>
          <p className="mb-2 text-[11px] font-bold uppercase tracking-[0.14em] text-ink-faint">Or upload a recording</p>
          <Dropzone file={file} onFile={setFile} disabled={busy} />
          {file && (
            <div className="mt-3 flex flex-wrap items-center gap-3">
              {providers.length > 1 && <ProviderPicker providers={providers} value={provider} onChange={pickProvider} />}
              <Btn icon={CloudUpload} onClick={() => onSubmit(file, "upload", provider)} disabled={busy || !ready}>{busy ? "Sending…" : "Upload and prepare the note"}</Btn>
            </div>
          )}
        </div>
        {health && !ready && <p className="flex items-center gap-2 rounded-xl bg-amber-50 px-4 py-3 text-[13px] text-amber-900 ring-1 ring-amber-200"><AlertTriangle className="h-4 w-4 shrink-0" aria-hidden />Processing is not set up on this workspace yet. Recording still works.</p>}
        {error && <p role="alert" className="flex items-center gap-2 rounded-xl bg-rose-50 px-4 py-3 text-[13px] font-medium text-rose-800 ring-1 ring-rose-200"><AlertTriangle className="h-4 w-4 shrink-0" aria-hidden />{error}</p>}

        <div className="flex flex-wrap items-center gap-3 border-t border-hairline pt-4">
          <p className="text-[12.5px] text-ink-muted">If the voice command does not work:</p>
          <button type="button" disabled={fallbackBusy || recording} onClick={() => void fallback("start")} className="inline-flex h-9 items-center gap-1.5 rounded-lg bg-white px-3 text-[12.5px] font-semibold text-ink-soft ring-1 ring-inset ring-slate-300 transition hover:bg-slate-50 disabled:opacity-40"><Play className="h-3.5 w-3.5" aria-hidden />Start recording</button>
          <button type="button" disabled={fallbackBusy || !recording} onClick={() => void fallback("stop")} className="inline-flex h-9 items-center gap-1.5 rounded-lg bg-white px-3 text-[12.5px] font-semibold text-rose-700 ring-1 ring-inset ring-rose-200 transition hover:bg-rose-50 disabled:opacity-40"><Square className="h-3.5 w-3.5" aria-hidden />Stop and save</button>
          {fallbackError && <span role="alert" className="text-[12.5px] font-medium text-rose-700">{fallbackError}</span>}
        </div>
      </div>
    </Card>
  );
}

function ProcessingCard({ enc }: { enc: Encounter }) {
  const run = enc.run;
  const idx = Math.max(0, STAGES.findIndex(([k]) => k === run?.stage));
  return (
    <Card className="overflow-hidden">
      <div className="flex items-center gap-4 bg-ai-50/70 px-5 py-4">
        <span className="grid h-11 w-11 place-items-center rounded-2xl bg-ai-600 text-white"><Sparkles className="h-5 w-5" aria-hidden /></span>
        <div className="min-w-0 flex-1"><p className="text-[15px] font-extrabold text-ink">Preparing the transcript</p><p className="text-[12.5px] text-ink-muted">{run?.status === "unknown" ? "Checking on the recording…" : "This usually takes a few minutes. You can stay on this page."}</p></div>
        <span className="tnum text-[22px] font-extrabold text-ai-700">{run?.percent ?? 0}%</span>
      </div>
      <div className="px-5 py-5">
        <div className="h-2 overflow-hidden rounded-full bg-slate-100"><div className="h-full rounded-full bg-gradient-to-r from-brand-500 to-ai-600 transition-all duration-700" style={{ width: `${run?.percent ?? 0}%` }} /></div>
        <ol className="mt-5 grid gap-3 sm:grid-cols-4">
          {STAGES.map(([k, label], i) => {
            const done = i < idx || run?.status === "completed", now = i === idx && run?.status !== "completed";
            return (
              <li key={k} className={cn("flex items-center gap-2.5 rounded-xl px-3 py-2.5 text-[13px] font-semibold ring-1", done ? "bg-emerald-50 text-emerald-800 ring-emerald-200" : now ? "bg-ai-50 text-ai-800 ring-ai-200" : "bg-slate-50 text-ink-faint ring-hairline")}>
                {done ? <Check className="h-4 w-4" aria-hidden /> : now ? <Loader2 className="h-4 w-4 animate-spin" aria-hidden /> : <span className="h-4 w-4 rounded-full border border-slate-300" />}{label}
              </li>
            );
          })}
        </ol>
        {run?.message && <p className="mt-4 text-[12.5px] text-ink-muted">{run.message}</p>}
      </div>
    </Card>
  );
}

const ROLE: Record<string, string> = { DOCTOR: "bg-brand-50 text-brand-800 ring-brand-200", PATIENT: "bg-ai-50 text-ai-800 ring-ai-200", NURSE: "bg-emerald-50 text-emerald-800 ring-emerald-200" };
function TranscriptCard({ transcript }: { transcript: Transcript | null | "none" }) {
  const rows = transcript && transcript !== "none" ? transcript.utterances ?? [] : [];
  const review = transcript && transcript !== "none" && (transcript.processing_status === "NEEDS_REVIEW" || (transcript.review_flags?.length ?? 0) > 0);
  return (
    <Card>
      <CardHead title="Transcript" hint="Who said what, in order." right={review ? <Badge tone="warn" dot>Some lines need a check</Badge> : undefined} />
      {transcript === null ? <Spinner label="Loading the transcript…" /> : transcript === "none" ? <p className="px-5 pb-6 text-[13.5px] text-ink-muted">The transcript is not available on this computer.</p> : (
        <div className="max-h-[420px] space-y-2.5 overflow-y-auto px-5 pb-5">
          {rows.map((u, i) => {
            const role = (u.role ?? "UNKNOWN").toUpperCase();
            return (
              <div key={u.utterance_id ?? i} className="flex gap-3">
                <span className={cn("mt-0.5 h-fit shrink-0 rounded-full px-2.5 py-1 text-[10.5px] font-bold uppercase tracking-wide ring-1", ROLE[role] ?? "bg-slate-100 text-slate-700 ring-slate-200")}>{role.replace("_", " ").toLowerCase()}</span>
                <p className="text-[13.5px] leading-relaxed text-ink">{u.text}{typeof u.start_seconds === "number" && <span className="tnum ml-2 text-[11px] text-ink-faint">{fmtClock(u.start_seconds)}</span>}</p>
              </div>
            );
          })}
          {rows.length === 0 && <p className="text-[13.5px] text-ink-muted">The transcript is empty.</p>}
        </div>
      )}
    </Card>
  );
}

function SignCard({ enc, onChange }: { enc: Encounter; onChange: (e: Encounter) => void }) {
  const [ok, setOk] = useState(false);
  const [comments, setComments] = useState(enc.clinician_comments ?? "");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const verify = enc.note?.note.clinician_review?.items_to_verify ?? [];
  const gaps = enc.note?.note.clinician_review?.documentation_gaps ?? [];

  if (enc.status === "signed") {
    return (
      <Card className="overflow-hidden ring-emerald-200">
        <div className="flex items-center gap-3 bg-emerald-50 px-5 py-4"><span className="grid h-10 w-10 place-items-center rounded-xl bg-emerald-500 text-white"><Lock className="h-5 w-5" aria-hidden /></span><div><p className="text-[15px] font-extrabold text-ink">Signed and locked</p><p className="text-[12.5px] text-ink-muted">{enc.signed_by} · {enc.signed_at ? fmtDateTime(enc.signed_at) : ""}</p></div></div>
        <div className="space-y-3 px-5 py-4 text-[13px] text-ink-soft">
          {enc.clinician_comments && <div><p className="text-[11px] font-bold uppercase tracking-[0.14em] text-ink-faint">Your comments</p><p className="mt-1 whitespace-pre-wrap text-ink">{enc.clinician_comments}</p></div>}
          <div><p className="text-[11px] font-bold uppercase tracking-[0.14em] text-ink-faint">Fingerprint</p><p className="tnum mt-1 break-all font-mono text-[11.5px] text-ink-muted">{enc.note_sha256}</p></div>
          <p className="text-[12px] text-ink-muted">The note cannot be changed any more. Corrections are made as a new visit note.</p>
        </div>
      </Card>
    );
  }
  const sign = async () => {
    setBusy(true); setError(null);
    try { onChange(await api<Encounter>(`/api/doctor/encounters/${enc.id}/sign`, { body: { confirm: true, comments } })); }
    catch (e) { setError(e instanceof Error ? e.message : "The note could not be signed."); }
    finally { setBusy(false); }
  };
  return (
    <Card className="ring-ai-200">
      <CardHead title="Review and sign" hint="Signing locks the note." right={<Badge tone="ai" dot>AI draft</Badge>} />
      <div className="space-y-4 px-5 pb-5">
        {(verify.length > 0 || gaps.length > 0) && (
          <div className="rounded-xl bg-amber-50 p-4 ring-1 ring-amber-200">
            <p className="flex items-center gap-2 text-[13.5px] font-bold text-ink"><AlertTriangle className="h-4 w-4 text-amber-600" aria-hidden />Before you sign</p>
            <ul className="scroll-thin mt-2 max-h-[170px] space-y-1.5 overflow-y-auto pr-1 text-[13px] text-ink-soft">
              {verify.map((v, i) => <li key={i}>• {v.topic}{v.reason ? `: ${v.reason}` : ""}</li>)}
              {gaps.map((g, i) => <li key={`g${i}`}>• {g}</li>)}
              
            </ul>
          </div>
        )}
        <label className="block"><span className="mb-1.5 block text-[12.5px] font-semibold text-ink-soft">Your comments (optional, signed with the note)</span>
          <textarea value={comments} onChange={(e) => setComments(e.target.value)} onBlur={() => void api(`/api/doctor/encounters/${enc.id}/comments`, { method: "PUT", body: { comments } }).catch(() => undefined)} rows={2} maxLength={4000}
            className="w-full rounded-xl bg-white px-3.5 py-2.5 text-[13.5px] ring-1 ring-inset ring-slate-300 placeholder:text-slate-400 focus:outline-none focus:ring-2 focus:ring-brand-500" placeholder="Anything to add or correct in the note" />
        </label>
        <label className="flex cursor-pointer items-start gap-3 rounded-xl bg-slate-50 p-3.5 text-[13.5px] text-ink-soft ring-1 ring-hairline">
          <input type="checkbox" checked={ok} onChange={(e) => setOk(e.target.checked)} className="mt-0.5 h-4 w-4 rounded border-slate-300 text-brand-600" />
          <span>I have read this note{verify.length ? ", including the points to confirm," : ""} and take responsibility for its content.</span>
        </label>
        {error && <p role="alert" className="text-[13px] font-medium text-rose-700">{error}</p>}
        <Btn icon={busy ? Loader2 : ShieldCheck} onClick={() => void sign()} disabled={!ok || busy}>{busy ? "Signing…" : "Sign note"}</Btn>
      </div>
    </Card>
  );
}

function StorageCard({ enc, onChange }: { enc: Encounter; onChange: (e: Encounter) => void }) {
  const [busy, setBusy] = useState(false);
  const a = enc.archive;
  const tone = a.status === "ok" ? "ok" : a.status === "failed" ? "bad" : "neutral";
  const retry = async () => { setBusy(true); try { onChange(await api<Encounter>(`/api/doctor/encounters/${enc.id}/archive`, { method: "POST", body: {} })); } finally { setBusy(false); } };
  return (
    <Card>
      <CardHead title="Where this visit is kept" right={<Badge tone={tone} dot>{a.status === "ok" ? "Saved" : a.status === "failed" ? "Cloud copy failed" : a.status === "local_only" ? "This computer" : "Waiting"}</Badge>} />
      <div className="space-y-2 px-5 pb-5 text-[13px] text-ink-soft">
        <p>Recording, transcript, summary and note are kept together in this patient's own folder.</p>
        {a.container && <p className="tnum break-all rounded-lg bg-slate-50 px-3 py-2 font-mono text-[11.5px] text-ink-muted ring-1 ring-hairline">{a.container} / {a.folder}</p>}
        {a.note && <p className="text-[12px] text-ink-muted">{a.note}</p>}
        {(a.status === "failed" || a.status === "local_only") && enc.status !== "in_progress" && enc.recording_no && <button type="button" onClick={() => void retry()} disabled={busy} className="inline-flex items-center gap-1.5 text-[12.5px] font-semibold text-brand-700 hover:underline disabled:opacity-50"><RotateCcw className="h-3.5 w-3.5" aria-hidden />Try the cloud copy again</button>}
      </div>
    </Card>
  );
}

function Steps({ enc, hasTranscript }: { enc: Encounter; hasTranscript: boolean }) {
  const items: [string, boolean][] = [
    ["Consent on file", true], ["Recording received", Boolean(enc.run_id)], ["Transcript ready", hasTranscript], ["Clinical summary", Boolean(enc.extraction_job_id)],
    ["SOAP note drafted", enc.has_note], ["Signed by you", enc.status === "signed"],
  ];
  return (
    <Card>
      <CardHead title="This visit" />
      <ul className="space-y-3 px-5 pb-5">
        {items.map(([label, done]) => (
          <li key={label} className={cn("flex items-center gap-2.5 text-[13.5px]", done ? "text-ink" : "text-ink-faint")}>
            <span className={cn("grid h-5 w-5 shrink-0 place-items-center rounded-full", done ? "bg-emerald-100 text-emerald-700" : "bg-slate-100 text-slate-400")}>{done ? <Check className="h-3 w-3" aria-hidden /> : <span className="h-1.5 w-1.5 rounded-full bg-slate-300" />}</span>{label}
          </li>
        ))}
      </ul>
    </Card>
  );
}

/* ------------------------------------------------------------------ the page */
export function VisitPage() {
  const { id = "" } = useParams();
  const [search] = useSearchParams();
  const navigate = useNavigate();
  const [enc, setEnc] = useState<Encounter | null>(null);
  const [error, setError] = useState<string | null>(null);
  const { voice, clip } = useFrame();
  const [health, setHealth] = useState<Health | null>(null);
  const [busy, setBusy] = useState(false);
  const [submitError, setSubmitError] = useState<string | null>(null);
  const [transcript, setTranscript] = useState<Transcript | null | "none">(null);
  const [confirmDiscard, setConfirmDiscard] = useState(false);
  const [tab, setTab] = useState<"note" | "summary" | "transcript">("transcript");
  const [editing, setEditing] = useState(false);
  const [regen, setRegen] = useState(0);
  const tabSet = useRef<string | null>(null);
  useContextPatient(enc?.patient?.id);
  useAshaUi((d) => {
    if (d.do === "tab" && d.tab) setTab(d.tab);
    if (d.do === "suggestions" && enc?.status === "review" && enc.has_note) { setTab("note"); setEditing(true); }
  });
  const readyFor = useRef<string | null>(null);

  const load = useCallback(() => api<Encounter>(`/api/doctor/encounters/${id}`).then((e) => { setEnc(e); setError(null); return e; }).catch((e: unknown) => { setError(e instanceof Error ? e.message : "Could not open this visit."); return null; }), [id]);
  useEffect(() => { setEnc(null); setTranscript(null); readyFor.current = null; void load(); }, [load]);

  // while the recording is being turned into a transcript, keep the progress fresh
  useEffect(() => {
    if (enc?.status !== "processing") return;
    const t = window.setInterval(() => void load(), 2500);
    return () => window.clearInterval(t);
  }, [enc?.status, load]);

  useEffect(() => {
    let live = true;
    const check = async () => {
      try { const r = await fetch("/api/health"); if (!r.ok) throw new Error(); const h = (await r.json()) as Health; if (live) setHealth(h); }
      catch { /* the next check tries again */ }
    };
    void check();
    const t = window.setInterval(check, 30000);
    return () => { live = false; window.clearInterval(t); };
  }, []);

  // the transcript is ready: keep it with the patient's files and show it
  useEffect(() => {
    if (!enc?.recording_no || readyFor.current === enc.id) return;
    readyFor.current = enc.id;
    void (async () => {
      if (enc.status === "processing" || enc.status === "review") await api(`/api/doctor/encounters/${enc.id}/transcript-ready`, { method: "POST", body: {} }).catch(() => undefined);
      try { setTranscript(await api<Transcript>(`/api/doctor/encounters/${enc.id}/transcript`)); } catch { setTranscript("none"); }
    })();
  }, [enc?.recording_no, enc?.id, enc?.status]);

  useEffect(() => {
    if (!enc) return;
    const asked = search.get("tab");
    const want = asked === "note" || asked === "summary" || asked === "transcript" ? asked : enc.has_note ? "note" : enc.extraction_job_id ? "summary" : enc.recording_no ? "transcript" : null;
    if (want && tabSet.current !== want) { tabSet.current = want; setTab(want); }
  }, [enc?.has_note, enc?.extraction_job_id, enc?.recording_no]); // eslint-disable-line react-hooks/exhaustive-deps

  const submit = async (file: File, source: "ambient" | "upload", provider: string, localId?: string) => {
    if (!enc) return;
    setBusy(true); setSubmitError(null);
    try {
      const form = new FormData();
      form.append("file", file); form.append("speech_provider", provider);
      const r = await fetch("/api/pipeline/start", { method: "POST", body: form });
      if (!r.ok) { const j = (await r.json().catch(() => null)) as { detail?: unknown } | null; throw new Error(typeof j?.detail === "string" ? j.detail : "The recording could not be sent for processing."); }
      const run = (await r.json()) as { run_id: string };
      setEnc(await api<Encounter>(`/api/doctor/encounters/${enc.id}/run`, { body: { run_id: run.run_id, source, local_recording_id: localId } }));
    } catch (e) { setSubmitError(e instanceof Error ? e.message : "The recording could not be sent for processing."); }
    finally { setBusy(false); }
  };

  const attach = async (kind: "extraction" | "soap", jobId: string) => {
    if (!enc || (kind === "extraction" ? enc.extraction_job_id : enc.soap_job_id) === jobId) return;
    try { setEnc(await api<Encounter>(`/api/doctor/encounters/${enc.id}/${kind}`, { body: { job_id: jobId } })); }
    catch (e) { setSubmitError(e instanceof Error ? e.message : "That could not be saved to the visit."); }
  };

  const discard = async () => { if (!enc) return; await api(`/api/doctor/encounters/${enc.id}/cancel`, { method: "POST", body: {} }); navigate("/doctor", { replace: true }); };

  if (error) return <DoctorLayout title="Visit" crumbs={["Active encounter", "Visit"]} active="active"><ErrorBox message={error} onRetry={() => void load()} /></DoctorLayout>;
  if (!enc) return <DoctorLayout title="Visit" crumbs={["Active encounter", "Visit"]} active="active"><Spinner label="Opening the visit…" /></DoctorLayout>;

  const listening = enc.status === "in_progress";
  const runAlive = enc.run?.status !== "unknown";
  const canWork = enc.status === "review" || enc.status === "processing";

  const noteBlock = (
    <>
      {enc.has_note && enc.note && !regen ? (
          <div>
            <div className="mb-4 flex flex-wrap items-center gap-3 rounded-2xl bg-white px-4 py-3 shadow-soft ring-1 ring-hairline">
              <span className="grid h-9 w-9 place-items-center rounded-xl bg-ai-50 text-ai-700"><FileText className="h-[18px] w-[18px]" aria-hidden /></span>
              <div className="min-w-0 flex-1"><p className="text-[14px] font-bold text-ink">{enc.status === "signed" ? "Signed SOAP note" : "SOAP note draft"}</p>
                <p className="text-[12.5px] text-ink-muted">{enc.status === "signed" ? "Locked. It cannot be changed." : enc.edited ? `Edited by you · ${enc.edits.length} change${enc.edits.length === 1 ? "" : "s"}. The model's own version is kept.` : "Written from the clinical summary. Correct anything before you sign."}</p></div>
              {enc.status === "review" && (
                <div className="flex gap-2">
                  <Btn icon={Pencil} onClick={() => setEditing(true)}>Edit note</Btn>
                  <Btn variant="ghost" icon={RotateCcw} onClick={() => setRegen((n) => n + 1)}>Write it again</Btn>
                </div>
              )}
            </div>
            <div className="clinical-light"><NoteView result={enc.note} signed={enc.status === "signed" ? { by: enc.signed_by, at: enc.signed_at } : undefined} /></div>
          </div>
        ) : enc.extraction_job_id && canWork ? (
          <div className="clinical-light">
            <SoapPanel key={`s-${enc.id}-${regen}`} runId={runAlive ? enc.run_id : null} encounterId={enc.recording_no ?? undefined} autoStart={regen > 0 || !enc.soap_job_id} jobId={regen > 0 ? undefined : enc.soap_job_id}
              onDone={(j) => { void attach("soap", j).then(() => setRegen(0)); }} />
          </div>
        ) : <Card className="p-8 text-center text-[13.5px] text-ink-muted">{enc.status === "signed" ? "Only the summary of this visit is kept here." : "The note is written after the clinical summary is ready."}</Card>}
    </>
  );

  return (
    <DoctorLayout title="Visit" crumbs={["Active encounter", enc.patient?.name ?? "Visit"]} active="active" ambient={enc.status === "processing" ? "processing" : undefined}>
      <Banner enc={enc} />

      <div className="grid gap-6 xl:grid-cols-[1.6fr_1fr]">
        <div className="min-w-0 space-y-6">
          {listening && <RecordCard enc={enc} voice={voice} clip={clip} health={health} busy={busy} error={submitError} onSubmit={(f, s, p, l) => void submit(f, s, p, l)} />}
          {enc.status === "processing" && <ProcessingCard enc={enc} />}

          {enc.recording_no && (
            <div>
              <div className="mb-4 inline-flex rounded-xl bg-white p-1 shadow-soft ring-1 ring-hairline" role="tablist" aria-label="Visit documents">
                {([["note", "SOAP note", FileText, enc.has_note], ["summary", "Clinical summary", Sparkles, Boolean(enc.extraction_job_id)], ["transcript", "Transcript", AudioLines, true]] as const).map(([id, label, Icon, ready]) => (
                  <button key={id} type="button" role="tab" aria-selected={tab === id} onClick={() => setTab(id)}
                    className={cn("inline-flex items-center gap-2 rounded-lg px-4 py-2 text-[13.5px] font-semibold transition", tab === id ? "bg-navy-900 text-white" : "text-ink-muted hover:text-ink")}>
                    <Icon className="h-4 w-4" aria-hidden />{label}{!ready && <Loader2 className="h-3.5 w-3.5 animate-spin opacity-60" aria-hidden />}
                  </button>
                ))}
              </div>

              <div className={tab === "transcript" ? "" : "hidden"}><TranscriptCard transcript={transcript} /></div>

              {(canWork || (enc.status === "signed" && enc.extraction_job_id)) && (
                <div className={cn("clinical-light", canWork ? "" : "is-readonly", tab === "summary" ? "" : "hidden")}>
                  <ExtractionPanel key={`x-${enc.id}`} runId={runAlive ? enc.run_id : null} encounterId={enc.recording_no} autoStart={canWork && !enc.extraction_job_id} jobId={enc.extraction_job_id} onDone={(j) => void attach("extraction", j)} />
                </div>
              )}

              <div className={tab === "note" ? "" : "hidden"}>{noteBlock}</div>
            </div>
          )}
          {!enc.recording_no && enc.has_note && enc.note && noteBlock}
          {enc.status === "signed" && !enc.note && !enc.recording_no && <Card className="p-6 text-[13.5px] text-ink-muted">This earlier visit was signed. Only its summary is kept here: {enc.assessment_summary ?? "no summary"}.</Card>}
          {submitError && !listening && <p role="alert" className="rounded-xl bg-rose-50 px-4 py-3 text-[13px] font-medium text-rose-800 ring-1 ring-rose-200">{submitError}</p>}
        </div>

        <div className="scroll-thin space-y-6 xl:sticky xl:top-[184px] xl:max-h-[calc(100vh-204px)] xl:self-start xl:overflow-y-auto xl:pb-2 xl:pr-1">
          {(enc.status === "review" || enc.status === "signed") && enc.note && <SignCard key={enc.status} enc={enc} onChange={setEnc} />}
          <Steps enc={enc} hasTranscript={transcript !== null && transcript !== "none"} />
          {enc.recording_no || enc.archive.container ? <StorageCard enc={enc} onChange={setEnc} /> : null}
          {enc.status !== "signed" && (
            <button type="button" onClick={() => setConfirmDiscard(true)} className="inline-flex items-center gap-2 px-1 text-[12.5px] font-semibold text-ink-muted transition hover:text-rose-700"><Trash2 className="h-4 w-4" aria-hidden />Discard this visit</button>
          )}
          <p className="flex items-start gap-2 px-1 text-[12px] leading-relaxed text-ink-muted"><AudioLines className="mt-0.5 h-3.5 w-3.5 shrink-0" aria-hidden />The note is an AI draft. It is part of the record only after you review and sign it. Prototype with test data.</p>
        </div>
      </div>

      {editing && <NoteEditor enc={enc} onClose={() => setEditing(false)} onSaved={setEnc} />}
      {confirmDiscard && (
        <Modal title="Discard this visit?" subtitle="Nothing from it will be kept as a note." onClose={() => setConfirmDiscard(false)}>
          <p className="text-[14px] text-ink-soft">The patient goes back to the waiting list. This cannot be undone.</p>
          <div className="mt-6 flex justify-end gap-2"><Btn variant="ghost" onClick={() => setConfirmDiscard(false)}>Keep the visit</Btn><Btn variant="dark" icon={Trash2} onClick={() => void discard()}>Discard</Btn></div>
        </Modal>
      )}
    </DoctorLayout>
  );
}
