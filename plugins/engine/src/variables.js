import { state } from "./state.js";
import { humanIdle } from "./macros.js";

// One file, loaded once per route call.
// Writes made while a prompt is assembled ride the stash with the chat's own
// variables and land on disk when the turn commits (saveChat).
export function globalVars(fsx) {
  if (!state.sharedVars) {
    state.sharedVars = {};
    try {
      const j = JSON.parse(fsx.read("variables.json"));
      if (j && typeof j === "object" && !Array.isArray(j)) state.sharedVars = j;
    } catch { /* none yet */ }
    state.sharedVarsSaved = JSON.stringify(state.sharedVars);
  }
  return state.sharedVars;
}
export const globalVarsChanged = () => !!state.sharedVars && JSON.stringify(state.sharedVars) !== state.sharedVarsSaved;
export function saveGlobalVars(fsx) {
  if (!globalVarsChanged()) return;
  for (const k of Object.keys(state.sharedVars)) if (state.sharedVars[k] == null) delete state.sharedVars[k];
  state.sharedVarsSaved = JSON.stringify(state.sharedVars);
  fsx.write("variables.json", JSON.stringify(state.sharedVars, null, 2) + "\n");
}
// A number followed by one of these is a count, not a pick ("2 more weeks").
const PICK_COUNT = /^\s*(?:more|other|hours?|hrs?|days?|weeks?|wks?|months?|years?|yrs?|minutes?|mins?|seconds?|secs?|times?|am|pm|of|x|people|guys|girls|men|women|inches|feet|ft|miles?|dollars?|bucks|percent)\b/i;
/** The options the last user message picks by number from the <choices>
 *  block that ends the reply before it, one per line as written there. */
export function pickedChoices(msgs) {
  const u = msgs.findLastIndex((m) => m.role === "user" && m.hidden !== true);
  if (u < 0) return "";
  let prev = null;
  for (let i = u - 1; i >= 0 && !prev; i--) if (msgs[i].role === "char" && msgs[i].hidden !== true) prev = msgs[i];
  const blocks = prev ? [...String(prev.text || "").matchAll(/<choices>([\s\S]*?)<\/choices>/g)] : [];
  if (!blocks.length) return "";
  const options = new Map();
  for (const m of blocks[blocks.length - 1][1].matchAll(/^\s*(\d{1,2})\.\s*(.+?)\s*$/gm)) {
    options.set(m[1], m[2].trim().replace(/^`+|`+$/g, "").trim());
  }
  const text = String(msgs[u].text || "");
  const out = [];
  for (const m of text.matchAll(/(?<![\w.$:/#-])(\d{1,2})(?![\w.:/%-])/g)) {
    const n = m[1];
    if (options.has(n) && !out.includes(n) && !PICK_COUNT.test(text.slice(m.index + m[0].length))) out.push(n);
  }
  return out.map((n) => `${n}. ${options.get(n)}`).join("\n");
}
/** Shared macro context for a chat's visible transcript (last-message
 *  macros, idle span) — used by assemble() and the swipe/greeting paths. */
export function transcriptMacros(msgs, base) {
  // read from the end: a long transcript loads only as far back as needed
  const lastUser = msgs.findLast((m) => m.role === "user" && m.hidden !== true);
  const lastChar = msgs.findLast((m) => m.role === "char" && m.hidden !== true);
  const last = msgs.findLast((m) => (m.role === "user" || m.role === "char") && m.hidden !== true);
  return {
    ...base,
    lastMessageId: msgs.length ? msgs.length - 1 : "",
    lastMessage: last ? String(last.text || "") : "",
    lastUserMessage: lastUser ? String(lastUser.text || "") : "",
    lastCharMessage: lastChar ? String(lastChar.text || "") : "",
    picked: pickedChoices(msgs),
    idleText: humanIdle(Date.now() - (lastUser ? lastUser.at || Date.now() : Date.now())),
  };
}
