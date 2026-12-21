// Structured replies: a preset may carry a JSON schema the model must answer
// in. The preset's top-level `json_schema` holds the base schema and how to
// show the answer; a prompt section's own `json_schema.properties` joins the
// schema only while that section is active, so a toggle can add fields or
// replace a base field's definition. The reader sees the `show` fields joined
// in order; every other field stays out of the message text.

const FIELD_NAME = /^[A-Za-z0-9_]{1,64}$/;
const MAX_FIELDS = 32;
const MAX_SHOW = 8;

const isObj = (v) => !!v && typeof v === "object" && !Array.isArray(v);

/** The preset's schema settings, or null when it has none. Accepts the
 *  wrapped form `{ name, value, show, join, order, strict, description }`
 *  and a bare schema object (`{ type: "object", properties }`). */
export function presetSchemaSpec(preset) {
  const raw = preset && preset.json_schema;
  if (!isObj(raw)) return null;
  const wrapped = isObj(raw.value);
  const value = wrapped ? raw.value : raw;
  if (!isObj(value.properties) && !wrapped) return null;
  const names = (list) => (Array.isArray(list) ? list.filter((x) => typeof x === "string" && FIELD_NAME.test(x)) : []);
  const name = wrapped && typeof raw.name === "string" && /^[A-Za-z0-9_-]{1,64}$/.test(raw.name) ? raw.name : "reply";
  return {
    name,
    ...(wrapped && typeof raw.description === "string" && raw.description.trim() ? { description: raw.description } : {}),
    strict: !(wrapped && raw.strict === false),
    value,
    show: wrapped ? names(raw.show) : [],
    join: wrapped && typeof raw.join === "string" ? raw.join.slice(0, 16) : "\n\n",
    order: wrapped ? names(raw.order) : [],
  };
}

/** The schema for one generation: base properties, then each active
 *  section's properties in prompt order (a later one wins a shared name),
 *  sorted by `order`. Null when the preset has no schema or nothing to ask. */
export function activeSchema(preset, activeIds) {
  const spec = presetSchemaSpec(preset);
  if (!spec) return null;
  const props = {};
  const add = (from) => {
    if (!isObj(from)) return;
    for (const [k, v] of Object.entries(from)) {
      if (!FIELD_NAME.test(k) || !isObj(v)) continue;
      if (!(k in props) && Object.keys(props).length >= MAX_FIELDS) continue;
      props[k] = v;
    }
  };
  add(spec.value.properties);
  const prompts = Array.isArray(preset.prompts) ? preset.prompts : [];
  const byId = new Map(prompts.filter((p) => p && p.identifier).map((p) => [p.identifier, p]));
  for (const id of activeIds) {
    const p = byId.get(id);
    if (p && isObj(p.json_schema)) add(p.json_schema.properties);
  }
  const keys = Object.keys(props);
  if (!keys.length) return null;
  const rank = (k) => {
    const i = spec.order.indexOf(k);
    return i < 0 ? spec.order.length + keys.indexOf(k) : i;
  };
  keys.sort((a, b) => rank(a) - rank(b));
  const properties = {};
  for (const k of keys) properties[k] = props[k];
  const { properties: _p, required: _r, additionalProperties: _a, ...rest } = spec.value;
  const schema = { ...rest, type: "object", properties, required: keys, additionalProperties: false };
  const strings = keys.filter((k) => props[k].type === "string");
  const show = (spec.show.length ? spec.show.filter((k) => k in properties) : strings).slice(0, MAX_SHOW);
  return {
    responseFormat: {
      type: "json_schema",
      json_schema: { name: spec.name, ...(spec.description ? { description: spec.description } : {}), strict: spec.strict, schema },
    },
    show,
    join: spec.join,
  };
}

// The tokenizer's byte alphabet: some servers return a reply's non-ASCII
// characters as the raw byte pieces instead of the decoded text.
const BYTE_OF = (() => {
  const bs = [];
  for (let b = 33; b <= 126; b++) bs.push(b);
  for (let b = 161; b <= 172; b++) bs.push(b);
  for (let b = 174; b <= 255; b++) bs.push(b);
  const cs = bs.slice();
  let n = 0;
  for (let b = 0; b < 256; b++) {
    if (!bs.includes(b)) { bs.push(b); cs.push(256 + n); n++; }
  }
  const map = new Map();
  bs.forEach((b, i) => map.set(String.fromCharCode(cs[i]), b));
  return map;
})();

/** Strict UTF-8 decode; null when the bytes are not valid UTF-8. */
function utf8(bytes) {
  let out = "";
  for (let i = 0; i < bytes.length; ) {
    const b = bytes[i];
    let need = 0;
    let cp = 0;
    if (b < 0x80) { out += String.fromCharCode(b); i++; continue; }
    if (b >= 0xc2 && b <= 0xdf) { need = 1; cp = b & 0x1f; }
    else if (b >= 0xe0 && b <= 0xef) { need = 2; cp = b & 0x0f; }
    else if (b >= 0xf0 && b <= 0xf4) { need = 3; cp = b & 0x07; }
    else return null;
    for (let k = 1; k <= need; k++) {
      const c = bytes[i + k];
      if (c === undefined || (c & 0xc0) !== 0x80) return null;
      cp = (cp << 6) | (c & 0x3f);
    }
    if ((need === 2 && cp < 0x800) || (need === 3 && (cp < 0x10000 || cp > 0x10ffff)) || (cp >= 0xd800 && cp <= 0xdfff)) return null;
    out += String.fromCodePoint(cp);
    i += need + 1;
  }
  return out;
}

/** Decode runs of byte-alphabet characters back to text. A run changes only
 *  when it decodes as UTF-8 to something non-ASCII, so ordinary accented
 *  words stay as written. */
export function fixBytePieces(text) {
  const s = String(text || "");
  let out = "";
  let run = "";
  const flush = () => {
    if (run.length >= 2) {
      const decoded = utf8([...run].map((ch) => BYTE_OF.get(ch)));
      out += decoded !== null && /[^\x00-\x7f]/.test(decoded) ? decoded : run;
    } else out += run;
    run = "";
  };
  for (const ch of s) {
    if (ch.charCodeAt(0) > 0x7f && ch.length === 1 && BYTE_OF.has(ch)) run += ch;
    else { flush(); out += ch; }
  }
  flush();
  return out;
}

/** Top-level fields of a JSON object reply. Takes a complete object, or the
 *  string fields that arrived before the output was cut off. Null when the
 *  text is not a JSON object. */
export function parseStructured(text) {
  const s = String(text || "").trim();
  const start = s.indexOf("{");
  if (start < 0) return null;
  const end = s.lastIndexOf("}");
  if (end > start) {
    try {
      const obj = JSON.parse(s.slice(start, end + 1));
      if (isObj(obj)) return obj;
    } catch {}
  }
  const out = {};
  const re = /"([A-Za-z0-9_]{1,64})"\s*:\s*"((?:[^"\\]|\\.)*)("|\\?$)/g;
  const body = s.slice(start);
  let m;
  while ((m = re.exec(body))) {
    try { out[m[1]] = JSON.parse('"' + m[2].replace(/\\$/, "") + '"'); } catch { out[m[1]] = m[2]; }
  }
  return Object.keys(out).length ? out : null;
}

/** The message text a structured reply shows, and the fields it hides.
 *  Output that is not JSON shows as written. */
export function renderStructured(text, spec) {
  const obj = parseStructured(text);
  if (!obj) return { text: fixBytePieces(text), fields: null };
  const show = spec && Array.isArray(spec.show) ? spec.show : [];
  const join = spec && typeof spec.join === "string" ? spec.join : "\n\n";
  const asText = (v) => (typeof v === "string" ? v : typeof v === "number" || typeof v === "boolean" ? String(v) : "");
  // some providers let control characters (even NUL) through inside JSON strings
  const clean = (s) => fixBytePieces(s).replace(/[\u0000-\u0008\u000B\u000C\u000E-\u001F\u007F]/g, "");
  const parts = show.map((k) => clean(asText(obj[k])).trim()).filter(Boolean);
  const hidden = {};
  for (const [k, v] of Object.entries(obj)) if (!show.includes(k)) hidden[k] = typeof v === "string" ? clean(v) : v;
  if (!parts.length) return { text: fixBytePieces(text), fields: Object.keys(hidden).length ? hidden : null };
  return { text: parts.join(join), fields: Object.keys(hidden).length ? hidden : null };
}
