/**
 * Post-translation structural check: for every in-scope page, compare
 * en/ro structure (links, bold, dfn, headings, iframes, JSX expressions),
 * detect XXnXX token leakage and cedilla diacritics, and inventory
 * backslash-escaped punctuation that MT may have de-escaped.
 *
 * Usage: node scripts/translate-ro/check.mjs
 */
import { readFileSync, readdirSync, existsSync } from "node:fs";
import { join, relative, dirname } from "node:path";
import { fileURLToPath } from "node:url";

const ROOT = join(dirname(fileURLToPath(import.meta.url)), "..", "..");
const P = (p) => join(ROOT, p);
const SKIP = new Set(["blog-index.mdx", "pgp.mdx", "xmr2.mdx"]);

function walk(dir, out = []) {
  for (const e of readdirSync(dir, { withFileTypes: true })) {
    const f = join(dir, e.name);
    e.isDirectory() ? walk(f, out) : e.name.endsWith(".mdx") && out.push(f);
  }
  return out;
}

const count = (s, re) => (s.match(re) || []).length;
const PAIRS = [
  [/\]\(/g, "links"],
  [/\*\*/g, "bold"],
  [/___|~~~/g, "strike"],
  [/<dfn/g, "dfn"],
  [/^#{1,6} /gm, "headings"],
  [/<iframe/g, "iframes"],
  [/\{[a-zA-Z]/g, "jsx-expr"],
];

let issues = 0;
let checked = 0;
for (const en of walk(P("src/pages/en"))) {
  const rel = relative(P("src/pages/en"), en);
  if (SKIP.has(rel)) continue;
  const roPath = P(join("src/pages/ro", rel));
  if (!existsSync(roPath)) {
    console.log(`MISSING  ${rel}`);
    issues++;
    continue;
  }
  checked++;
  const enText = readFileSync(en, "utf8");
  const roText = readFileSync(roPath, "utf8");
  // Ignore frontmatter: YAML quoting (`title: "\"…\""`) produces `\"` that
  // is not part of the translated content.
  const stripFm = (t) => t.replace(/^---\r?\n[\s\S]*?\r?\n---\r?\n?/, "");
  const enBody = stripFm(enText);
  const roBody = stripFm(roText);
  const problems = [];
  const tokens = count(roText, /XX\d+XX/g);
  if (tokens) problems.push(`token-leakage=${tokens}`);
  if (/[şţŞŢ]|[sţSŢ]\u0326/u.test(roText)) problems.push("cedilla");
  for (const [re, name] of PAIRS) {
    const a = count(enBody, re);
    const b = count(roBody, re);
    if (a !== b) problems.push(`${name}:${a}/${b}`);
  }
  // Odd bold count → broken markdown (paired emphasis must stay even).
  if (count(roBody, /\*\*/g) % 2 !== 0) problems.push("unbalanced-bold");
  // Underscore parity: source may legitimately contain odd `_` (code spans),
  // so compare en vs ro instead of absolute parity.
  const enU = count(enBody, /_/g);
  const roU = count(roBody, /_/g);
  if (enU !== roU) problems.push(`underscores:${enU}/${roU}`);
  // Escaped punctuation inventory (MT may de-escape: \* → *).
  const escEn = count(enBody, /\\[\p{P}\p{S}]/gu);
  const escRo = count(roBody, /\\[\p{P}\p{S}]/gu);
  if (escEn !== escRo) problems.push(`escapes:${escEn}/${escRo}`);
  if (problems.length) {
    issues++;
    console.log(`ISSUE    ${rel}  ${problems.join("  ")}`);
  }
}
console.log(`\nChecked ${checked} pages, ${issues} with issues.`);
process.exitCode = issues ? 1 : 0;
