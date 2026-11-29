import { Navigate, Route, Routes } from "react-router-dom";
import { AppointmentsPage } from "./board";
import { CheckInPage } from "./checkin";
import { ConsentsPage } from "./consents";
import { DashboardPage } from "./dashboard";
import { PatientPage, PatientsPage } from "./patients";
import { RegisterPage } from "./register";

export function FrontDeskRoutes() {
  return (
    <Routes>
      <Route index element={<DashboardPage />} />
      <Route path="register" element={<RegisterPage />} />
      <Route path="patients" element={<PatientsPage />} />
      <Route path="patients/:id" element={<PatientPage />} />
      <Route path="check-in" element={<CheckInPage />} />
      <Route path="consents" element={<ConsentsPage />} />
      <Route path="appointments" element={<AppointmentsPage />} />
      <Route path="schedule" element={<Navigate to="/front-desk/appointments" replace />} />
      <Route path="*" element={<Navigate to="/front-desk" replace />} />
    </Routes>
  );
}
