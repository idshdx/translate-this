/**
 * JSON data translation: walk values, translate user-facing strings, keep
 * keys/URLs/paths/product names untouched. Markdown links inside strings
 * ([text](url)) are translated text-only.
 */
import { translateAll, isTranslatable } from "./lt.mjs";

/** Keys whose values must never be translated (names, URLs, paths, icons). */
const SKIP_KEYS = new Set([
  "name",
  "author",
  "link",
  "referral_link",
  "sublink",
  "url",
  "href",
  "src",
  "path",
  "icon",
  "icon_dark",
  "img",
  "img_dark",
  "logo",
  "logo_dark",
  "logo_alt",
]);

/** Split a string that may contain markdown links; translate text parts only. */
function segmentize(value) {
  const parts = [];
  const re = /(\[[^\]]*\]\([^)]*\))/g;
  let last = 0;
  let m;
  while ((m = re.exec(value))) {
    if (m.index > last) parts.push({ text: value.slice(last, m.index), translate: true });
    const link = m[1];
    const inner = link.match(/^\[([^\]]*)\]\(([^)]*)\)$/);
    if (inner && isTranslatable(inner[1])) {
      parts.push({ text: inner[1], translate: true, linkLabel: true, pre: "[", post: `](${inner[2]})` });
    } else {
      parts.push({ text: link, translate: false });
    }
    last = m.index + link.length;
  }
  if (last < value.length) parts.push({ text: value.slice(last), translate: true });
  return parts;
}

/** Collect every translatable string in a JSON value, returning segments. */
function collect(value, key, out) {
  if (Array.isArray(value)) {
    for (const v of value) collect(v, key, out);
  } else if (value && typeof value === "object") {
    for (const [k, v] of Object.entries(value)) collect(v, k, out);
  } else if (typeof value === "string" && !SKIP_KEYS.has(key) && isTranslatable(value)) {
    for (const part of segmentize(value)) {
      if (part.translate && isTranslatable(part.text)) out.push(part);
    }
  }
}

/**
 * Translate a parsed JSON structure in place (returns list of changed paths for stats).
 *
 * `criterias` arrays (guides tool tables) are special: their entries are
 * displayed to users AND used as lookup keys into each tool's `values`
 * object (see Criterias.astro: `tool.values[criteria]`). Object keys are
 * never translated, so we translate the criteria once and remap matching
 * `values` keys through the same translation to keep the join intact.
 */
export async function translateJson(data) {
  const parts = [];
  collect(data, "", parts);
  const map = await translateAll(parts.map((p) => p.text));

  // Criteria-name → translated-name (only for files that define criterias).
  const criteriaMap = new Map();
  if (Array.isArray(data?.criterias)) {
    for (const c of data.criterias) {
      if (typeof c === "string" && map.has(c)) criteriaMap.set(c, map.get(c));
    }
  }

  const rewrite = (value, key) => {
    if (Array.isArray(value)) return value.map((v) => rewrite(v, key));
    if (value && typeof value === "object") {
      const out = {};
      for (const [k, v] of Object.entries(value)) {
        const outKey = key === "values" && criteriaMap.has(k) ? criteriaMap.get(k) : k;
        out[outKey] = rewrite(v, k);
      }
      return out;
    }
    if (typeof value === "string" && !SKIP_KEYS.has(key) && isTranslatable(value)) {
      return segmentize(value)
        .map((p) => {
          if (!p.translate || !isTranslatable(p.text)) return p.text;
          const t = map.get(p.text) ?? p.text;
          return p.linkLabel ? `${p.pre}${t}${p.post}` : t;
        })
        .join("");
    }
    return value;
  };
  return rewrite(data, "");
}
