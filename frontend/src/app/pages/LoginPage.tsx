import { useState, type FormEvent } from "react";
import { Navigate, useNavigate } from "react-router-dom";
import { AlertTriangle, ArrowRight, Eye, EyeOff, Loader2, Lock } from "lucide-react";
import { AuthLayout } from "../../mock/doctor";
import { cn } from "../../mock/ui";
import { HOME, useAuth } from "../auth";

export function LoginPage() {
  const { user, loading, notice, login } = useAuth();
  const navigate = useNavigate();
  const [email, setEmail] = useState("");
  const [password, setPassword] = useState("");
  const [show, setShow] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  if (!loading && user) return <Navigate to={user.must_change_password ? "/change-password" : HOME[user.role]} replace />;

  const submit = async (e: FormEvent) => {
    e.preventDefault();
    setError(null);
    setBusy(true);
    try {
      const u = await login(email, password);
      navigate(u.must_change_password ? "/change-password" : HOME[u.role], { replace: true });
    } catch (err) {
      setError(err instanceof Error ? err.message : "Could not sign in.");
      setPassword("");
    } finally {
      setBusy(false);
    }
  };

  return (
    <AuthLayout>
      <h1 className="text-[30px] font-extrabold text-ink">Welcome back</h1>
      <p className="mt-2 text-[14.5px] text-ink-muted">Sign in with your clinic account.</p>
      {(notice || error) && (
        <div role="alert" className={cn("mt-6 flex items-start gap-2.5 rounded-xl px-4 py-3 text-[13.5px]", error ? "bg-rose-50 text-rose-800 ring-1 ring-rose-200" : "bg-amber-50 text-amber-900 ring-1 ring-amber-200")}>
          <AlertTriangle className="mt-0.5 h-4 w-4 shrink-0" aria-hidden />{error ?? notice}
        </div>
      )}
      <form className="mt-6 space-y-5" onSubmit={submit} noValidate>
        <label className="block">
          <span className="mb-1.5 block text-[12.5px] font-semibold text-ink-soft">Work email</span>
          <input type="email" autoComplete="username" autoFocus required value={email} onChange={(e) => setEmail(e.target.value)} placeholder="name@clinic.org"
            className="h-12 w-full rounded-xl bg-white px-4 text-[14.5px] ring-1 ring-inset ring-slate-300 transition placeholder:text-slate-400 focus:outline-none focus:ring-2 focus:ring-brand-500" />
        </label>
        <label className="block">
          <span className="mb-1.5 block text-[12.5px] font-semibold text-ink-soft">Password</span>
          <span className="flex h-12 items-center rounded-xl ring-1 ring-inset ring-slate-300 focus-within:ring-2 focus-within:ring-brand-500">
            <input type={show ? "text" : "password"} autoComplete="current-password" required value={password} onChange={(e) => setPassword(e.target.value)}
              className="h-full flex-1 rounded-xl bg-transparent px-4 text-[14.5px] focus:outline-none" />
            <button type="button" onClick={() => setShow((v) => !v)} className="mr-3 rounded-lg p-1.5 text-slate-400 hover:text-slate-600" aria-label={show ? "Hide password" : "Show password"}>
              {show ? <EyeOff className="h-[18px] w-[18px]" aria-hidden /> : <Eye className="h-[18px] w-[18px]" aria-hidden />}
            </button>
          </span>
        </label>
        <button type="submit" disabled={busy || !email || !password}
          className="inline-flex h-12 w-full items-center justify-center gap-2 rounded-xl bg-gradient-to-b from-brand-500 to-brand-700 text-[14.5px] font-semibold text-white shadow-md shadow-brand-600/25 transition hover:from-brand-400 hover:to-brand-600 disabled:cursor-not-allowed disabled:opacity-60">
          {busy ? <Loader2 className="h-4 w-4 animate-spin" aria-hidden /> : <ArrowRight className="h-4 w-4" aria-hidden />}{busy ? "Signing in…" : "Sign in"}
        </button>
      </form>
      <div className="mt-8 flex items-start gap-3 rounded-2xl bg-slate-50 p-4 ring-1 ring-hairline">
        <Lock className="mt-0.5 h-4 w-4 text-brand-700" aria-hidden />
        <p className="text-[12.5px] leading-relaxed text-ink-muted">This system contains patient information. Access is limited to authorised staff and every access is logged.</p>
      </div>
    </AuthLayout>
  );
}
