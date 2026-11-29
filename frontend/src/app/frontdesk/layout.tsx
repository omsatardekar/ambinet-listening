import type { ReactNode } from "react";
import { useLocation, useNavigate } from "react-router-dom";
import { CalendarDays, FileSignature, LayoutDashboard, LogIn, Search, UserPlus } from "lucide-react";
import { useAuth } from "../auth";
import { Shell, type NavItem } from "../../mock/ui";

const ITEMS: (NavItem & { path: string })[] = [
  { id: "dashboard", label: "Dashboard", icon: LayoutDashboard, path: "/front-desk" },
  { id: "register", label: "Register patient", icon: UserPlus, path: "/front-desk/register" },
  { id: "patients", label: "Find a patient", icon: Search, path: "/front-desk/patients" },
  { id: "checkin", label: "Check-in", icon: LogIn, path: "/front-desk/check-in" },
  { id: "consents", label: "Consents", icon: FileSignature, path: "/front-desk/consents" },
  { id: "appointments", label: "Appointments", icon: CalendarDays, path: "/front-desk/appointments" },
];

export function FrontDeskLayout({ title, crumbs, children }: { title: string; crumbs: string[]; children: ReactNode }) {
  const { user, logout } = useAuth();
  const navigate = useNavigate();
  const { pathname } = useLocation();
  if (!user) return null;
  const active = ITEMS.slice(1).find((i) => pathname.startsWith(i.path))?.id ?? "dashboard";
  return (
    <Shell role="Front desk" items={ITEMS} active={active} title={title} crumbs={crumbs} user={{ name: user.full_name, sub: user.staff_code ? `Front desk · ${user.staff_code}` : "Front desk" }} search={false}
      onNav={(id) => navigate(ITEMS.find((i) => i.id === id)!.path)} onSignOut={() => void logout().then(() => navigate("/login", { replace: true }))}>
      {children}
    </Shell>
  );
}
