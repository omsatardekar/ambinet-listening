/** Asha must never act on her own voice. While she speaks the microphone is muted, but a little of her answer can still reach it a moment later ("You have 3 patients left today"
 *  heard back as "three patients left today", which is itself the question "how many patients are left"). A command that is just a replay of what she said a moment ago is ignored. */

const FILLER = new Set(["a", "an", "the", "you", "your", "have", "has", "is", "are", "was", "of", "to", "for", "and", "them", "it", "this", "that", "now", "right", "how", "many", "what", "who",
  "do", "does", "me", "my", "i", "please", "show", "open", "there", "hey", "asha"]);
const NUMBERS = ["zero", "one", "two", "three", "four", "five", "six", "seven", "eight", "nine", "ten", "eleven", "twelve", "thirteen", "fourteen", "fifteen", "sixteen", "seventeen", "eighteen", "nineteen", "twenty"];

export const ECHO_WINDOW_MS = 1500;      // how long after she stops speaking a replay of her words can still arrive

/** The words that carry meaning ("3" becomes "three", small words are dropped). */
export function echoWords(text: string): string[] {
  return (text.toLowerCase().match(/[a-z]+|\d+/g) ?? []).map((w) => (/^\d+$/.test(w) && Number(w) < NUMBERS.length ? NUMBERS[Number(w)] : w)).filter((w) => !FILLER.has(w));
}

/**
 * @param heard        what the command was heard as
 * @param spoken       the last thing Asha said aloud
 * @param msSinceEnd   milliseconds since she finished speaking, or null while she is still speaking
 * True when the command is most likely her own words coming back: she spoke it a moment ago and (at least two meaningful words) at least three quarters of them are hers.
 */
export function looksLikeEcho(heard: string | undefined, spoken: string, msSinceEnd: number | null, windowMs = ECHO_WINDOW_MS): boolean {
  if (!heard || !spoken) return false;
  if (msSinceEnd !== null && msSinceEnd > windowMs) return false;
  const words = echoWords(heard);
  if (words.length < 2) return false;                      // one shared word ("patients") is no proof: a quick follow-up such as "show my patients" must work
  const hers = new Set(echoWords(spoken));
  return words.filter((w) => hers.has(w)).length / words.length >= 0.75;
}
