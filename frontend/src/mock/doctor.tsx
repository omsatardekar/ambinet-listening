import type { ReactNode } from "react";
import { AlertTriangle, ArrowRight, CalendarClock, Check, Clock, Eye, FileText, Lock, Mic, ShieldCheck, Sparkles, Stethoscope, Users } from "lucide-react";
import { Avatar, Badge, Btn, Card, CardHead, CheckRow, Logo, NAV, Shell, Waveform, cn, type AmbientState, type Tone } from "./ui";

const DOCTOR = { name: "Dr. Maya Patel", sub: "Internal medicine" };

/* ------------------------------------------------------------------ login */
/** Split layout shared by the sign-in and change-password screens: brand story on the left, the form on the right. */
export function AuthLayout({ children }: { children: ReactNode }) {
  return (
    <div className="grid min-h-screen lg:grid-cols-[1.15fr_1fr]">
      <section className="relative hidden overflow-hidden bg-navy-950 p-12 text-white lg:flex lg:flex-col">
        <div className="aurora animate-drift -left-24 -top-24 h-[420px] w-[420px] bg-brand-500/60" />
        <div className="aurora animate-drift-slow bottom-[-120px] right-[-60px] h-[460px] w-[460px] bg-ai-600/60" />
        <div className="grid-fade absolute inset-0" />
        <div className="relative"><Logo dark size={40} /></div>
        <div className="relative mt-auto max-w-[560px]">
          <p className="mb-4 inline-flex items-center gap-2 rounded-full bg-white/10 px-3 py-1.5 text-[12px] font-semibold text-brand-200 ring-1 ring-white/15"><Sparkles className="h-3.5 w-3.5" aria-hidden /> Ambient clinical documentation</p>
          <h2 className="font-display text-[46px] font-extrabold leading-[1.05] tracking-tight">Talk to your patient.<br /><span className="bg-gradient-to-r from-brand-300 via-sky-300 to-ai-400 bg-clip-text text-transparent">The note writes itself.</span></h2>
          <p className="mt-5 max-w-[480px] text-[15.5px] leading-relaxed text-slate-300">Hands-free recording, a structured clinical summary and a SOAP draft ready for your review and signature.</p>

          <div className="mt-10 rounded-3xl bg-white/[0.07] p-5 ring-1 ring-white/15 backdrop-blur-xl">
            <div className="flex items-center gap-3">
              <span className="grid h-9 w-9 place-items-center rounded-xl bg-rose-500"><Mic className="h-4 w-4" aria-hidden /></span>
              <div><p className="text-[13px] font-semibold">Sample encounter · illustrative</p><p className="text-[11.5px] text-slate-400">Synthetic conversation, no real patient</p></div>
              <div className="ml-auto"><Waveform active tone="brand" bars={22} height={26} /></div>
            </div>
            <div className="mt-4 space-y-2 text-[13px]">
              <p className="rounded-xl bg-white/[0.06] px-3.5 py-2.5"><span className="font-semibold text-brand-300">Doctor</span> · How long has the cough been going on?</p>
              <p className="ml-8 rounded-xl bg-brand-500/20 px-3.5 py-2.5 text-slate-100"><span className="font-semibold text-brand-200">Patient</span> · About two weeks, worse at night.</p>
            </div>
            <div className="mt-4 flex items-center gap-2 text-[12px] text-slate-300"><Check className="h-4 w-4 text-emerald-400" aria-hidden /> SOAP draft ready for review<span className="ml-auto rounded-full bg-ai-500/25 px-2.5 py-1 text-[11px] font-semibold text-ai-200">Clinician review required</span></div>
          </div>
        </div>
        <p className="relative mt-10 text-[12px] text-slate-500">Prototype · synthetic data only · not for clinical use</p>
      </section>

      <section className="flex items-center justify-center bg-white px-6 py-12">
        <div className="w-full max-w-[400px] rise">
          <div className="mb-10 lg:hidden"><Logo /></div>
          {children}
        </div>
      </section>
    </div>
  );
}

export function Login() {
  return (
    <AuthLayout>
          <h1 className="text-[30px] font-extrabold text-ink">Welcome back</h1>
          <p className="mt-2 text-[14.5px] text-ink-muted">Sign in with your clinic account.</p>
          <form className="mt-8 space-y-5" onSubmit={(e) => e.preventDefault()}>
            <label className="block"><span className="mb-1.5 block text-[12.5px] font-semibold text-ink-soft">Work email</span>
              <input className="h-12 w-full rounded-xl bg-white px-4 text-[14.5px] ring-1 ring-inset ring-slate-300 transition placeholder:text-slate-400 focus:outline-none focus:ring-2 focus:ring-brand-500" placeholder="name@clinic.org" defaultValue="maya.patel@northbridge.clinic" />
            </label>
            <label className="block"><span className="mb-1.5 flex justify-between text-[12.5px] font-semibold text-ink-soft">Password <a href="#" className="font-medium text-brand-700" onClick={(e) => e.preventDefault()}>Forgot?</a></span>
              <span className="flex h-12 items-center rounded-xl ring-1 ring-inset ring-slate-300 focus-within:ring-2 focus-within:ring-brand-500">
                <input type="password" className="h-full flex-1 rounded-xl bg-transparent px-4 text-[14.5px] focus:outline-none" defaultValue="•••••••••••" aria-label="Password" />
                <Eye className="mr-4 h-[18px] w-[18px] text-slate-400" aria-hidden />
              </span>
            </label>
            <Btn className="h-12 w-full text-[14.5px]" icon={ArrowRight}>Sign in</Btn>
          </form>
          <div className="mt-8 flex items-start gap-3 rounded-2xl bg-slate-50 p-4 ring-1 ring-hairline">
            <Lock className="mt-0.5 h-4 w-4 text-brand-700" aria-hidden />
            <p className="text-[12.5px] leading-relaxed text-ink-muted">This system contains patient information. Access is limited to authorised staff and every access is logged.</p>
          </div>
    </AuthLayout>
  );
}

/* ------------------------------------------------------------------ doctor: today */
const QUEUE: { time: string; name: string; reason: string; age: string; status: string; tone: Tone }[] = [
  { time: "09:00", name: "Eleanor Whitfield", reason: "Diabetes follow-up", age: "67 F", status: "Signed", tone: "ok" },
  { time: "09:30", name: "Marcus Delgado", reason: "Knee pain after fall", age: "45 M", status: "Note ready", tone: "ai" },
  { time: "10:00", name: "Priya Raman", reason: "Cough, two weeks", age: "34 F", status: "In room", tone: "brand" },
  { time: "10:30", name: "Tom Okafor", reason: "Blood pressure review", age: "58 M", status: "Checked in", tone: "info" },
  { time: "11:00", name: "Sofia Marchetti", reason: "New patient · fatigue", age: "29 F", status: "Scheduled", tone: "neutral" },
  { time: "11:30", name: "Walter Kim", reason: "Medication review", age: "74 M", status: "Scheduled", tone: "neutral" },
];

const Stat = ({ icon: Icon, label, value, tone }: { icon: typeof Users; label: string; value: string; tone: string }) => (
  <Card className="p-5">
    <span className={cn("grid h-10 w-10 place-items-center rounded-xl", tone)}><Icon className="h-5 w-5" aria-hidden /></span>
    <p className="tnum mt-4 text-[30px] font-extrabold leading-none text-ink">{value}</p>
    <p className="mt-1.5 text-[12.5px] font-medium text-ink-muted">{label}</p>
  </Card>
);

export function DoctorToday({ ambient }: { ambient: AmbientState }) {
  return (
    <Shell role="Doctor" items={NAV.doctor} active="today" title="Good morning, Dr. Patel" crumbs={["Today", "Saturday 28 November"]} user={DOCTOR} ambient={ambient}>
      <div className="grid gap-4 sm:grid-cols-2 xl:grid-cols-4">
        <Stat icon={Users} label="Patients today" value="8" tone="bg-brand-50 text-brand-700" />
        <Stat icon={Clock} label="Waiting" value="1" tone="bg-sky-50 text-sky-700" />
        <Stat icon={Stethoscope} label="In room" value="1" tone="bg-emerald-50 text-emerald-700" />
        <Stat icon={FileText} label="Notes to sign" value="3" tone="bg-ai-50 text-ai-700" />
      </div>

      <div className="mt-6 grid gap-6 xl:grid-cols-[1.7fr_1fr]">
        <Card>
          <CardHead title="Today's patients" hint="Open a chart, then just say “Hey Asha, start recording”." right={<Badge tone="brand" dot>Live</Badge>} />
          <ul className="divide-y divide-hairline">
            {QUEUE.map((q) => (
              <li key={q.name} className="group flex items-center gap-4 px-5 py-3.5 transition hover:bg-slate-50/80">
                <span className="tnum w-12 text-[13px] font-bold text-ink-soft">{q.time}</span>
                <Avatar name={q.name} size={40} />
                <div className="min-w-0 flex-1"><p className="truncate text-[14.5px] font-semibold text-ink">{q.name} <span className="font-normal text-ink-muted">· {q.age}</span></p><p className="truncate text-[12.5px] text-ink-muted">{q.reason}</p></div>
                <Badge tone={q.tone} dot>{q.status}</Badge>
                <ArrowRight className="h-4 w-4 text-slate-300 transition group-hover:translate-x-0.5 group-hover:text-brand-600" aria-hidden />
              </li>
            ))}
          </ul>
        </Card>

        <div className="space-y-6">
          <Card className="relative overflow-hidden bg-gradient-to-br from-navy-900 to-navy-700 p-5 text-white ring-0">
            <div className="aurora -right-10 -top-10 h-40 w-40 bg-brand-500/50" />
            <p className="relative text-[11px] font-bold uppercase tracking-[0.16em] text-brand-300">Ambient assistant</p>
            <h3 className="relative mt-2 text-[18px] font-extrabold">Hands-free, by voice</h3>
            <ul className="relative mt-4 space-y-2.5 text-[13px] text-slate-200">
              <li className="flex gap-2"><Mic className="mt-0.5 h-4 w-4 shrink-0 text-brand-300" aria-hidden />“Hey Asha, start recording”</li>
              <li className="flex gap-2"><Mic className="mt-0.5 h-4 w-4 shrink-0 text-brand-300" aria-hidden />“Hey Asha, stop recording”</li>
              <li className="flex gap-2"><ShieldCheck className="mt-0.5 h-4 w-4 shrink-0 text-emerald-400" aria-hidden />Only your enrolled voice can control it</li>
            </ul>
          </Card>
          <Card>
            <CardHead title="Notes awaiting your signature" />
            <ul className="space-y-1 px-3 pb-4">
              {[["Marcus Delgado", "Knee pain after fall", "12 min ago"], ["Hannah Berg", "Rash, one week", "Yesterday"], ["Luis Ortega", "Cholesterol review", "Yesterday"]].map(([n, r, t]) => (
                <li key={n} className="flex items-center gap-3 rounded-xl px-2 py-2.5 hover:bg-slate-50"><Avatar name={n} size={34} /><div className="min-w-0 flex-1"><p className="truncate text-[13.5px] font-semibold text-ink">{n}</p><p className="truncate text-[12px] text-ink-muted">{r}</p></div><span className="text-[11.5px] text-ink-faint">{t}</span></li>
              ))}
            </ul>
          </Card>
        </div>
      </div>
    </Shell>
  );
}

/* ------------------------------------------------------------------ patient chart + live encounter */
function PatientBanner() {
  return (
    <div className="sticky top-[72px] z-10 -mx-5 mb-6 border-b border-hairline bg-white/90 px-5 py-4 backdrop-blur-xl lg:-mx-8 lg:px-8">
      <div className="flex flex-wrap items-center gap-x-8 gap-y-3">
        <div className="flex items-center gap-3.5"><Avatar name="Priya Raman" size={52} /><div><h2 className="text-[19px] font-extrabold text-ink">Priya Raman</h2><p className="tnum text-[12.5px] text-ink-muted">34 y · Female · DOB 14 Mar 1992</p></div></div>
        <dl className="flex flex-wrap gap-x-8 gap-y-2 text-[12.5px]">
          <div><dt className="text-ink-muted">MRN</dt><dd className="tnum font-bold text-ink">PAT-100248</dd></div>
          <div><dt className="text-ink-muted">Insurance</dt><dd className="font-bold text-ink">Aetna PPO</dd></div>
          <div><dt className="text-ink-muted">Primary physician</dt><dd className="font-bold text-ink">Dr. Maya Patel</dd></div>
        </dl>
        <div className="ml-auto flex flex-wrap items-center gap-2">
          <Badge tone="bad"><AlertTriangle className="h-3 w-3" aria-hidden /> Allergy: penicillin</Badge>
          <Badge tone="ok" dot>Recording consent valid</Badge>
        </div>
      </div>
    </div>
  );
}

const LINES: [string, string][] = [
  ["Doctor", "Tell me about the cough. When did it start?"],
  ["Patient", "About two weeks ago. It's worse at night and I wake up with it."],
  ["Doctor", "Any fever, shortness of breath or chest pain?"],
  ["Patient", "A bit of a fever the first few days. No chest pain."],
];

export function PatientChart({ ambient }: { ambient: AmbientState }) {
  const live = ambient === "recording";
  return (
    <Shell role="Doctor" items={NAV.doctor} active="patients" title="Patient chart" crumbs={["My patients", "Priya Raman"]} user={DOCTOR} ambient={ambient}>
      <PatientBanner />
      <div className="grid gap-6 xl:grid-cols-[1.5fr_1fr]">
        <div className="space-y-6">
          <Card className={cn("overflow-hidden", live && "ring-2 ring-rose-300")}>
            <div className={cn("flex items-center gap-4 px-5 py-4", live ? "bg-rose-50" : ambient === "processing" ? "bg-ai-50" : "bg-slate-50")}>
              <span className={cn("grid h-11 w-11 place-items-center rounded-2xl text-white", live ? "rec-pulse bg-rose-500" : ambient === "processing" ? "bg-ai-600" : "bg-brand-600")}>{ambient === "processing" ? <Sparkles className="h-5 w-5" aria-hidden /> : <Mic className="h-5 w-5" aria-hidden />}</span>
              <div>
                <p className="text-[15px] font-extrabold text-ink">{live ? "Encounter in progress" : ambient === "processing" ? "Preparing the note" : "Ready to listen"}</p>
                <p className="text-[12.5px] text-ink-muted">{live ? "Recording is hands-free. Say “Hey Asha, stop recording” when the visit is over." : ambient === "processing" ? "Transcript, structure and SOAP draft are being prepared." : "Say “Hey Asha, start recording” to begin this encounter."}</p>
              </div>
              <div className="ml-auto hidden sm:block"><Waveform active={live || ambient === "processing"} tone={live ? "rec" : ambient === "processing" ? "ai" : "brand"} bars={30} height={30} /></div>
            </div>
            <div className="px-5 py-4">
              <p className="mb-3 text-[11px] font-bold uppercase tracking-[0.14em] text-ink-faint">Live transcript</p>
              <div className="space-y-2.5">
                {(live || ambient === "processing" ? LINES : LINES.slice(0, 0)).map(([who, text], i) => (
                  <p key={i} className={cn("max-w-[88%] rounded-2xl px-4 py-2.5 text-[13.5px] leading-relaxed", who === "Doctor" ? "bg-slate-100 text-ink" : "ml-auto bg-brand-50 text-brand-900")}><span className="mr-1.5 text-[11.5px] font-bold uppercase tracking-wide text-ink-muted">{who}</span>{text}</p>
                ))}
                {!(live || ambient === "processing") && <p className="rounded-2xl border border-dashed border-slate-300 px-4 py-6 text-center text-[13px] text-ink-muted">The conversation will appear here while the visit is recorded.</p>}
              </div>
            </div>
          </Card>

          <Card>
            <CardHead title="Encounter history" hint="Earlier visits are read-only." />
            <ol className="relative mx-5 mb-5 border-l border-hairline pl-6">
              {[["12 Sep 2026", "Annual physical", "Signed by Dr. Patel", "ok"], ["03 Mar 2026", "Seasonal allergies", "Signed by Dr. Patel", "ok"]].map(([d, t, s]) => (
                <li key={d} className="relative pb-5 last:pb-0"><span className="absolute -left-[31px] top-1 h-3 w-3 rounded-full bg-white ring-4 ring-brand-200" /><p className="tnum text-[12px] font-semibold text-ink-muted">{d}</p><p className="text-[14.5px] font-bold text-ink">{t}</p><p className="text-[12.5px] text-ink-muted">{s}</p></li>
              ))}
            </ol>
          </Card>
        </div>

        <div className="space-y-6">
          <Card>
            <CardHead title="Reason for visit" />
            <p className="px-5 pb-5 text-[14px] leading-relaxed text-ink-soft">Cough for two weeks, worse at night. Booked by the front desk at 09:12.</p>
          </Card>
          <Card>
            <CardHead title="Known conditions" />
            <div className="flex flex-wrap gap-2 px-5 pb-5"><Badge tone="neutral">Asthma</Badge><Badge tone="neutral">Seasonal allergies</Badge></div>
          </Card>
          <Card>
            <CardHead title="Visit checklist" />
            <ul className="space-y-3 px-5 pb-5">
              <CheckRow>Identity confirmed at the front desk</CheckRow>
              <CheckRow>Recording consent on file (v2.1)</CheckRow>
              <CheckRow>Insurance verified</CheckRow>
            </ul>
          </Card>
        </div>
      </div>
    </Shell>
  );
}

/* ------------------------------------------------------------------ review & sign */
const SOAP = [
  ["S", "Subjective", "34-year-old woman with a two-week cough, worse at night. Brief fever in the first days. Denies chest pain."],
  ["O", "Objective", "Temperature 37.1 °C. Heart rate 78. Oxygen saturation 98 %. Chest clear to auscultation."],
  ["A", "Assessment", "Likely post-viral cough. Asthma may contribute at night."],
  ["P", "Plan", "Trial of inhaled bronchodilator. Review in two weeks, sooner if breathless."],
] as const;

export function ReviewSign() {
  return (
    <Shell role="Doctor" items={NAV.doctor} active="sign" title="Review and sign" crumbs={["Notes to sign", "Priya Raman · 28 Nov"]} user={DOCTOR} ambient="listening">
      <div className="grid gap-6 xl:grid-cols-[1fr_1.25fr]">
        <Card className="h-fit">
          <CardHead title="Transcript" hint="Select a line in the note to see where it was said." />
          <div className="space-y-2.5 px-5 pb-5">
            {LINES.map(([who, text], i) => (
              <p key={i} className={cn("rounded-xl px-3.5 py-2.5 text-[13.5px] leading-relaxed", i === 1 ? "bg-amber-50 ring-1 ring-amber-200" : "bg-slate-50")}><span className="mr-1.5 text-[11.5px] font-bold uppercase text-ink-muted">{who}</span>{text}</p>
            ))}
          </div>
        </Card>
        <div className="space-y-6">
          <Card>
            <div className="flex items-center gap-3 border-b border-hairline px-5 py-4">
              <span className="grid h-10 w-10 place-items-center rounded-xl bg-ai-50 text-ai-700"><FileText className="h-5 w-5" aria-hidden /></span>
              <div><h3 className="text-[15.5px] font-extrabold text-ink">SOAP note</h3><p className="text-[12.5px] text-ink-muted">Draft · not part of the record until you sign</p></div>
              <div className="ml-auto"><Badge tone="ai" dot>AI draft</Badge></div>
            </div>
            <div className="divide-y divide-hairline">
              {SOAP.map(([k, t, body]) => (
                <div key={k} className="flex gap-4 px-5 py-4">
                  <span className="grid h-9 w-9 shrink-0 place-items-center rounded-xl bg-gradient-to-br from-brand-500 to-brand-700 text-[15px] font-extrabold text-white">{k}</span>
                  <div><p className="text-[11px] font-bold uppercase tracking-[0.14em] text-ink-faint">{t}</p><p className="mt-1 text-[14px] leading-relaxed text-ink">{body}</p></div>
                </div>
              ))}
            </div>
          </Card>
          <Card className="ring-amber-200">
            <div className="flex items-start gap-3 px-5 py-4"><AlertTriangle className="mt-0.5 h-5 w-5 text-amber-600" aria-hidden /><div><p className="text-[14px] font-bold text-ink">Before you sign</p><ul className="mt-2 space-y-1.5 text-[13px] text-ink-soft"><li>• Temperature was not stated aloud; confirm against the vitals entered.</li><li>• Bronchodilator name was not said; the plan keeps it generic.</li></ul></div></div>
          </Card>
          <div className="flex items-center justify-between rounded-2xl bg-navy-900 px-5 py-4 text-white">
            <p className="text-[13px] text-slate-300">Review the note, edit if needed, then sign. Signed notes are locked.</p>
            <div className="flex gap-2"><Btn variant="ghost" className="bg-white/10 text-white ring-white/20 hover:bg-white/15">Edit</Btn><Btn icon={Check}>Sign note</Btn></div>
          </div>
        </div>
      </div>
    </Shell>
  );
}

export { CalendarClock };
