import { useCallback, useEffect, useState } from "react";
import { useNavigate } from "react-router-dom";
import { api } from "../api";
import { ErrorBox, Spinner } from "../components";
import { addDays, fmtDay, localDateKey, parseDateKey, relativeDay } from "../lib";
import { Badge, Card, CardHead } from "../../mock/ui";
import { DoctorLayout } from "./layout";
import { Row } from "./today";
import { useStartVisit } from "./shared";
import type { Today } from "./types";

/** The next seven days of this doctor's appointments, grouped by day. */
export function AppointmentsPage() {
  const navigate = useNavigate();
  const visit = useStartVisit();
  const [data, setData] = useState<Today | null>(null);
  const [error, setError] = useState<string | null>(null);
  const first = localDateKey(new Date());
  const load = useCallback(() => {
    const start = parseDateKey(first).toISOString(), end = parseDateKey(addDays(first, 7)).toISOString();
    api<Today>(`/api/doctor/today?start=${encodeURIComponent(start)}&end=${encodeURIComponent(end)}`).then((d) => { setData(d); setError(null); }).catch((e: unknown) => setError(e instanceof Error ? e.message : "Could not load your appointments."));
  }, [first]);
  useEffect(() => { load(); const t = window.setInterval(load, 30000); return () => window.clearInterval(t); }, [load]);

  const days = new Map<string, Today["appointments"]>();
  data?.appointments.forEach((a) => { const k = localDateKey(new Date(a.scheduled_at)); days.set(k, [...(days.get(k) ?? []), a]); });
  return (
    <DoctorLayout title="Appointments" crumbs={["Dashboard", "Appointments"]} active="dashboard">
      {visit.toastNode}
      {error && <div className="mb-5"><ErrorBox message={error} onRetry={load} /></div>}
      {!data ? <Spinner label="Loading your appointments…" /> : days.size === 0 ? <Card className="p-10 text-center text-[14px] text-ink-muted">Nothing is booked for you in the next seven days.</Card> : (
        <div className="space-y-6">
          {[...days.entries()].map(([k, rows]) => (
            <Card key={k}>
              <CardHead title={`${relativeDay(parseDateKey(k).toISOString())} · ${fmtDay(k)}`} right={<Badge tone="brand">{rows.length} {rows.length === 1 ? "patient" : "patients"}</Badge>} />
              <ul className="divide-y divide-hairline">{rows.map((a) => <Row key={a.id} a={a} visit={visit} onOpen={() => navigate(`/doctor/patients/${a.patient.id}`)} />)}</ul>
            </Card>
          ))}
        </div>
      )}
    </DoctorLayout>
  );
}
