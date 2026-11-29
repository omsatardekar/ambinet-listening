import { useEffect, useState } from "react";
import { useNavigate } from "react-router-dom";
import { ArrowRight } from "lucide-react";
import { api } from "../api";
import { ErrorBox, Spinner } from "../components";
import { relativeDay } from "../lib";
import { Avatar, Card } from "../../mock/ui";
import { DoctorLayout } from "./layout";
import { EncBadge } from "./shared";
import type { EncounterBrief } from "./types";

/** Every visit of this doctor that is not finished yet: drafts to sign first, then visits still being recorded or prepared. */
export function NotesPage() {
  const navigate = useNavigate();
  const [rows, setRows] = useState<EncounterBrief[] | null>(null);
  const [error, setError] = useState<string | null>(null);
  useEffect(() => { api<EncounterBrief[]>("/api/doctor/notes-to-sign").then(setRows).catch((e: unknown) => setError(e instanceof Error ? e.message : "Could not load your notes.")); }, []);
  const order = { review: 0, processing: 1, in_progress: 2 } as Record<string, number>;
  const sorted = rows ? [...rows].sort((a, b) => (order[a.status] ?? 9) - (order[b.status] ?? 9)) : null;
  return (
    <DoctorLayout title="Notes to sign" crumbs={["Notes to sign"]}>
      {error && <ErrorBox message={error} />}
      {!sorted ? <Spinner /> : sorted.length === 0 ? <Card className="p-10 text-center text-[14px] text-ink-muted">Nothing is waiting. Finished notes are in each patient's chart.</Card> : (
        <Card className="divide-y divide-hairline">
          {sorted.map((e) => (
            <button key={e.id} type="button" onClick={() => navigate(`/doctor/visit/${e.id}`)} className="group flex w-full items-center gap-4 px-5 py-4 text-left transition hover:bg-slate-50/80">
              <Avatar name={e.patient?.name ?? "?"} size={42} />
              <div className="min-w-0 flex-1"><p className="truncate text-[14.5px] font-semibold text-ink">{e.patient?.name}</p><p className="truncate text-[12.5px] text-ink-muted">{e.chief_complaint || e.reason || "Visit"} · {relativeDay(e.started_at)}</p></div>
              <EncBadge status={e.status} /><ArrowRight className="h-4 w-4 text-slate-300 transition group-hover:translate-x-0.5 group-hover:text-brand-600" aria-hidden />
            </button>
          ))}
        </Card>
      )}
    </DoctorLayout>
  );
}
