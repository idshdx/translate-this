/**
 * Proof of concept: translate a single page (about.mdx) + its data file +
 * the layout JSONs that /ro/ pages import at build time, wire `ro` into
 * config.json, and create the flag SVG.
 *
 * Usage: node scripts/translate-ro/poc.mjs
 */
import { readFileSync, writeFileSync, mkdirSync, copyFileSync, existsSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { translateMdx } from "./lib/mdx.mjs";
import { translateJson } from "./lib/json.mjs";
import { cacheStats } from "./lib/lt.mjs";

const ROOT = join(dirname(fileURLToPath(import.meta.url)), "..", "..");
const P = (p) => join(ROOT, p);

const FLAG_SVG = `<?xml version="1.0" encoding="UTF-8"?>
<svg xmlns="http://www.w3.org/2000/svg" width="1300" height="650">
<rect width="1300" height="650" fill="#FCD116"/>
<rect width="433.33" height="650" fill="#002B7F"/>
<rect x="866.67" width="433.33" height="650" fill="#CE1126"/>
</svg>
`;

function ensureDir(file) {
  mkdirSync(dirname(file), { recursive: true });
}

async function poc() {
  // 1. The page itself.
  const src = readFileSync(P("src/pages/en/about.mdx"), "utf8");
  const out = await translateMdx(src);
  const dest = P("src/pages/ro/about.mdx");
  ensureDir(dest);
  writeFileSync(dest, out, "utf8");
  console.log(`✓ src/pages/ro/about.mdx (${out.length} bytes)`);

  // 2. The page's data file (values only; names stay English).
  const teamSrc = JSON.parse(readFileSync(P("src/assets/data/pages/en/about/Team.json"), "utf8"));
  const teamRo = await translateJson(teamSrc);
  const teamDest = P("src/assets/data/pages/ro/about/Team.json");
  ensureDir(teamDest);
  writeFileSync(teamDest, JSON.stringify(teamRo, null, 2) + "\n", "utf8");
  console.log(`✓ src/assets/data/pages/ro/about/Team.json`);

  // 3. Layout JSONs — /ro/ pages import these dynamically at build time.
  for (const rel of ["Header.json", "Footer.json", "guides/Actions.json"]) {
    const data = JSON.parse(readFileSync(P(`src/assets/data/layout/en/${rel}`), "utf8"));
    const ro = await translateJson(data);
    const destFile = P(`src/assets/data/layout/ro/${rel}`);
    ensureDir(destFile);
    writeFileSync(destFile, JSON.stringify(ro, null, 2) + "\n", "utf8");
    console.log(`✓ src/assets/data/layout/ro/${rel} → ${JSON.stringify(ro)}`);
  }

  // 4. config.json — add the ro language entry (weight 2, after en).
  const configPath = P("config.json");
  const config = JSON.parse(readFileSync(configPath, "utf8"));
  if (!config.languages.some((l) => l.code === "ro")) {
    config.languages.push({
      code: "ro",
      name: "Română",
      weight: 2,
      image: "/images/languages/ro.svg",
    });
    writeFileSync(configPath, JSON.stringify(config, null, 2) + "\n", "utf8");
    console.log(`✓ config.json: added ro`);
  } else {
    console.log(`· config.json already has ro`);
  }

  // 5. Flag icon.
  const flag = P("public/images/languages/ro.svg");
  if (!existsSync(flag)) {
    writeFileSync(flag, FLAG_SVG, "utf8");
    console.log(`✓ public/images/languages/ro.svg`);
  }

  console.log(`\nCache stats: ${JSON.stringify(cacheStats())}`);
}

poc().catch((e) => {
  console.error(e);
  process.exit(1);
});
