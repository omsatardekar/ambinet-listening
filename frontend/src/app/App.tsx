import { Navigate, Route, Routes } from "react-router-dom";
import { HOME, RequireRole, useAuth } from "./auth";
import { ChangePasswordPage } from "./pages/ChangePasswordPage";
import { FrontDeskRoutes } from "./frontdesk";
import { AdminRoutes } from "./admin";
import { DoctorRoutes } from "./doctor";
import { LoginPage } from "./pages/LoginPage";

function Root() {
  const { user, loading } = useAuth();
  if (loading) return <div className="grid min-h-screen place-items-center text-sm text-ink-muted" role="status">Loading…</div>;
  if (!user) return <Navigate to="/login" replace />;
  return <Navigate to={user.must_change_password ? "/change-password" : HOME[user.role]} replace />;
}

export function App() {
  return (
    <Routes>
      <Route path="/" element={<Root />} />
      <Route path="/login" element={<LoginPage />} />
      <Route path="/change-password" element={<ChangePasswordPage />} />
      <Route path="/doctor/*" element={<RequireRole roles={["doctor"]}><DoctorRoutes /></RequireRole>} />
      <Route path="/front-desk/*" element={<RequireRole roles={["receptionist"]}><FrontDeskRoutes /></RequireRole>} />
      <Route path="/admin/*" element={<RequireRole roles={["admin"]}><AdminRoutes /></RequireRole>} />
      <Route path="*" element={<Navigate to="/" replace />} />
    </Routes>
  );
}
