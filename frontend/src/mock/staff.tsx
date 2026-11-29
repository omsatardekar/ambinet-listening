import { Check, ChevronRight, KeyRound, Phone, Plus, Search, ShieldCheck, UserPlus } from "lucide-react";
import { Avatar, Badge, Btn, Card, CardHead, Field, NAV, Shell, cn, type Tone } from "./ui";

const FRONT = { name: "Jordan Ellis", sub: "Front desk" };
const ADMIN = { name: "Sam Rivera", sub: "Administrator" };

/* ------------------------------------------------------------------ front desk */
const COLUMNS: { title: string; tone: Tone; items: [string, string, string][] }[] = [
  { title: "Scheduled", tone: "neutral", items: [["11:00", "Sofia Marchetti", "Dr. Patel · new patient"], ["11:30", "Walter Kim", "Dr. Patel"], ["11:45", "Aisha Bello", "Dr. Nguyen"]] },
  { title: "Checked in", tone: "info", items: [["10:30", "Tom Okafor", "Dr. Patel · waiting 6 min"], ["10:40", "Grace Liu", "Dr. Nguyen · waiting 2 min"]] },
  { title: "With doctor", tone: "brand", items: [["10:00", "Priya Raman", "Dr. Patel · Room 2"], ["09:50", "Daniel Moore", "Dr. Nguyen · Room 4"]] },
  { title: "Completed", tone: "ok", items: [["09:00", "Eleanor Whitfield", "Dr. Patel"], ["09:30", "Marcus Delgado", "Dr. Patel"]] },
];

export function FrontDesk() {
  return (
    <Shell role="Front desk" items={NAV.front} active="desk" title="Front desk" crumbs={["Today", "Northbridge Family Clinic"]} user={FRONT}>
      <div className="grid gap-6 xl:grid-cols-[1fr_340px]">
        <div>
          <div className="mb-4 flex flex-wrap items-center gap-3">
            <label className="flex h-12 min-w-[280px] flex-1 items-center gap-3 rounded-2xl bg-white px-4 text-[14px] text-ink-muted shadow-soft ring-1 ring-hairline"><Search className="h-[18px] w-[18px]" aria-hidden /> Find a patient by name, date of birth or ID</label>
            <Btn icon={UserPlus}>New patient</Btn>
          </div>
          <div className="grid gap-4 md:grid-cols-2 2xl:grid-cols-4">
            {COLUMNS.map((c) => (
              <div key={c.title} className="rounded-2xl bg-slate-100/70 p-3 ring-1 ring-hairline">
                <div className="mb-3 flex items-center justify-between px-1.5"><p className="text-[13px] font-extrabold text-ink">{c.title}</p><Badge tone={c.tone}>{c.items.length}</Badge></div>
                <div className="space-y-2.5">
                  {c.items.map(([t, n, s]) => (
                    <div key={n} className="rounded-xl bg-white p-3.5 shadow-soft ring-1 ring-hairline transition hover:-translate-y-0.5 hover:shadow-lift">
                      <div className="flex items-center gap-3"><Avatar name={n} size={34} /><div className="min-w-0"><p className="truncate text-[13.5px] font-bold text-ink">{n}</p><p className="tnum text-[11.5px] text-ink-muted">{t}</p></div></div>
                      <p className="mt-2.5 text-[12px] text-ink-soft">{s}</p>
                    </div>
                  ))}
                </div>
              </div>
            ))}
          </div>
        </div>
        <div className="space-y-6">
          <Card>
            <CardHead title="Arrivals today" />
            <div className="grid grid-cols-3 gap-3 px-5 pb-5 text-center">
              {[["18", "Booked"], ["9", "Arrived"], ["2", "Waiting"]].map(([v, l]) => (<div key={l} className="rounded-xl bg-slate-50 py-3 ring-1 ring-hairline"><p className="tnum text-[24px] font-extrabold text-ink">{v}</p><p className="text-[11.5px] text-ink-muted">{l}</p></div>))}
            </div>
          </Card>
          <Card>
            <CardHead title="Needs attention" />
            <ul className="space-y-2 px-3 pb-4 text-[13px]">
              {[["Sofia Marchetti", "Consent not signed yet", "warn"], ["Walter Kim", "Insurance card expired", "bad"], ["Aisha Bello", "Phone number missing", "warn"]].map(([n, m, t]) => (
                <li key={n} className="flex items-center gap-3 rounded-xl px-2 py-2 hover:bg-slate-50"><Avatar name={n} size={32} /><div className="min-w-0 flex-1"><p className="truncate font-semibold text-ink">{n}</p><p className="truncate text-[12px] text-ink-muted">{m}</p></div><Badge tone={t as Tone}>{t === "bad" ? "Fix" : "Open"}</Badge></li>
              ))}
            </ul>
          </Card>
        </div>
      </div>
    </Shell>
  );
}

/* ------------------------------------------------------------------ register + consent */
const STEPS = ["Patient", "Insurance", "Consent", "Schedule"];

export function Register() {
  const current = 2;
  return (
    <Shell role="Front desk" items={NAV.front} active="register" title="Register patient" crumbs={["Patients", "New registration"]} user={FRONT}>
      <ol className="mb-6 flex flex-wrap items-center gap-2">
        {STEPS.map((s, i) => (
          <li key={s} className="flex items-center gap-2">
            <span className={cn("flex items-center gap-2.5 rounded-full py-1.5 pl-1.5 pr-4 text-[13px] font-bold ring-1", i < current ? "bg-emerald-50 text-emerald-800 ring-emerald-200" : i === current ? "bg-navy-900 text-white ring-navy-900 shadow-lift" : "bg-white text-ink-muted ring-hairline")}>
              <span className={cn("grid h-7 w-7 place-items-center rounded-full text-[12px]", i < current ? "bg-emerald-500 text-white" : i === current ? "bg-brand-500 text-white" : "bg-slate-100")}>{i < current ? <Check className="h-3.5 w-3.5" aria-hidden /> : i + 1}</span>{s}
            </span>
            {i < STEPS.length - 1 && <ChevronRight className="h-4 w-4 text-slate-300" aria-hidden />}
          </li>
        ))}
      </ol>

      <div className="grid gap-6 xl:grid-cols-[1.4fr_1fr]">
        <Card>
          <CardHead title="Recording consent" hint="Required before any visit can be recorded. The patient reads and signs." right={<Badge tone="brand">Version 2.1</Badge>} />
          <div className="mx-5 rounded-2xl bg-slate-50 p-5 text-[13.5px] leading-relaxed text-ink-soft ring-1 ring-hairline">
            <p className="font-bold text-ink">Consent to audio recording for clinical documentation</p>
            <p className="mt-2">I agree that my visit with the clinician may be audio-recorded so that a written clinical note can be prepared. I understand that:</p>
            <ul className="mt-2 list-disc space-y-1 pl-5"><li>The recording and the note are part of my confidential health record.</li><li>My clinician reviews and signs the note before it is final.</li><li>I may withdraw this consent at any time by telling the front desk.</li></ul>
          </div>
          <div className="grid gap-4 p-5 sm:grid-cols-2">
            <div>
              <span className="mb-1.5 block text-[12px] font-semibold text-ink-soft">Patient signature</span>
              <div className="grid h-[132px] place-items-center rounded-2xl border-2 border-dashed border-slate-300 bg-white"><span className="text-[40px] text-ink" style={{ fontFamily: "'Brush Script MT', 'Segoe Script', cursive" }}>Priya Raman</span></div>
              <p className="mt-1.5 text-[11.5px] text-ink-muted">Signed on a tablet · 28 Nov 2026, 09:14</p>
            </div>
            <div className="space-y-4">
              <Field label="Printed name" value="Priya Raman" />
              <Field label="Witnessed by" value="Jordan Ellis (front desk)" />
            </div>
          </div>
          <div className="flex items-center justify-between border-t border-hairline px-5 py-4"><Btn variant="ghost">Back</Btn><Btn icon={ChevronRight}>Save and continue</Btn></div>
        </Card>

        <div className="space-y-6">
          <Card>
            <CardHead title="Patient summary" />
            <div className="flex items-center gap-3.5 px-5 pb-4"><Avatar name="Priya Raman" size={52} /><div><p className="text-[16px] font-extrabold text-ink">Priya Raman</p><p className="tnum text-[12.5px] text-ink-muted">DOB 14 Mar 1992 · Female</p></div></div>
            <dl className="space-y-3 border-t border-hairline px-5 py-4 text-[13px]">
              <div className="flex justify-between"><dt className="text-ink-muted">Patient ID</dt><dd className="tnum font-bold text-ink">PAT-100248</dd></div>
              <div className="flex justify-between"><dt className="text-ink-muted">Phone</dt><dd className="tnum font-bold text-ink">(617) 555-0142</dd></div>
              <div className="flex justify-between"><dt className="text-ink-muted">Insurance</dt><dd className="font-bold text-ink">Aetna PPO · verified</dd></div>
            </dl>
          </Card>
          <Card className="bg-gradient-to-br from-brand-50 to-white">
            <div className="flex gap-3 p-5"><ShieldCheck className="h-5 w-5 shrink-0 text-brand-700" aria-hidden /><p className="text-[12.5px] leading-relaxed text-ink-soft">The front desk sees registration, insurance and consent. Clinical notes and recordings are visible to the treating clinician only.</p></div>
          </Card>
        </div>
      </div>
    </Shell>
  );
}

/* ------------------------------------------------------------------ admin */
const USERS: [string, string, string, string, string, Tone][] = [
  ["Dr. Maya Patel", "maya.patel@northbridge.clinic", "Doctor", "Today, 08:41", "Active", "ok"],
  ["Dr. Linh Nguyen", "linh.nguyen@northbridge.clinic", "Doctor", "Today, 08:12", "Active", "ok"],
  ["Jordan Ellis", "jordan.ellis@northbridge.clinic", "Receptionist", "Today, 07:58", "Active", "ok"],
  ["Casey Morgan", "casey.morgan@northbridge.clinic", "Receptionist", "Never", "Invited", "warn"],
  ["Sam Rivera", "sam.rivera@northbridge.clinic", "Administrator", "Today, 08:30", "Active", "ok"],
  ["Dr. Omar Haddad", "omar.haddad@northbridge.clinic", "Doctor", "12 Nov", "Deactivated", "neutral"],
];
const ROLE_TONE: Record<string, Tone> = { Doctor: "brand", Receptionist: "info", Administrator: "ai" };

export function Admin() {
  return (
    <Shell role="Administration" items={NAV.admin} active="users" title="Users" crumbs={["Administration", "Users"]} user={ADMIN}>
      <div className="mb-6 grid gap-4 sm:grid-cols-3">
        {[["Doctors", "2", "bg-brand-50 text-brand-700"], ["Front desk", "2", "bg-sky-50 text-sky-700"], ["Administrators", "1", "bg-ai-50 text-ai-700"]].map(([l, v, t]) => (
          <Card key={l} className="flex items-center gap-4 p-5"><span className={cn("grid h-12 w-12 place-items-center rounded-2xl text-[20px] font-extrabold", t)}>{v}</span><div><p className="text-[14px] font-bold text-ink">{l}</p><p className="text-[12.5px] text-ink-muted">active accounts</p></div></Card>
        ))}
      </div>
      <div className="grid gap-6 xl:grid-cols-[1.8fr_1fr]">
        <Card>
          <CardHead title="Accounts" hint="New users get a temporary password and must change it at first sign-in." right={<Btn icon={Plus}>Add user</Btn>} />
          <div className="overflow-x-auto">
            <table className="w-full min-w-[640px] text-left text-[13.5px]">
              <thead><tr className="border-y border-hairline bg-slate-50 text-[11px] font-bold uppercase tracking-[0.12em] text-ink-muted"><th className="px-5 py-3">User</th><th className="px-3 py-3">Role</th><th className="px-3 py-3">Last sign-in</th><th className="px-3 py-3">Status</th><th className="px-5 py-3" /></tr></thead>
              <tbody className="divide-y divide-hairline">
                {USERS.map(([n, e, r, l, s, t]) => (
                  <tr key={e} className="transition hover:bg-slate-50/70">
                    <td className="px-5 py-3.5"><div className="flex items-center gap-3"><Avatar name={n} size={38} /><div className="min-w-0"><p className="truncate font-semibold text-ink">{n}</p><p className="truncate text-[12px] text-ink-muted">{e}</p></div></div></td>
                    <td className="px-3 py-3.5"><Badge tone={ROLE_TONE[r]}>{r}</Badge></td>
                    <td className="tnum px-3 py-3.5 text-ink-soft">{l}</td>
                    <td className="px-3 py-3.5"><Badge tone={t} dot>{s}</Badge></td>
                    <td className="px-5 py-3.5 text-right"><button type="button" className="inline-flex items-center gap-1.5 rounded-lg px-2.5 py-1.5 text-[12.5px] font-semibold text-brand-700 hover:bg-brand-50"><KeyRound className="h-3.5 w-3.5" aria-hidden /> Reset</button></td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </Card>
        <Card>
          <CardHead title="Recent activity" hint="Who did what, automatically recorded." />
          <ol className="relative mx-5 mb-5 border-l border-hairline pl-5">
            {[["08:41", "Dr. Maya Patel signed in"], ["08:30", "Sam Rivera created account for Casey Morgan"], ["08:12", "Dr. Linh Nguyen opened chart PAT-100231"], ["07:58", "Jordan Ellis registered PAT-100248"], ["07:55", "Jordan Ellis collected consent v2.1 for PAT-100248"]].map(([t, m]) => (
              <li key={t + m} className="relative pb-4 last:pb-0"><span className="absolute -left-[25px] top-1.5 h-2.5 w-2.5 rounded-full bg-brand-500 ring-4 ring-brand-100" /><p className="tnum text-[11.5px] font-semibold text-ink-faint">{t}</p><p className="text-[13px] text-ink-soft">{m}</p></li>
            ))}
          </ol>
          <div className="mx-5 mb-5 flex items-center gap-2 rounded-xl bg-slate-50 px-3.5 py-3 text-[12.5px] text-ink-muted ring-1 ring-hairline"><Phone className="h-4 w-4" aria-hidden /> Help desk and support contacts live in Settings.</div>
        </Card>
      </div>
    </Shell>
  );
}
