/** Date and time helpers. The server stores UTC; screens show the browser's local time (a clinic's staff work in local time). */
const pad = (n: number) => String(n).padStart(2, "0");

export const localDateKey = (d: Date) => `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`;
export const parseDateKey = (key: string) => { const [y, m, d] = key.split("-").map(Number); return new Date(y, m - 1, d); };
export const addDays = (key: string, n: number) => { const d = parseDateKey(key); d.setDate(d.getDate() + n); return localDateKey(d); };

/** Start and end (UTC ISO) of one local day. */
export function dayRange(key: string): { start: string; end: string } {
  const s = parseDateKey(key);
  const e = new Date(s); e.setDate(e.getDate() + 1);
  return { start: s.toISOString(), end: e.toISOString() };
}
/** A local date key and "HH:MM" as a UTC ISO timestamp. */
export function toUtcIso(dateKey: string, hhmm: string): string {
  const [h, m] = hhmm.split(":").map(Number);
  const d = parseDateKey(dateKey); d.setHours(h, m, 0, 0);
  return d.toISOString();
}
export const fmtTime = (iso: string) => new Date(iso).toLocaleTimeString([], { hour: "numeric", minute: "2-digit" });
export const fmtDay = (key: string) => parseDateKey(key).toLocaleDateString([], { weekday: "long", month: "long", day: "numeric" });
export const fmtShortDate = (iso: string) => new Date(iso).toLocaleDateString([], { month: "short", day: "numeric", year: "numeric" });
export const fmtDob = (dob: string) => parseDateKey(dob).toLocaleDateString([], { month: "short", day: "numeric", year: "numeric" });
export const fmtDateTime = (iso: string) => `${fmtShortDate(iso)}, ${fmtTime(iso)}`;
export const isToday = (key: string) => key === localDateKey(new Date());

export function relativeDay(iso: string): string {
  const key = localDateKey(new Date(iso));
  const today = localDateKey(new Date());
  if (key === today) return "Today";
  if (key === addDays(today, 1)) return "Tomorrow";
  if (key === addDays(today, -1)) return "Yesterday";
  return fmtShortDate(iso);
}

export const SEX_LABEL: Record<string, string> = { female: "Female", male: "Male", other: "Other", unknown: "Not stated" };
export const fullAddress = (p: { address_line: string | null; city: string | null; state: string | null; zip_code: string | null }) =>
  [p.address_line, [p.city, p.state].filter(Boolean).join(", "), p.zip_code].filter(Boolean).join(" · ");
