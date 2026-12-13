/**
 * Persistent translation cache: source text -> Romanian text.
 * Keyed by exact source string so identical inputs (e.g. "Website", criteria
 * labels) always resolve to the same output across files and runs.
 */
import { readFileSync, writeFileSync, mkdirSync, existsSync, renameSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

const HERE = dirname(fileURLToPath(import.meta.url));
export const CACHE_PATH = join(HERE, "..", ".cache.json");

export class Cache {
  constructor(path = CACHE_PATH) {
    this.path = path;
    this.data = existsSync(path) ? JSON.parse(readFileSync(path, "utf8")) : {};
    this.dirty = false;
    this.hits = 0;
    this.misses = 0;
  }

  get(source) {
    const hit = this.data[source];
    if (hit !== undefined) this.hits++;
    else this.misses++;
    return hit;
  }

  set(source, translated) {
    this.data[source] = translated;
    this.dirty = true;
  }

  save() {
    if (!this.dirty) return;
    mkdirSync(dirname(this.path), { recursive: true });
    // Atomic-ish write so an interrupted run never corrupts the cache.
    const tmp = this.path + ".tmp";
    writeFileSync(tmp, JSON.stringify(this.data, null, 1), "utf8");
    renameSync(tmp, this.path);
    this.dirty = false;
  }
}
