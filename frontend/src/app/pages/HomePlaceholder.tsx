import { Hammer } from "lucide-react";
import { useNavigate } from "react-router-dom";
import { Badge, Card, NAV, Shell } from "../../mock/ui";
import { useAuth } from "../auth";

const COPY = {
  doctor: { role: "Doctor", title: "Your day", next: "Step 4 · patients, ambient encounters and SOAP review" },
  front: { role: "Front desk", title: "Front desk", next: "Step 3 · registration, consent and scheduling" },
  admin: { role: "Administration", title: "Users", next: "Step 2 · user accounts and activity" },
} as const;

/** Shown after sign-in until the real screens of each role are built. It proves the session and the role guard work. */
export function HomePlaceholder({ area }: { area: keyof typeof COPY }) {
  const { user, logout } = useAuth();
  const navigate = useNavigate();
  const c = COPY[area];
  if (!user) return null;
  return (
    <Shell role={c.role} items={NAV[area]} active={NAV[area][0].id} title={c.title} user={{ name: user.full_name, sub: user.specialty ?? c.role }}
      onSignOut={() => void logout().then(() => navigate("/login", { replace: true }))}>
      <Card className="mx-auto mt-10 max-w-xl p-8 text-center">
        <span className="mx-auto grid h-14 w-14 place-items-center rounded-2xl bg-brand-50 text-brand-700"><Hammer className="h-6 w-6" aria-hidden /></span>
        <h2 className="mt-5 text-[22px] font-extrabold text-ink">You are signed in</h2>
        <p className="mt-2 text-[14.5px] text-ink-muted">{user.full_name} · {user.email}</p>
        <div className="mt-4 flex justify-center gap-2"><Badge tone="brand">{c.role}</Badge><Badge tone="ok" dot>Session active</Badge></div>
        <p className="mt-6 text-[13.5px] leading-relaxed text-ink-soft">This screen is built next: <strong>{c.next}</strong>.</p>
      </Card>
    </Shell>
  );
}
