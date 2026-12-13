/**
 * Romanian post-processing: diacritic normalization + glossary corrections.
 *
 * Argos models sometimes emit legacy cedilla forms instead of the standard
 * Romanian comma-below forms, and occasionally leave English technical terms
 * untranslated. Both are fixed here.
 */

// Cedilla forms (U+015E/015F/0162/0163, plus combining U+0326 variants)
// -> comma-below forms U+0218/0219/021A/021B.
// Tilde forms (ã/õ) never occur in Romanian (or in this corpus' English
// source) — Argos occasionally emits them for "ă" ("Acasã", "Notã").
export function normalizeDiacritics(text) {
  return text
    .normalize("NFC")
    .replace(/[sţ]\u0326/g, (m) => (m[0] === "s" ? "ș" : "ț"))
    .replace(/[SŢ]\u0326/g, (m) => (m[0] === "S" ? "Ș" : "Ț"))
    .replace(/ş/g, "ș")
    .replace(/Ş/g, "Ș")
    .replace(/ţ/g, "ț")
    .replace(/Ţ/g, "Ț")
    .replace(/ã/g, "ă")
    .replace(/Ã/g, "Ă")
    .replace(/õ/g, "ă")
    .replace(/Õ/g, "Ă");
}

/**
 * Glossary: English terms that sometimes survive MT, with the preferred
 * Romanian rendering. Applied only when the English term is still present in
 * the output (word-boundary match), so already-correct text is untouched.
 * Order matters: multi-word phrases before their single-word parts.
 */
const GLOSSARY = [
  ["threat model", "model de amenințare"],
  ["threat models", "modele de amenințare"],
  ["mass surveillance", "supraveghere în masă"],
  ["metadata", "metadate"],
  ["surveillance capitalism", "capitalism de supraveghere"],
  ["two-factor authentication", "autentificare cu doi factori"],
  ["multi-factor authentication", "autentificare cu mai mulți factori"],
  ["password manager", "manager de parole"],
  ["password managers", "manageri de parole"],
  ["virtual private network", "rețea privată virtuală"],
  ["virtual private networks", "rețele private virtuale"],
  ["end-to-end encryption", "criptare de la capăt la capăt"],
  ["open source", "open source"],
  ["privacy policy", "politica de confidențialitate"],
  // Short fragments before a link that the model sometimes leaves in English.
  ["Privacy is a", "Confidențialitatea este un"],
];

const escapeRegExp = (s) => s.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");

export function applyGlossary(text) {
  let out = text;
  for (const [en, ro] of GLOSSARY) {
    const re = new RegExp(`(?<![\\p{L}\\p{N}])${escapeRegExp(en)}(?![\\p{L}\\p{N}])`, "giu");
    out = out.replace(re, (m) => {
      // Preserve capitalization of the match.
      const first = m[0];
      if (first === first.toUpperCase() && first !== first.toLowerCase()) {
        return ro.charAt(0).toUpperCase() + ro.slice(1);
      }
      return ro;
    });
  }
  return out;
}

/**
 * Targeted MT-artifact fixups. Unlike the glossary these never replace
 * English text, so they are safe to re-apply on the final spliced document
 * (idempotent) — which is how cross-run artifacts that only exist after
 * splicing (e.g. `un [dreptul omului]`) get caught.
 */
const FIXUPS = [
  // A leading English "The "/"a" before a tag is mistranslated as a
  // standalone "ă" — never a valid Romanian word. Remove it, keeping exactly
  // one space boundary: `- **ă [Model` → `- **[Model`, `. ă [model` → `. [model`.
  [/(^|[^\p{L}\p{N}])[ăĂ]\s?/gu, "$1"],
  // Split-run article clash: MT picks the indefinite article before a link
  // ("Privacy is a [human right]") while the link text carries the definite
  // article → "un dreptul omului" is ungrammatical.
  [/un (\[)?dreptul omulu/gu, "un $1drept al omulu"],
];

export function applyFixups(text) {
  let out = text;
  for (const [re, replacement] of FIXUPS) out = out.replace(re, replacement);
  return out;
}

export function postProcess(text) {
  return applyFixups(applyGlossary(normalizeDiacritics(text)));
}
