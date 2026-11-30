/** When the microphone is muted. Asha must never hear herself (or a recording being played back), so the page sends silence instead of the microphone while she speaks.
 *
 *  Rules (they exist because of bugs found in testing):
 *  - muted from the moment she is asked to speak, not only when the sound starts (the speech engine can take a moment);
 *  - the NEWEST utterance owns the muting: a new answer cancels the old one, and the old one reports "finished" while the new one is still talking;
 *  - muted a little after she stops (the end of her voice is still in the room);
 *  - never muted longer than MAX_MUTE_MS, whatever the speech engine does. */

export const MAX_MUTE_MS = 6000;
export const MUTE_TAIL_MS = 450;

const state = { token: 0, speaking: false, since: 0, text: "", endedAt: 0, playing: false };

/** She is about to speak `text`. Returns the token of this utterance. */
export function beginSpeech(text: string, now = Date.now()): number {
  state.token += 1;
  state.speaking = true;
  state.since = now;
  state.text = text;
  state.endedAt = 0;
  return state.token;
}

export function speechStarted(token: number, now = Date.now()): void {
  if (token !== state.token) return;
  state.speaking = true;
  state.since = now;
}

/** The utterance ended (or failed). An older, cancelled one is ignored. */
export function speechFinished(token: number, now = Date.now(), later: (fn: () => void, ms: number) => unknown = setTimeout): void {
  if (token !== state.token) return;
  state.endedAt = now;
  later(() => { if (token === state.token) state.speaking = false; }, MUTE_TAIL_MS);
}

/** A saved recording is playing (or has stopped). */
export function setPlayback(on: boolean): void {
  state.playing = on;
}

export function micMuted(now = Date.now()): boolean {
  return state.playing || (state.speaking && now - state.since < MAX_MUTE_MS);
}

export function lastSpoken(): string {
  return state.text;
}

/** Milliseconds since she stopped speaking; null while she is still speaking; Infinity when she has not spoken or the speech engine never reported an end. */
export function sinceSpeechEnded(now = Date.now()): number | null {
  if (!state.text) return Infinity;
  if (state.endedAt) return now - state.endedAt;
  return now - state.since < MAX_MUTE_MS ? null : Infinity;
}

export function resetSpeech(): void {
  Object.assign(state, { token: 0, speaking: false, since: 0, text: "", endedAt: 0, playing: false });
}
