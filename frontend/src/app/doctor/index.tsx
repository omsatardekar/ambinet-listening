import { Navigate, Route, Routes } from "react-router-dom";
import { ActivePage } from "./active";
import { AnalyticsPage } from "./analytics";
import { AppointmentsPage } from "./appointments";
import { DashboardPage } from "./dashboard";
import { HistoryPage } from "./history";
import { DoctorFrame } from "./layout";
import { NotesPage } from "./notes";
import { ChartPage, MyPatientsPage } from "./patients";
import { ReferralsPage } from "./referrals";
import { TasksPage } from "./tasks";
import { VisitPage } from "./visit";

export function DoctorRoutes() {
  return (
    <Routes>
      <Route element={<DoctorFrame />}>
        <Route index element={<DashboardPage />} />
        <Route path="patients" element={<MyPatientsPage />} />
        <Route path="patients/:id" element={<ChartPage />} />
        <Route path="active" element={<ActivePage />} />
        <Route path="visit/:id" element={<VisitPage />} />
        <Route path="notes" element={<NotesPage />} />
        <Route path="history" element={<HistoryPage />} />
        <Route path="referrals" element={<ReferralsPage />} />
        <Route path="tasks" element={<TasksPage />} />
        <Route path="analytics" element={<AnalyticsPage />} />
        <Route path="appointments" element={<AppointmentsPage />} />
        <Route path="*" element={<Navigate to="/doctor" replace />} />
      </Route>
    </Routes>
  );
}
