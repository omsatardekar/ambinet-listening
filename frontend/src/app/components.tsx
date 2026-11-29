import { useEffect, useRef, useState, type ReactNode } from "react";
import { Check, Copy, Loader2, X } from "lucide-react";
import { Btn, cn } from "../mock/ui";

/** The dialogs that are open, last one on top: Escape closes only the top one. */
const openDialogs: symbol[] = [];

/** Accessible modal: closes with Escape or a click outside, focus moves into it. A tall one scrolls inside the screen instead of running off it. */
export function Modal({ title, subtitle, onClose, children, wide = false, xl = false }: { title: string; subtitle?: string; onClose: () => void; children: ReactNode; wide?: boolean; xl?: boolean }) {
  const ref = useRef<HTMLDivElement>(null);
  const closeRef = useRef(onClose);
  closeRef.current = onClose;
  useEffect(() => {
    const id = Symbol("dialog");
    openDialogs.push(id);
    const onKey = (e: KeyboardEvent) => { if (e.key === "Escape" && openDialogs[openDialogs.length - 1] === id) closeRef.current(); };
    window.addEventListener("keydown", onKey);
    ref.current?.querySelector<HTMLElement>("input, select, button")?.focus();
    return () => { window.removeEventListener("keydown", onKey); openDialogs.splice(openDialogs.indexOf(id), 1); };
  }, []);
  const outside = (e: React.MouseEvent) => { if (e.target === e.currentTarget) onClose(); };
  return (
    <div className="fixed inset-0 z-50 overflow-y-auto bg-navy-950/55 backdrop-blur-sm" onMouseDown={outside}>
      <div className="flex min-h-full items-center justify-center p-4" onMouseDown={outside}>
        <div ref={ref} role="dialog" aria-modal="true" aria-label={title} className={cn("rise w-full rounded-3xl bg-white shadow-lift ring-1 ring-hairline", xl ? "max-w-3xl" : wide ? "max-w-2xl" : "max-w-md")}>
          <header className="flex items-start justify-between gap-4 px-6 pb-2 pt-6">
            <div><h2 className="text-[19px] font-extrabold text-ink">{title}</h2>{subtitle && <p className="mt-1 text-[13px] text-ink-muted">{subtitle}</p>}</div>
            <button type="button" onClick={onClose} className="rounded-lg p-1.5 text-slate-400 hover:bg-slate-100 hover:text-slate-600" aria-label="Close"><X className="h-5 w-5" aria-hidden /></button>
          </header>
          <div className="px-6 pb-6 pt-3">{children}</div>
        </div>
      </div>
    </div>
  );
}

const inputCls = "h-11 w-full rounded-xl bg-white px-3.5 text-[14px] text-ink ring-1 ring-inset ring-slate-300 transition placeholder:text-slate-400 focus:outline-none focus:ring-2 focus:ring-brand-500";

export function TextField({ label, hint, error, ...rest }: { label: string; hint?: string; error?: string } & React.InputHTMLAttributes<HTMLInputElement>) {
  return (
    <label className="block">
      <span className="mb-1.5 block text-[12.5px] font-semibold text-ink-soft">{label}{rest.required && <span className="ml-0.5 text-rose-500" aria-hidden>*</span>}</span>
      <input {...rest} aria-invalid={error ? true : undefined} className={cn(inputCls, error && "ring-rose-400 focus:ring-rose-500")} />
      {error ? <span className="mt-1 block text-[11.5px] font-medium text-rose-600" role="alert">{error}</span> : hint && <span className="mt-1 block text-[11.5px] text-ink-muted">{hint}</span>}
    </label>
  );
}

export function SelectField({ label, error, children, ...rest }: { label: string; error?: string } & React.SelectHTMLAttributes<HTMLSelectElement>) {
  return (
    <label className="block">
      <span className="mb-1.5 block text-[12.5px] font-semibold text-ink-soft">{label}{rest.required && <span className="ml-0.5 text-rose-500" aria-hidden>*</span>}</span>
      <select {...rest} className={cn(inputCls, "appearance-none bg-[url('data:image/svg+xml;utf8,<svg xmlns=%22http://www.w3.org/2000/svg%22 width=%2216%22 height=%2216%22 fill=%22none%22 stroke=%22%2364748b%22 stroke-width=%222%22><path d=%22m4 6 4 4 4-4%22/></svg>')] bg-[length:16px] bg-[right_12px_center] bg-no-repeat pr-9", error && "ring-rose-400")}>{children}</select>
      {error && <span className="mt-1 block text-[11.5px] font-medium text-rose-600" role="alert">{error}</span>}
    </label>
  );
}

/** A secret shown exactly once, with a copy button. */
export function OneTimeSecret({ value }: { value: string }) {
  const [copied, setCopied] = useState(false);
  return (
    <div className="flex items-center gap-2 rounded-xl bg-slate-50 p-2 pl-4 ring-1 ring-hairline">
      <code className="tnum min-w-0 flex-1 select-all truncate text-[15px] font-bold text-ink">{value}</code>
      <button type="button" onClick={() => { void navigator.clipboard?.writeText(value); setCopied(true); window.setTimeout(() => setCopied(false), 1800); }}
        className="inline-flex h-9 items-center gap-1.5 rounded-lg bg-white px-3 text-[12.5px] font-semibold text-ink-soft ring-1 ring-inset ring-hairline hover:bg-slate-50">
        {copied ? <Check className="h-4 w-4 text-emerald-600" aria-hidden /> : <Copy className="h-4 w-4" aria-hidden />}{copied ? "Copied" : "Copy"}
      </button>
    </div>
  );
}

export function Spinner({ label = "Loading…" }: { label?: string }) {
  return <div className="flex items-center justify-center gap-2 py-16 text-[13.5px] text-ink-muted" role="status"><Loader2 className="h-4 w-4 animate-spin" aria-hidden />{label}</div>;
}

export function ErrorBox({ message, onRetry }: { message: string; onRetry?: () => void }) {
  return (
    <div role="alert" className="flex items-center justify-between gap-4 rounded-2xl bg-rose-50 px-5 py-4 text-[13.5px] text-rose-800 ring-1 ring-rose-200">
      <span>{message}</span>{onRetry && <Btn variant="ghost" className="h-9" onClick={onRetry}>Try again</Btn>}
    </div>
  );
}

export function useToast() {
  const [toast, setToast] = useState<string | null>(null);
  useEffect(() => { if (!toast) return; const t = window.setTimeout(() => setToast(null), 3200); return () => window.clearTimeout(t); }, [toast]);
  const node = toast ? (
    <div role="status" className="rise fixed bottom-6 left-1/2 z-[60] flex -translate-x-1/2 items-center gap-2.5 rounded-2xl bg-navy-900 px-5 py-3 text-[13.5px] font-semibold text-white shadow-lift">
      <Check className="h-4 w-4 text-emerald-400" aria-hidden />{toast}
    </div>
  ) : null;
  return [setToast, node] as const;
}

export function formatWhen(iso: string | null): string {
  if (!iso) return "Never";
  const d = new Date(iso);
  const now = new Date();
  const time = d.toLocaleTimeString([], { hour: "2-digit", minute: "2-digit" });
  if (d.toDateString() === now.toDateString()) return `Today, ${time}`;
  const y = new Date(now); y.setDate(now.getDate() - 1);
  if (d.toDateString() === y.toDateString()) return `Yesterday, ${time}`;
  return `${d.toLocaleDateString([], { day: "numeric", month: "short", year: d.getFullYear() === now.getFullYear() ? undefined : "numeric" })}, ${time}`;
}
