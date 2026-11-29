import { createContext, useCallback, useContext, useEffect, useMemo, useState, type ReactNode } from "react";
import { Navigate, useLocation } from "react-router-dom";
import { api, ApiError } from "./api";

export type Role = "admin" | "receptionist" | "doctor";
export type User = { id: string; email: string; full_name: string; role: Role; specialty: string | null; must_change_password: boolean; staff_code?: string | null; permissions?: string[] };

export const HOME: Record<Role, string> = { admin: "/admin", receptionist: "/front-desk", doctor: "/doctor" };

type AuthState = {
  user: User | null;
  loading: boolean;
  notice: string | null;
  login: (email: string, password: string) => Promise<User>;
  logout: () => Promise<void>;
  changePassword: (current: string, next: string) => Promise<User>;
};

const Ctx = createContext<AuthState | null>(null);

export function AuthProvider({ children }: { children: ReactNode }) {
  const [user, setUser] = useState<User | null>(null);
  const [loading, setLoading] = useState(true);
  const [notice, setNotice] = useState<string | null>(null);

  useEffect(() => {
    let active = true;
    api<User>("/api/auth/me")
      .then((u) => active && setUser(u))
      .catch(() => active && setUser(null))
      .finally(() => active && setLoading(false));
    const expired = () => { setUser(null); setNotice("Your session ended. Please sign in again."); };
    window.addEventListener("auth:expired", expired);
    return () => { active = false; window.removeEventListener("auth:expired", expired); };
  }, []);

  const login = useCallback(async (email: string, password: string) => {
    const u = await api<User>("/api/auth/login", { body: { email, password } });
    setNotice(null);
    setUser(u);
    return u;
  }, []);
  const logout = useCallback(async () => {
    try { await api("/api/auth/logout", { method: "POST", body: {} }); } catch (e) { if (!(e instanceof ApiError)) throw e; }
    setUser(null);
  }, []);
  const changePassword = useCallback(async (current: string, next: string) => {
    const u = await api<User>("/api/auth/change-password", { body: { current_password: current, new_password: next } });
    setUser(u);
    return u;
  }, []);

  const value = useMemo(() => ({ user, loading, notice, login, logout, changePassword }), [user, loading, notice, login, logout, changePassword]);
  return <Ctx.Provider value={value}>{children}</Ctx.Provider>;
}

export function useAuth(): AuthState {
  const v = useContext(Ctx);
  if (!v) throw new Error("useAuth must be used inside AuthProvider");
  return v;
}

/** Only a signed-in user of one of the given roles gets through; everyone else is sent to the right place. */
export function RequireRole({ roles, children }: { roles: Role[]; children: ReactNode }) {
  const { user, loading } = useAuth();
  const location = useLocation();
  if (loading) return <div className="grid min-h-screen place-items-center text-sm text-ink-muted" role="status">Loading…</div>;
  if (!user) return <Navigate to="/login" replace state={{ from: location.pathname }} />;
  if (user.must_change_password) return <Navigate to="/change-password" replace />;
  if (!roles.includes(user.role)) return <Navigate to={HOME[user.role]} replace />;
  return <>{children}</>;
}
