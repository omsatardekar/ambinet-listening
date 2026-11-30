/** Moving through the page by voice ("scroll down", "keep scrolling"). The page scrolls as a whole; a pop-up panel scrolls on its own, so that is what moves while one is open. */

const SLOW_PX_PER_SECOND = 45;      // a calm reading pace
const MAX_AUTO_SECONDS = 300;       // a steady scroll never runs for ever
const PAGE_FRACTION = 0.75;         // "scroll down" moves three quarters of what is on screen, so the last lines stay in view

function panel(): HTMLElement | null {
  const open = document.querySelectorAll<HTMLElement>(".fixed.inset-0.overflow-y-auto");
  return open.length ? open[open.length - 1] : null;
}

function geometry() {
  const el = panel();
  return el
    ? { top: el.scrollTop, view: el.clientHeight, max: el.scrollHeight - el.clientHeight }
    : { top: window.scrollY, view: window.innerHeight, max: document.documentElement.scrollHeight - window.innerHeight };
}

function moveTo(top: number, behavior: ScrollBehavior): void {
  const el = panel();
  if (el) el.scrollTo({ top, behavior });
  else window.scrollTo({ top, behavior });
}

let frame = 0;
let release: (() => void) | null = null;

export function stopAutoScroll(): void {
  if (frame) cancelAnimationFrame(frame);
  frame = 0;
  release?.();
  release = null;
}

/** One step: down, up, to the top or to the bottom (smoothly). */
export function scrollPage(kind: "down" | "up" | "top" | "bottom"): void {
  stopAutoScroll();
  const g = geometry();
  const step = Math.round(g.view * PAGE_FRACTION);
  const target = kind === "top" ? 0 : kind === "bottom" ? g.max : Math.min(g.max, Math.max(0, g.top + (kind === "down" ? step : -step)));
  moveTo(target, "smooth");
}

/** A slow, steady scroll down. It ends at the end of the page, when the doctor touches the page (wheel, touch, key, click), after five minutes, or on stopAutoScroll(). */
export function startAutoScroll(onEnd?: (why: "end" | "touched" | "time") => void): void {
  stopAutoScroll();
  const began = performance.now();
  let last = began;
  let carry = 0;
  const touched = () => { stopAutoScroll(); onEnd?.("touched"); };
  const events = ["wheel", "touchstart", "keydown", "mousedown"] as const;
  events.forEach((name) => window.addEventListener(name, touched, { passive: true }));
  release = () => events.forEach((name) => window.removeEventListener(name, touched));
  const step = (now: number) => {
    const g = geometry();
    const seconds = Math.min(0.1, (now - last) / 1000);
    last = now;
    if (g.top >= g.max - 1) { stopAutoScroll(); onEnd?.("end"); return; }
    if ((now - began) / 1000 > MAX_AUTO_SECONDS) { stopAutoScroll(); onEnd?.("time"); return; }
    carry += SLOW_PX_PER_SECOND * seconds;                       // whole pixels only: a fraction would be rounded away
    const whole = Math.floor(carry);
    if (whole >= 1) { carry -= whole; moveTo(g.top + whole, "instant" as ScrollBehavior); }
    frame = requestAnimationFrame(step);
  };
  frame = requestAnimationFrame(step);
}
