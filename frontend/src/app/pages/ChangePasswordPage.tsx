import { useState, type FormEvent } from "react";
import { Navigate, useNavigate } from "react-router-dom";
import { AlertTriangle, Check, Loader2 } from "lucide-react";
import { AuthLayout } from "../../mock/doctor";
import { cn } from "../../mock/ui";
import { HOME, useAuth } from "../auth";

const RULES: [string, (p: string) => boolean][] = [
  ["At least 10 characters", (p) => p.length >= 10],
  ["Upper-case and lower-case letters", (p) => /[a-z]/.test(p) && /[A-Z]/.test(p)],
  ["At least one number", (p) => /\d/.test(p)],
];

export function ChangePasswordPage() {
  const { user, loading, changePassword, logout } = useAuth();
  const navigate = useNavigate();
  const [current, setCurrent] = useState("");
  const [next, setNext] = useState("");
  const [again, setAgain] = useState("");
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  if (loading) return null;
  if (!user) return <Navigate to="/login" replace />;
  if (!user.must_change_password) return <Navigate to={HOME[user.role]} replace />;

  const ok = RULES.every(([, test]) => test(next)) && next === again && current.length > 0;
  const submit = async (e: FormEvent) => {
    e.preventDefault();
    setError(null);
    setBusy(true);
    try {
      const u = await changePassword(current, next);
      navigate(HOME[u.role], { replace: true });
    } catch (err) {
      setError(err instanceof Error ? err.message : "Could not change the password.");
    } finally {
      setBusy(false);
    }
  };
  const input = "h-12 w-full rounded-xl bg-white px-4 text-[14.5px] ring-1 ring-inset ring-slate-300 transition focus:outline-none focus:ring-2 focus:ring-brand-500";

  return (
    <AuthLayout>
      <h1 className="text-[30px] font-extrabold text-ink">Choose a new password</h1>
      <p className="mt-2 text-[14.5px] text-ink-muted">Hello {user.full_name}. For your security, replace the temporary password before you continue.</p>
      {error && <div role="alert" className="mt-6 flex items-start gap-2.5 rounded-xl bg-rose-50 px-4 py-3 text-[13.5px] text-rose-800 ring-1 ring-rose-200"><AlertTriangle className="mt-0.5 h-4 w-4 shrink-0" aria-hidden />{error}</div>}
      <form className="mt-6 space-y-4" onSubmit={submit}>
        <label className="block"><span className="mb-1.5 block text-[12.5px] font-semibold text-ink-soft">Temporary password</span><input type="password" autoComplete="current-password" value={current} onChange={(e) => setCurrent(e.target.value)} className={input} /></label>
        <label className="block"><span className="mb-1.5 block text-[12.5px] font-semibold text-ink-soft">New password</span><input type="password" autoComplete="new-password" value={next} onChange={(e) => setNext(e.target.value)} className={input} /></label>
        <label className="block"><span className="mb-1.5 block text-[12.5px] font-semibold text-ink-soft">Repeat new password</span><input type="password" autoComplete="new-password" value={again} onChange={(e) => setAgain(e.target.value)} className={input} /></label>
        <ul className="space-y-1.5 rounded-xl bg-slate-50 p-3.5 ring-1 ring-hairline">
          {[...RULES.map(([t, f]) => [t, f(next)] as const), ["Both new passwords match", next.length > 0 && next === again] as const].map(([t, good]) => (
            <li key={t} className={cn("flex items-center gap-2 text-[12.5px]", good ? "text-emerald-700" : "text-ink-muted")}>
              <span className={cn("grid h-4 w-4 place-items-center rounded-full", good ? "bg-emerald-500 text-white" : "bg-slate-200")}>{good && <Check className="h-3 w-3" aria-hidden />}</span>{t}
            </li>
          ))}
        </ul>
        <button type="submit" disabled={!ok || busy} className="inline-flex h-12 w-full items-center justify-center gap-2 rounded-xl bg-gradient-to-b from-brand-500 to-brand-700 text-[14.5px] font-semibold text-white shadow-md shadow-brand-600/25 disabled:cursor-not-allowed disabled:opacity-60">
          {busy && <Loader2 className="h-4 w-4 animate-spin" aria-hidden />}Save and continue
        </button>
        <button type="button" onClick={() => void logout()} className="w-full text-center text-[13px] font-medium text-ink-muted hover:text-ink">Sign out</button>
      </form>
    </AuthLayout>
  );
}
