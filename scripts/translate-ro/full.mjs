/**
 * Full-site translation: mirrors every in-scope English page and data JSON
 * into its /ro/ counterpart.
 *
 * Scope follows crowdin.yml: every .mdx recursively under src/pages/en and
 * every .json recursively under src/assets/data/{pages,layout}/en. Excluded
 * (upstream Crowdin scope): blog-index.mdx, pgp.mdx, xmr2.mdx. BlogPages.json
 * / news.opml are outside the data scopes by construction. External content
 * titles stay English via SKIP_KEYS in lib/json.mjs; iframe titles via the
 * attr whitelist in lib/mdx.mjs.
 *
 * Usage: node scripts/translate-ro/full.mjs
 */
import { readFileSync, writeFileSync, mkdirSync, readdirSync } from "node:fs";
import { dirname, join, relative } from "node:path";
import { fileURLToPath } from "node:url";
import { translateMdx } from "./lib/mdx.mjs";
import { translateJson } from "./lib/json.mjs";
import { cacheStats } from "./lib/lt.mjs";

const ROOT = join(dirname(fileURLToPath(import.meta.url)), "..", "..");
const P = (p) => join(ROOT, p);

const SKIP_PAGES = new Set(["blog-index.mdx", "pgp.mdx", "xmr2.mdx"]);

function ensureDir(file) {
  mkdirSync(dirname(file), { recursive: true });
}

/** Recursively list files under dir matching pred, as paths relative to base. */
function walk(dir, pred, out = []) {
  for (const entry of readdirSync(dir, { withFileTypes: true })) {
    const full = join(dir, entry.name);
    if (entry.isDirectory()) walk(full, pred, out);
    else if (pred(entry.name)) out.push(full);
  }
  return out;
}

async function main() {
  // 1. Pages.
  const pages = walk(P("src/pages/en"), (n) => n.endsWith(".mdx"))
    .filter((f) => !SKIP_PAGES.has(relative(P("src/pages/en"), f)))
    .sort();

  // 2. Data JSONs (page-specific + shared).
  const dataJobs = [
    ...walk(P("src/assets/data/pages/en"), (n) => n.endsWith(".json")).map((f) => ({
      src: f,
      base: P("src/assets/data/pages/en"),
      destBase: P("src/assets/data/pages/ro"),
      label: "pages",
    })),
    ...walk(P("src/assets/data/layout/en"), (n) => n.endsWith(".json")).map((f) => ({
      src: f,
      base: P("src/assets/data/layout/en"),
      destBase: P("src/assets/data/layout/ro"),
      label: "layout",
    })),
  ].sort((a, b) => a.src.localeCompare(b.src));

  console.log(`Translating ${pages.length} pages and ${dataJobs.length} JSON files…`);

  const failures = [];
  let done = 0;

  for (const srcFile of pages) {
    const rel = relative(P("src/pages/en"), srcFile);
    const dest = P(join("src/pages/ro", rel));
    try {
      const out = await translateMdx(readFileSync(srcFile, "utf8"));
      ensureDir(dest);
      writeFileSync(dest, out, "utf8");
      done++;
      console.log(`✓ pages/ro/${rel.replace(/\\/g, "/")}`);
    } catch (err) {
      failures.push(`pages/${rel}: ${err.message}`);
      console.error(`✗ pages/ro/${rel.replace(/\\/g, "/")}: ${err.message}`);
    }
  }

  for (const job of dataJobs) {
    const rel = relative(job.base, job.src);
    const dest = join(job.destBase, rel);
    try {
      const ro = await translateJson(JSON.parse(readFileSync(job.src, "utf8")));
      ensureDir(dest);
      writeFileSync(dest, JSON.stringify(ro, null, 2) + "\n", "utf8");
      done++;
      console.log(`✓ data/${job.label}/ro/${rel.replace(/\\/g, "/")}`);
    } catch (err) {
      failures.push(`data/${job.label}/${rel}: ${err.message}`);
      console.error(`✗ data/${job.label}/${rel.replace(/\\/g, "/")}: ${err.message}`);
    }
  }

  console.log(`\nDone: ${done} files, ${failures.length} failures.`);
  console.log("Cache stats:", JSON.stringify(cacheStats()));
  if (failures.length) {
    console.error("\nFailures:");
    for (const f of failures) console.error(`  - ${f}`);
    process.exitCode = 1;
  }
}

main().catch((err) => {
  console.error(err);
  process.exitCode = 1;
});
