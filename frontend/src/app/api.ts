/** Thin fetch wrapper for the web app API. The session lives in an httpOnly cookie, so the browser sends it by itself. */
export class ApiError extends Error {
  /** a machine-readable reason sent by the server (for example "consent_required"), when there is one */
  code?: string;
  /** the full error body, for the few cases that carry extra data */
  data?: Record<string, unknown>;
  /** messages per form field (from validation errors), keyed by the field name */
  fields: Record<string, string> = {};
  constructor(public status: number, message: string) {
    super(message);
  }
}

const FRIENDLY = (msg: string) => msg.replace(/^Value error, /, "");

export async function api<T>(path: string, init: { method?: string; body?: unknown } = {}): Promise<T> {
  const response = await fetch(path, {
    method: init.method ?? (init.body === undefined ? "GET" : "POST"),
    headers: init.body === undefined ? undefined : { "Content-Type": "application/json" },
    body: init.body === undefined ? undefined : JSON.stringify(init.body),
    credentials: "same-origin",
  });
  if (!response.ok) {
    const data = (await response.json().catch(() => null)) as { detail?: unknown } | null;
    const detail = data?.detail;
    let message = "Something went wrong. Please try again.";
    const fields: Record<string, string> = {};
    let code: string | undefined;
    let extra: Record<string, unknown> | undefined;
    if (typeof detail === "string") message = detail;
    else if (Array.isArray(detail)) {
      for (const item of detail as { loc?: unknown[]; msg?: string }[]) {
        const field = String(item.loc?.[item.loc.length - 1] ?? "");
        if (field && field !== "body" && !fields[field]) fields[field] = FRIENDLY(item.msg ?? "Check this field.");
      }
      message = Object.values(fields)[0] ?? "Please check the details and try again.";
    } else if (detail && typeof detail === "object") {
      extra = detail as Record<string, unknown>;
      code = typeof extra.code === "string" ? extra.code : undefined;
      if (typeof extra.message === "string") message = extra.message;
    }
    if (response.status === 401 && !path.startsWith("/api/auth/")) window.dispatchEvent(new Event("auth:expired"));
    const error = new ApiError(response.status, message);
    error.code = code;
    error.data = extra;
    error.fields = fields;
    throw error;
  }
  return (await response.json()) as T;
}
