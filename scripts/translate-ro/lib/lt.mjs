/**
 * LibreTranslate client: batched, cached, with Romanian post-processing.
 */
import { Cache } from "./cache.mjs";
import { postProcess } from "./ro.mjs";

const LT_URL = process.env.LT_URL || "http://localhost:5000";
const BATCH_SIZE = 25;

export const cache = new Cache();

/** Segments that are just punctuation/numbers/symbols are not sent to MT. */
export function isTranslatable(text) {
  return /[\p{L}]{2,}/u.test(text);
}

async function translateBatch(texts, format = "text") {
  const res = await fetch(`${LT_URL}/translate`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ q: texts, source: "en", target: "ro", format }),
  });
  if (!res.ok) throw new Error(`LibreTranslate ${res.status}: ${await res.text()}`);
  const data = await res.json();
  const out = Array.isArray(data.translatedText) ? data.translatedText : [data.translatedText];
  if (out.length !== texts.length) throw new Error("Batch size mismatch from LibreTranslate");
  return out;
}

/**
 * Translate a list of unique source strings. Cached; results post-processed
 * (diacritics + glossary). Mutates nothing; returns Map<source, translated>.
 */
export async function translateAll(sources, { concurrency = 2 } = {}) {
  const pending = [...new Set(sources)].filter(isTranslatable).filter((s) => cache.get(s) === undefined);

  // Sequential batches, `concurrency` requests in flight.
  const batches = [];
  for (let i = 0; i < pending.length; i += BATCH_SIZE) batches.push(pending.slice(i, i + BATCH_SIZE));

  let next = 0;
  const workers = Array.from({ length: Math.min(concurrency, batches.length) }, async () => {
    while (next < batches.length) {
      const batch = batches[next++];
      const results = await translateBatch(batch);
      batch.forEach((src, i) => {
        let out = results[i] ?? "";
        // Safety: never let MT inject MDX-breaking characters that the source lacked.
        if ((/[<>]/.test(out) && !/[<>]/.test(src)) || (/[{}]/.test(out) && !/[{}]/.test(src))) {
          out = src;
        }
        out = out.trim();
        if (out === "") out = src.trim();
        // MT trims input; restore the source's leading/trailing whitespace so
        // splicing back into markdown doesn't jam words against markup.
        const lead = src.match(/^\s*/)[0];
        const trail = src.match(/\s*$/)[0];
        cache.set(src, postProcess(lead + out + trail));
      });
    }
  });
  await Promise.all(workers);
  cache.save();

  const map = new Map();
  for (const s of new Set(sources)) {
    if (!isTranslatable(s)) continue;
    map.set(s, cache.get(s) ?? s);
  }
  return map;
}

/** Report helper: how much of the MT output is still English-looking. */
export function cacheStats() {
  return { entries: Object.keys(cache.data).length, hits: cache.hits, misses: cache.misses };
}

async function translateHtmlBatch(htmls) {
  const res = await fetch(`${LT_URL}/translate`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ q: htmls, source: "en", target: "ro", format: "html" }),
  });
  if (!res.ok) throw new Error(`LibreTranslate ${res.status}: ${await res.text()}`);
  const data = await res.json();
  const out = Array.isArray(data.translatedText) ? data.translatedText : [data.translatedText];
  if (out.length !== htmls.length) throw new Error("Batch size mismatch from LibreTranslate (html)");
  return out;
}

/**
 * Translate pseudo-HTML blocks through LibreTranslate's `format=html` mode:
 * the model sees full-sentence context while tags/attributes are preserved.
 * Results are cached under the html string itself and post-processed
 * (diacritics + glossary). Validation happens in the caller — this returns
 * whatever the server said.
 */
export async function translateHtml(sources, { concurrency = 2 } = {}) {
  const pending = [...new Set(sources)].filter((s) => s.trim() !== "").filter((s) => cache.get(s) === undefined);

  const batches = [];
  for (let i = 0; i < pending.length; i += BATCH_SIZE) batches.push(pending.slice(i, i + BATCH_SIZE));

  let next = 0;
  const workers = Array.from({ length: Math.min(concurrency, batches.length) }, async () => {
    while (next < batches.length) {
      const batch = batches[next++];
      const results = await translateHtmlBatch(batch);
      batch.forEach((src, i) => {
        let out = results[i] ?? "";
        if (out.trim() === "") out = src;
        // MT may trim; restore boundary whitespace of the block.
        const lead = src.match(/^\s*/)[0];
        const trail = src.match(/\s*$/)[0];
        cache.set(src, postProcess(lead + out.trim() + trail));
      });
    }
  });
  await Promise.all(workers);
  cache.save();

  const map = new Map();
  for (const s of new Set(sources)) map.set(s, cache.get(s) ?? s);
  return map;
}
