import { Navigate, Route, Routes } from "react-router-dom";
import { AiPage } from "./ai";
import { AuditPage } from "./audit";
import { ConsentsPage } from "./consents";
import { DashboardPage } from "./dashboard";
import { PatientsPage } from "./patients";
import { ReferralsPage } from "./referrals";
import { UsersPage } from "./users";

export function AdminRoutes() {
  return (
    <Routes>
      <Route index element={<DashboardPage />} />
      <Route path="users" element={<UsersPage />} />
      <Route path="patients" element={<PatientsPage />} />
      <Route path="referrals" element={<ReferralsPage />} />
      <Route path="consents" element={<ConsentsPage />} />
      <Route path="audit" element={<AuditPage />} />
      <Route path="ai" element={<AiPage />} />
      <Route path="roles" element={<Navigate to="/admin/users" replace />} />
      <Route path="activity" element={<Navigate to="/admin/audit" replace />} />
      <Route path="*" element={<Navigate to="/admin" replace />} />
    </Routes>
  );
}
