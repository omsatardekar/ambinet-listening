/** Two browser tabs of the app would both stream the microphone to the assistant (the audio gets mixed up) and both answer a command (it is said twice).
 *  The tabs therefore tell each other whether they are in front: a tab in the background stays quiet while another tab is in front.
 *  A lone tab that is in the background (the doctor is in another window) keeps working, so a recording is never cut. */

const SEEN_FOR_MS = 3000;
const tabId = Math.random().toString(36).slice(2);
const inFront = new Map<string, number>();            // other tabs that said they are in front, and when

/** Another tab told us its state (exported for tests). */
export function noteTab(id: string, visible: boolean, now = Date.now()): void {
  if (id === tabId) return;
  if (visible) inFront.set(id, now);
  else inFront.delete(id);
}

export function anotherTabInFront(now = Date.now()): boolean {
  for (const [id, seen] of inFront) {
    if (now - seen > SEEN_FOR_MS) inFront.delete(id);
    else return true;
  }
  return false;
}

/** This tab should stream the microphone and answer commands: it is in front, or no other tab is. */
export function thisTabIsActive(visible: boolean, now = Date.now()): boolean {
  return visible || !anotherTabInFront(now);
}

export function resetTabs(): void {
  inFront.clear();
}

/** Start telling the other tabs; returns a function that stops. */
export function watchTabs(): () => void {
  if (typeof BroadcastChannel === "undefined") return () => undefined;
  const channel = new BroadcastChannel("asha-voice");
  const say = () => channel.postMessage({ id: tabId, visible: document.visibilityState === "visible" });
  channel.onmessage = (event: MessageEvent<{ id?: string; visible?: boolean }>) => {
    if (event.data?.id) noteTab(event.data.id, Boolean(event.data.visible));
  };
  say();
  const timer = window.setInterval(say, 1000);
  document.addEventListener("visibilitychange", say);
  return () => {
    window.clearInterval(timer);
    document.removeEventListener("visibilitychange", say);
    channel.postMessage({ id: tabId, visible: false });
    channel.close();
  };
}
