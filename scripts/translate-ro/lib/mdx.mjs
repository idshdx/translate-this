/**
 * MDX translation engine (v2): translates at BLOCK level with full sentence
 * context by serializing markdown/JSX inline content to pseudo-HTML, sending
 * it through LibreTranslate's `format=html` mode (which preserves markup),
 * then restoring markdown/JSX back and splicing by exact offsets.
 *
 * - URLs/attrs/expressions/code are protected with `XXnXX` tokens.
 * - dfn/span `title` and `callToAction` attr values are translated as plain
 *   text segments and substituted back at restore time.
 * - Every HTML result is validated (token integrity, tag counts, length);
 *   on failure the block falls back to per-text-node (fragment) translation.
 */
import { unified } from "unified";
import remarkParse from "remark-parse";
import remarkMdx from "remark-mdx";
import { translateAll, translateHtml, isTranslatable } from "./lt.mjs";
import { applyFixups } from "./ro.mjs";

const FRONTMATTER_TEXT_KEYS = new Set(["title", "topic", "section_title"]);
const TK = (id) => `XX${id}XX`;
const TK_RE = /XX\d+XX/g;

const BLOCK_TYPES = new Set(["paragraph", "heading", "tableCell"]);
const SKIP_TYPES = new Set([
  "code",
  "mdxjsEsm",
  "mdxFlowExpression",
  "definition",
  "footnoteDefinition",
  "html",
  "yaml",
]);
const VERBATIM_TYPES = new Set([
  "inlineCode",
  "image",
  "imageReference",
  "mdxTextExpression",
  "break",
  "footnoteReference",
  "linkReference", // no children: `[ref][]` style — keep untouched
]);
/** Inline nodes that can be serialized as one pseudo-HTML block safely. */
const PHRASING_TYPES = new Set([
  "text",
  "emphasis",
  "strong",
  "delete",
  "link",
  "inlineCode",
  "image",
  "break",
  "html",
  "mdxTextExpression",
  "footnoteReference",
  "linkReference",
  "imageReference",
  "mdxJsxTextElement",
]);

function attributeIsTranslatable(elementName, attrName) {
  if (attrName === "callToAction") return true;
  if (attrName === "title" && (elementName === "dfn" || elementName === "span")) return true;
  return false;
}

const escapeHtml = (s) => s.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;");
const escapeAttr = (s) => s.replace(/&/g, "&amp;").replace(/"/g, "&quot;").replace(/</g, "&lt;");

const src = (node) => node.position && node.position.start.offset !== undefined
  ? { start: node.position.start.offset, end: node.position.end.offset }
  : null;

/** Mutable state for one block serialization. */
function newState() {
  return { nextId: 0, attrTks: new Map(), textAttrs: [] };
}

function addTk(state, kind, name, value) {
  const id = state.nextId++;
  state.attrTks.set(String(id), { kind, name, value });
  return TK(id);
}

// ---------------------------------------------------------------- serialize

function serializeInline(nodes, source, state) {
  return nodes.map((n) => serializeNode(n, source, state)).join("");
}

function tokenizeOpenTag(openSrc, node, source, state) {
  // Replace each attribute pair inside `openSrc` with `name="XXnXX"`.
  let out = openSrc;
  const replacements = [];
  for (const attr of node.attributes ?? []) {
    if (attr.type !== "mdxJsxAttribute") continue;
    const r = src(attr);
    if (!r) continue;
    const relStart = r.start - node.position.start.offset;
    const relEnd = r.end - node.position.start.offset;
    if (relStart < 0 || relEnd > openSrc.length) continue; // inside children — not open tag
    const pair = source.slice(r.start, r.end);
    const isExpr = typeof attr.value === "object" && attr.value !== null;
    const translatable =
      attributeIsTranslatable(node.name, attr.name) &&
      typeof attr.value === "string" &&
      isTranslatable(attr.value);
    if (translatable) {
      state.textAttrs.push({ name: attr.name, value: attr.value });
      replacements.push([relStart, relEnd, `${attr.name}="${addTk(state, "attrText", attr.name, attr.value)}"`]);
    } else if (isExpr) {
      // `name={expr}` → emit name="TK"; restore strips quotes.
      const expr = pair.slice(attr.name.length + 1); // `{expr}`
      replacements.push([relStart, relEnd, `${attr.name}="${addTk(state, "attrExpr", attr.name, expr)}"`]);
    } else if (typeof attr.value === "string") {
      replacements.push([relStart, relEnd, `${attr.name}="${addTk(state, "attrStr", attr.name, attr.value)}"`]);
    }
    // valueless attrs: leave as-is
  }
  for (const [s, e, rep] of replacements.reverse()) out = out.slice(0, s) + rep + out.slice(e);
  return out;
}

/**
 * Prepare a text run for MT: escape bare `&<>` (existing entities pass
 * through untouched), then replace backslash-escaped punctuation and
 * URL/email substrings with verbatim tokens — in ONE combined pass so a
 * URL containing an escape (`https://x/\_en`) becomes a single token, never
 * a token nested inside another token's value (restore is single-pass and
 * would leak the inner token text). The model must never see literal URLs
 * (it "translates" them — invite links get destroyed) or backslash escapes
 * (dropping the backslash flips emphasis).
 */
const PROTECT_RE =
  /\\[\p{P}\p{S}]|https?:\/\/[^\s<>()\[\]"']+|[\w.+-]+@[\w-]+(?:\.[\w-]+)+/gu;

function protectText(text, state) {
  const out = text
    .replace(/&(?![a-zA-Z#][a-zA-Z0-9]*;)/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;");
  return out.replace(PROTECT_RE, (m) => addVerbatimTk(state, m));
}

function serializeNode(node, source, state) {
  const r = src(node);
  switch (node.type) {
    case "text":
      // Use the raw source slice (not node.value): the parser strips
      // backslash escapes (`\*` → `*`), which would let MT drop the
      // backslash and create/destroy emphasis. Escapes are protected with
      // verbatim tokens; existing entities pass through un-double-escaped.
      return r
        ? protectText(source.slice(r.start, r.end), state)
        : escapeHtml(node.value);
    case "strong":
      return `<strong>${serializeInline(node.children ?? [], source, state)}</strong>`;
    case "emphasis":
      return `<em>${serializeInline(node.children ?? [], source, state)}</em>`;
    case "delete":
      return `<del>${serializeInline(node.children ?? [], source, state)}</del>`;
    case "link": {
      const kids = node.children ?? [];
      if (!r || !kids.length) return r ? addVerbatimTk(state, source.slice(r.start, r.end)) : "";
      // href TK stores the close suffix `](url)`; open becomes <a href="TK">.
      const close = source.slice(kids[kids.length - 1].position.end.offset, r.end);
      const tk = addVerbatimTk(state, close);
      return `<a href="${tk}">${serializeInline(kids, source, state)}</a>`;
    }
    case "mdxJsxTextElement":
    case "mdxJsxFlowElement": {
      const kids = node.children ?? [];
      if (!r) return "";
      if (!kids.length) return addVerbatimTk(state, source.slice(r.start, r.end));
      const innerStart = kids[0].position.start.offset;
      const innerEnd = kids[kids.length - 1].position.end.offset;
      const openSrc = source.slice(r.start, innerStart);
      const closeSrc = source.slice(innerEnd, r.end);
      return tokenizeOpenTag(openSrc, node, source, state) + serializeInline(kids, source, state) + closeSrc;
    }
    default:
      if (VERBATIM_TYPES.has(node.type) || !r) {
        return r ? addVerbatimTk(state, source.slice(r.start, r.end)) : escapeHtml(node.value ?? "");
      }
      // Unknown node with children: transparent.
      if (node.children) return serializeInline(node.children, source, state);
      return addVerbatimTk(state, source.slice(r.start, r.end));
  }
}

function addVerbatimTk(state, text) {
  return addTk(state, "verbatim", null, text);
}

// ---------------------------------------------------------------- segments

function pushBlock(segments, nodes, source, mode, elementNode = null) {
  const first = nodes[0];
  const last = nodes[nodes.length - 1];
  if (!first || !first.position) return;
  const start = elementNode ? elementNode.position.start.offset : first.position.start.offset;
  const end = elementNode ? elementNode.position.end.offset : last.position.end.offset;
  const state = newState();
  let html;
  if (elementNode) {
    const kids = elementNode.children;
    const innerStart = kids[0].position.start.offset;
    const innerEnd = kids[kids.length - 1].position.end.offset;
    const openSrc = source.slice(elementNode.position.start.offset, innerStart);
    const closeSrc = source.slice(innerEnd, elementNode.position.end.offset);
    html =
      tokenizeOpenTag(openSrc, elementNode, source, state) +
      serializeInline(kids, source, state) +
      closeSrc;
  } else {
    html = serializeInline(nodes, source, state);
  }
  if (!html.trim()) return;
  segments.push({
    kind: "html",
    start,
    end,
    html,
    attrTks: state.attrTks,
    textAttrs: state.textAttrs,
    mode,
  });
}

/** Fallback: per-text-node segments inside a failed block range. */
function fragmentSegments(nodes, source) {
  const out = [];
  const visit = (node) => {
    if (node.type === "text" && node.position && isTranslatable(node.value)) {
      out.push({ kind: "text", start: node.position.start.offset, end: node.position.end.offset, text: node.value });
      return;
    }
    if (SKIP_TYPES.has(node.type) || VERBATIM_TYPES.has(node.type)) return;
    if (node.type === "mdxJsxTextElement" || node.type === "mdxJsxFlowElement") {
      for (const attr of node.attributes ?? []) {
        if (
          attr.type === "mdxJsxAttribute" &&
          typeof attr.value === "string" &&
          attributeIsTranslatable(node.name, attr.name) &&
          isTranslatable(attr.value)
        ) {
          const r = src(attr);
          if (!r) continue;
          const vs = r.start + attr.name.length + 2;
          out.push({ kind: "text", start: vs, end: vs + attr.value.length, text: attr.value });
        }
      }
    }
    for (const child of node.children ?? []) visit(child);
  };
  nodes.forEach(visit);
  return out;
}

function collectSegments(tree, source) {
  const segments = [];

  const walk = (node) => {
    if (SKIP_TYPES.has(node.type)) return;

    if (BLOCK_TYPES.has(node.type)) {
      const kids = (node.children ?? []).filter((c) => c.position);
      if (kids.length) pushBlock(segments, kids, source, "block");
      return;
    }

    if (node.type === "text") {
      // Direct text child of a JSX flow element (e.g. inside <Hero>).
      if (node.position && isTranslatable(node.value)) {
        segments.push({
          kind: "html",
          start: node.position.start.offset,
          end: node.position.end.offset,
          html: escapeHtml(node.value),
          attrTks: new Map(),
          textAttrs: [],
          mode: "block",
        });
      }
      return;
    }

    if (node.type === "mdxJsxFlowElement" || node.type === "mdxJsxTextElement") {
      const kids = node.children ?? [];
      if (!kids.length) {
        // Self-closing element: only patch translatable attrs (callToAction...).
        const r = src(node);
        if (!r) return;
        const textAttrs = [];
        for (const attr of node.attributes ?? []) {
          if (
            attr.type === "mdxJsxAttribute" &&
            typeof attr.value === "string" &&
            attributeIsTranslatable(node.name, attr.name) &&
            isTranslatable(attr.value)
          ) {
            textAttrs.push({ name: attr.name, value: attr.value });
          }
        }
        if (textAttrs.length) {
          segments.push({ kind: "patch", start: r.start, end: r.end, textAttrs, src: source.slice(r.start, r.end) });
        }
        return;
      }
      // Only serialize the element as one inline block when EVERY kid is
      // phrasing content; anything block-like (list, table, paragraph,
      // nested flow elements…) means we walk kids transparently instead,
      // so block markers are never flattened away.
      const hasNonPhrasingKid = kids.some((c) => !PHRASING_TYPES.has(c.type));
      if (hasNonPhrasingKid) {
        kids.forEach(walk); // transparent: wrapper tags stay untouched
        return;
      }
      // Phrasing-only JSX element (dfn at top level, <Highlighting>, slot spans…)
      pushBlock(segments, [node], source, "block", node);
      return;
    }

    for (const child of node.children ?? []) walk(child);
  };

  walk(tree);
  segments.sort((a, b) => a.start - b.start);
  for (let i = 1; i < segments.length; i++) {
    if (segments[i].start < segments[i - 1].end) {
      throw new Error(`Overlapping segments at ${segments[i].start}`);
    }
  }
  return segments;
}

// ---------------------------------------------------------------- restore

function visibleLength(html) {
  return html.replace(/<[^>]*>/g, "").replace(TK_RE, "").replace(/&[a-z]+;/gi, "").trim().length;
}

/** Split html into [text, tag, text, tag, …] — texts at even indices. */
function splitRuns(html) {
  return html.split(/(<[^>]*>)/);
}

function validate(seg, out) {
  if (typeof out !== "string" || !out.trim()) return false;
  const inToks = (seg.html.match(TK_RE) || []).slice().sort();
  const outToks = (out.match(TK_RE) || []).slice().sort();
  if (inToks.join(",") !== outToks.join(",")) return false;
  if (/[{}]/.test(out)) return false; // expressions were all tokenized away
  // Tag sequences must be byte-identical (structure safety), which also
  // subsumes the old `<`/`>` counts and per-attr `name="XX` checks.
  const inParts = splitRuns(seg.html);
  const outParts = splitRuns(out);
  if (inParts.length !== outParts.length) return false;
  for (let i = 1; i < inParts.length; i += 2) {
    if (inParts[i] !== outParts[i]) return false;
  }
  // A source text run with letters must not translate to nothing.
  for (let i = 0; i < inParts.length; i += 2) {
    if (/[\p{L}]{2,}/u.test(inParts[i]) && !outParts[i].trim()) return false;
  }
  const vi = visibleLength(seg.html);
  const vo = visibleLength(out);
  if (vi > 0 && vo < vi * 0.25) return false;
  if (seg.html.length > 60 && out === seg.html) return false; // model echoed English
  return true;
}

/**
 * LibreTranslate translates each tag-separated text run independently and
 * trims it, so boundaries between runs can lose whitespace or a leading
 * punctuation mark (`, even if …` → `Chiar dacă …`, glue after `](url)`).
 * Force every boundary back to the source: exact lead/trail whitespace per
 * run, and re-attach leading/trailing punctuation the model trimmed.
 */
function reconcileRuns(srcHtml, outHtml) {
  const a = splitRuns(srcHtml);
  const b = splitRuns(outHtml);
  if (a.length !== b.length) return outHtml; // defensive; validate() guarantees
  const parts = [];
  for (let i = 0; i < a.length; i += 2) {
    const src = a[i];
    const leadWs = src.match(/^\s*/)[0];
    const trailWs = src.match(/\s*$/)[0];
    const srcCore = src.slice(leadWs.length, src.length - trailWs.length);
    let outCore = b[i].trim();
    // Leading punctuation trimmed by the model (", even if…" → "Chiar dacă…").
    const leadPunct = srcCore.match(/^[^\p{L}\p{N}]+/u)?.[0] ?? "";
    if (leadPunct && (!outCore || /[\p{L}\p{N}]/u.test(outCore[0]))) {
      outCore = leadPunct + outCore;
    }
    // Trailing sentence punctuation the model dropped ("bad." → "rău").
    const trailPunct = srcCore.match(/[^\p{L}\p{N}\s]+$/u)?.[0] ?? "";
    if (trailPunct && (!outCore || /[\p{L}\p{N}]/u.test(outCore.at(-1)))) {
      outCore += trailPunct;
    }
    parts.push(leadWs + outCore + trailWs, a[i + 1] ?? "");
  }
  return parts.join("");
}

/** Restore a validated html translation to MDX source text. */
function restore(seg, out, textMap) {
  let s = reconcileRuns(seg.html, out);

  // 1. Link tags: <a href="XXiXX"> … </a>  →  [ … ](close)
  const aStack = [];
  s = s.replace(/<a href="(XX\d+XX)">|<\/a>/g, (m, tkId) => {
    if (tkId) {
      const tk = seg.attrTks.get(tkId.match(/\d+/)[0]);
      aStack.push(tk.value);
      return "[";
    }
    const close = aStack.pop();
    return close ?? "";
  });

  // 2. Attribute tokens: name="XXiXX" → restored pair (or bare token cleanup).
  for (const [id, tk] of seg.attrTks) {
    const token = TK(id);
    if (tk.kind === "attrText") {
      const translated = textMap.get(tk.value) ?? tk.value;
      s = s.split(`${tk.name}="${token}"`).join(`${tk.name}="${escapeAttr(translated)}"`);
    } else if (tk.kind === "attrExpr") {
      s = s.split(`${tk.name}="${token}"`).join(`${tk.name}=${tk.value}`);
    } else if (tk.kind === "attrStr") {
      s = s.split(`${tk.name}="${token}"`).join(`${tk.name}="${escapeAttr(tk.value)}"`);
    }
  }

  // 3. Remaining verbatim tokens (code, images, expressions, link closes…).
  s = s.replace(TK_RE, (m) => {
    const tk = seg.attrTks.get(m.match(/\d+/)[0]);
    return tk && tk.kind === "verbatim" ? tk.value : m;
  });

  // 4. Synthesized tags back to markdown.
  s = s
    .replaceAll("<strong>", "**")
    .replaceAll("</strong>", "**")
    .replaceAll("<em>", "_")
    .replaceAll("</em>", "_")
    .replaceAll("<del>", "~~")
    .replaceAll("</del>", "~~");

  return s;
}

/** Patch segment (self-closing JSX): substitute translated attr values. */
function restorePatch(seg, textMap) {
  let out = seg.src;
  for (const { name, value } of seg.textAttrs) {
    const translated = textMap.get(value) ?? value;
    out = out.split(`${name}="${value}"`).join(`${name}="${escapeAttr(translated)}"`);
  }
  return out;
}

// ---------------------------------------------------------------- frontmatter

function yamlValue(original, translated) {
  const quoted = /^["'].*["']$/.test(original.trim());
  if (quoted) return `"${translated.replace(/"/g, '\\"')}"`;
  if (/^[^\s:#{}[\],&*!|>%@`"']+$/.test(translated)) return translated;
  return `"${translated.replace(/"/g, '\\"')}"`;
}

async function translateFrontmatter(fm, eol = "\n") {
  const lines = fm.split(/\r?\n/);
  const keys = [];
  lines.forEach((line, i) => {
    const m = line.match(/^(\w+):\s*(.*)$/);
    if (m && FRONTMATTER_TEXT_KEYS.has(m[1]) && isTranslatable(m[2])) keys.push([i, m[1], m[2]]);
  });
  if (!keys.length) return fm;
  const map = await translateAll(keys.map(([, , v]) => v));
  for (const [i, key, value] of keys) {
    lines[i] = `${key}: ${yamlValue(value, map.get(value) ?? value)}`;
  }
  return lines.join(eol);
}

// ---------------------------------------------------------------- main

export async function translateMdx(source) {
  const fmMatch = source.match(/^---\r?\n([\s\S]*?)\r?\n---\r?\n?/);
  if (!fmMatch) throw new Error("No frontmatter found");
  const eol = source.includes("\r\n") ? "\r\n" : "\n";
  const fmBody = fmMatch[1];
  const body = source.slice(fmMatch[0].length);

  const tree = unified().use(remarkParse).use(remarkMdx).parse(body);
  const segments = collectSegments(tree, body);

  // Phase 1 — plain-text segments: frontmatter + dfn titles + callToAction.
  const fmKeys = [];
  fmBody.split(/\r?\n/).forEach((line) => {
    const m = line.match(/^(\w+):\s*(.*)$/);
    if (m && FRONTMATTER_TEXT_KEYS.has(m[1]) && isTranslatable(m[2])) fmKeys.push(m[2]);
  });
  const textSegs = segments.filter((s) => s.kind !== "html");
  const textSources = [
    ...fmKeys,
    ...textSegs.flatMap((s) => s.textAttrs.map((a) => a.value)),
    ...segments.filter((s) => s.kind === "html").flatMap((s) => s.textAttrs.map((a) => a.value)),
  ];
  const textMap = await translateAll(textSources);

  // Phase 2 — block-level html segments.
  const htmlSegs = segments.filter((s) => s.kind === "html");
  const translated = await translateHtml(htmlSegs.map((s) => s.html));

  // Phase 3 — validate; failures fall back to fragment segments.
  const fragments = [];
  const applied = []; // {seg, out}
  let fellBack = 0;
  // Fragments are extracted once from the tree, then filtered per failed block.
  const allFragments = fragmentSegments([tree], body);
  htmlSegs.forEach((seg) => {
    const out = translated.get(seg.html) ?? "";
    if (validate(seg, out)) applied.push({ seg, out });
    else {
      fellBack++;
      if (process.env.TRANSLATE_DEBUG) {
        console.error(`  ! fallback to fragments: ${JSON.stringify(seg.html.slice(0, 90))}`);
      }
      fragments.push(...allFragments.filter((f) => f.start >= seg.start && f.end <= seg.end));
    }
  });
  if (process.env.TRANSLATE_DEBUG) {
    console.error(`  · blocks: ${htmlSegs.length}, html-applied: ${applied.length}, fell-back: ${fellBack}, fragments: ${fragments.length}`);
  }

  const fragMap = await translateAll(fragments.map((f) => f.text));

  // Phase 4 — splice everything back (end → start keeps offsets valid).
  let result = body;
  const splices = [
    ...applied.map(({ seg, out }) => ({ start: seg.start, end: seg.end, text: restore(seg, out, textMap) })),
    ...segments
      .filter((s) => s.kind === "patch")
      .map((s) => ({ start: s.start, end: s.end, text: restorePatch(s, textMap) })),
    ...fragments.map((f) => ({ start: f.start, end: f.end, text: fragMap.get(f.text) ?? f.text })),
  ].sort((a, b) => b.start - a.start);

  for (const s of splices) result = result.slice(0, s.start) + s.text + result.slice(s.end);

  const fmOut = await translateFrontmatter(fmBody, eol);
  let out = `---${eol}${fmOut}${eol}---${eol}${result}`;
  out = out.replaceAll("data/pages/en/", "data/pages/ro/");
  // Post-splice artifact fixups (idempotent; catches cross-run clashes that
  // only exist after the runs are rejoined, e.g. `un [dreptul omului]`).
  out = applyFixups(out);
  return out;
}

