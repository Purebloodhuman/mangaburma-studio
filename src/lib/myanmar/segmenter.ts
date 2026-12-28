/**
 * Burmese (Myanmar Unicode) syllable-aware segmentation and balanced line-wrapping.
 *
 * Unlike English, Burmese rarely places spaces between words. Naive canvas wrapping
 * either overflows speech bubbles or splits combining marks (virama stacks ္, medials ြွှ,
 * pre-base vowels ေ, asat ်) across lines and breaks glyph shaping.
 */

import type { LanguageCode } from "@/types";

const MYANMAR_CHAR_RE = /[\u1000-\u109F\uAA60-\uAA7F\uA9E0-\uA9FF]/;
const VIRAMA = "\u1039";
const ASAT = "\u103A";
const MYANMAR_CONSONANT_RE = /[\u1000-\u1021\u1023-\u1027\u1029\u102A\u103F\u104E]/;
const MYANMAR_DEPENDENT_RE = /[\u102B-\u103E\u1056-\u1059\u105E-\u1060\u1062-\u1064\u1067-\u106D\u1071-\u1074\u1082-\u108D\u108F\u109A-\u109D]/;
const CJK_TRAILING_PUNCT_RE = /^[。、，．！？…」』）】》・ー～…!?.,;:)\]”’"っゃゅょッャュョぁぃぅぇぉァィゥェォ]+$/;
const CJK_OPENING_PUNCT_RE = /^[「『（【《(\[“‘"]+$/;

export function containsMyanmar(text: string): boolean {
  return MYANMAR_CHAR_RE.test(text);
}

/**
 * Language-aware tokenizer for speech-bubble line wrapping:
 * - Burmese ("my"): Myanmar syllable segmentation (never splits virama/medials/vowels)
 * - Japanese / Chinese ("ja", "zh-Hans", "zh-Hant"): CJK grapheme tokens with kinsoku rules
 * - English ("en"): word-level tokens keeping attached punctuation intact
 */
export function segmentMangaTokens(
  text: string,
  targetLang: LanguageCode = "my"
): string[] {
  const normalized = text.normalize("NFC");
  if (!normalized) return [];

  if (targetLang === "my") {
    return segmentBurmeseTokens(normalized);
  }

  if (targetLang === "en") {
    const parts = normalized.match(/\S+|\s+/g) || [normalized];
    const merged: string[] = [];
    for (const part of parts) {
      if (merged.length > 0 && /^[!?.,;:)\]”’"…]+$/.test(part)) {
        merged[merged.length - 1] += part;
      } else {
        merged.push(part);
      }
    }
    return merged;
  }

  // Japanese & Chinese: keep ASCII/number runs together, apply kinsoku shori rules
  const rawUnits: string[] = [];
  if (typeof Intl !== "undefined" && "Segmenter" in Intl) {
    try {
      const seg = new Intl.Segmenter(targetLang, { granularity: "grapheme" });
      for (const s of seg.segment(normalized)) {
        rawUnits.push(s.segment);
      }
    } catch {
      rawUnits.push(...Array.from(normalized));
    }
  } else {
    rawUnits.push(...Array.from(normalized));
  }

  const grouped: string[] = [];
  let i = 0;
  while (i < rawUnits.length) {
    const ch = rawUnits[i];
    if (/^[A-Za-z0-9]$/.test(ch)) {
      let word = ch;
      i += 1;
      while (i < rawUnits.length && /^[A-Za-z0-9'\-]$/.test(rawUnits[i])) {
        word += rawUnits[i];
        i += 1;
      }
      grouped.push(word);
      continue;
    }
    grouped.push(ch);
    i += 1;
  }

  // Apply kinsoku rules: attach closing punctuation to previous token, opening punctuation to next
  const out: string[] = [];
  let pendingPrefix = "";
  for (const tok of grouped) {
    if (CJK_OPENING_PUNCT_RE.test(tok)) {
      pendingPrefix += tok;
      continue;
    }
    if (pendingPrefix) {
      out.push(pendingPrefix + tok);
      pendingPrefix = "";
      continue;
    }
    if (out.length > 0 && CJK_TRAILING_PUNCT_RE.test(tok)) {
      out[out.length - 1] += tok;
      continue;
    }
    out.push(tok);
  }
  if (pendingPrefix) {
    if (out.length > 0) out[out.length - 1] += pendingPrefix;
    else out.push(pendingPrefix);
  }
  return out;
}

/**
 * Segment a Myanmar/mixed string into indivisible syllable/word tokens so line
 * wrapping NEVER splits stacked consonants (္ + C), kinzi (င်္ + C), medials, or vowels.
 */
export function segmentBurmeseTokens(text: string): string[] {
  const normalized = text.normalize("NFC");
  if (!normalized) return [];

  // First try Intl.Segmenter('my', { granularity: 'word' }) when available and refine
  // any long unbroken Myanmar runs into safe syllable units so tight ovals can wrap.
  const rawChunks: string[] = [];
  if (typeof Intl !== "undefined" && "Segmenter" in Intl) {
    try {
      const segmenter = new Intl.Segmenter("my", { granularity: "word" });
      for (const seg of segmenter.segment(normalized)) {
        rawChunks.push(seg.segment);
      }
    } catch {
      rawChunks.push(normalized);
    }
  } else {
    rawChunks.push(normalized);
  }

  const tokens: string[] = [];
  for (const chunk of rawChunks) {
    if (!containsMyanmar(chunk) || chunk.length <= 6) {
      tokens.push(chunk);
    } else {
      tokens.push(...splitMyanmarSyllables(chunk));
    }
  }

  // Merge punctuation (။ ၊ ! ? . , ) ” ») onto the preceding token so punctuation never starts a line
  const merged: string[] = [];
  const trailingPunct = /^[\u104A\u104B!?.,;:)\]”’"…]+$/;
  for (const tok of tokens) {
    if (merged.length > 0 && trailingPunct.test(tok)) {
      merged[merged.length - 1] += tok;
    } else {
      merged.push(tok);
    }
  }
  return merged;
}

/**
 * Deterministic Myanmar Unicode syllable breaker:
 * Keeps consonant + optional stacked consonant (္C) + medials + vowels + tone marks + killer (C်) together.
 */
export function splitMyanmarSyllables(text: string): string[] {
  const chars = Array.from(text);
  const syllables: string[] = [];
  let current = "";

  for (let i = 0; i < chars.length; i++) {
    const ch = chars[i];
    const prev = i > 0 ? chars[i - 1] : "";
    const next = i + 1 < chars.length ? chars[i + 1] : "";
    const next2 = i + 2 < chars.length ? chars[i + 2] : "";

    if (!current) {
      current = ch;
      continue;
    }

    // Never break if current char is dependent mark, virama, or follows virama (subjoined consonant)
    if (MYANMAR_DEPENDENT_RE.test(ch) || ch === VIRAMA || prev === VIRAMA) {
      current += ch;
      continue;
    }

    // Attach final coda consonant followed by asat (e.g., က်, င်, တ်, ပ်, မ်) or kinzi (င်္ + C)
    if (MYANMAR_CONSONANT_RE.test(ch) && next === ASAT) {
      // If followed by ် + ္ (kinzi), keep going; if followed by ် + non-virama, attach to current syllable
      if (next2 !== VIRAMA) {
        current += ch;
        continue;
      }
    }

    // Start a new syllable on a new base consonant / Myanmar punctuation / space
    if (MYANMAR_CONSONANT_RE.test(ch) || /\s/.test(ch) || ch === "\u104A" || ch === "\u104B") {
      syllables.push(current);
      current = ch;
      continue;
    }

    current += ch;
  }

  if (current) {
    syllables.push(current);
  }
  return syllables;
}

/**
 * Wrap Burmese/English text into lines that fit within `maxWidth`, then balance
 * line lengths so oval manga speech bubbles look natural and avoid 1-syllable orphans.
 */
export function wrapBurmeseTextBalanced(
  text: string,
  maxWidth: number,
  measureWidth: (s: string) => number,
  targetLang: LanguageCode = "my"
): string[] {
  const safeMax = Math.max(24, maxWidth);
  const paragraphs = text.normalize("NFC").split(/\r?\n/);
  const result: string[] = [];

  for (const para of paragraphs) {
    const trimmed = para.trim();
    if (!trimmed) {
      result.push("");
      continue;
    }

    if (measureWidth(trimmed) <= safeMax) {
      result.push(trimmed);
      continue;
    }

    const tokens = segmentMangaTokens(trimmed, targetLang);
    const greedyLines = greedyWrap(tokens, safeMax, measureWidth);

    if (greedyLines.length <= 1) {
      result.push(...greedyLines);
      continue;
    }

    // Try balancing target width downward so lines have even widths without adding extra lines
    const targetLines = greedyLines.length;
    const totalWidth = measureWidth(trimmed);
    const idealWidth = Math.min(safeMax, Math.max(totalWidth / targetLines * 1.12, safeMax * 0.58));
    const balanced = greedyWrap(tokens, idealWidth, measureWidth);

    if (balanced.length === targetLines && balanced.every((l) => measureWidth(l) <= safeMax)) {
      result.push(...balanced);
    } else {
      result.push(...greedyLines);
    }
  }

  return result;
}

/**
 * Wrap Burmese/English text into an oval/diamond silhouette tailored for curved manga
 * speech bubbles: middle lines get full width while top and bottom lines narrow gently
 * to follow the curved ellipse wall without splitting Myanmar syllables.
 */
export function wrapBurmeseTextOval(
  text: string,
  maxWidth: number,
  measureWidth: (s: string) => number,
  targetLang: LanguageCode = "my"
): string[] {
  const baseLines = wrapBurmeseTextBalanced(text, maxWidth, measureWidth, targetLang);
  if (baseLines.length < 3) {
    return baseLines;
  }

  const safeMax = Math.max(24, maxWidth);
  const paragraphs = text.normalize("NFC").split(/\r?\n/);
  const result: string[] = [];

  for (const para of paragraphs) {
    const trimmed = para.trim();
    if (!trimmed) {
      result.push("");
      continue;
    }

    const paraBase = wrapBurmeseTextBalanced(trimmed, safeMax, measureWidth, targetLang);
    const n = paraBase.length;
    if (n < 3) {
      result.push(...paraBase);
      continue;
    }

    const tokens = segmentMangaTokens(trimmed, targetLang);
    // Build elliptical width factors per line: narrowest at top/bottom, widest across middle
    const buildProfile = (lineCount: number, curvature: number): number[] => {
      const widths: number[] = [];
      for (let i = 0; i < lineCount; i++) {
        const t = ((i + 0.5) / lineCount) * 2 - 1; // (-1, 1)
        const factor = Math.sqrt(Math.max(0.5, 1 - (t * curvature) ** 2));
        widths.push(Math.max(24, safeMax * factor));
      }
      return widths;
    };

    // Try a clean oval profile with the same line count `n`; if slightly tight, ease curvature
    let chosen: string[] | null = null;
    for (const curvature of [0.64, 0.52, 0.4]) {
      const profile = buildProfile(n, curvature);
      const wrapped = profileWrap(tokens, profile, safeMax, measureWidth);
      if (
        wrapped.length === n &&
        wrapped.every((ln, idx) => {
          const w = measureWidth(ln);
          return w <= safeMax && w <= profile[idx] * 1.02;
        })
      ) {
        // Ensure top/bottom aren't tiny 1-2 char orphans compared to middle
        const midW = measureWidth(wrapped[Math.floor(n / 2)]);
        const lastW = measureWidth(wrapped[n - 1]);
        if (lastW >= midW * 0.28 || wrapped[n - 1].length >= 4) {
          chosen = wrapped;
          break;
        }
      }
    }

    result.push(...(chosen || paraBase));
  }

  return result;
}

function profileWrap(
  tokens: string[],
  lineWidths: number[],
  fallbackMaxWidth: number,
  measureWidth: (s: string) => number
): string[] {
  const lines: string[] = [];
  let current = "";

  for (const rawToken of tokens) {
    const token = current === "" ? rawToken.replace(/^\s+/, "") : rawToken;
    if (!token) continue;

    const limit = lineWidths[Math.min(lines.length, lineWidths.length - 1)] ?? fallbackMaxWidth;
    const candidate = current + token;
    if (!current || measureWidth(candidate.trimEnd()) <= limit) {
      current = candidate;
    } else {
      lines.push(current.trim());
      current = token.replace(/^\s+/, "");
    }
  }

  if (current.trim()) {
    lines.push(current.trim());
  }
  return lines;
}

function greedyWrap(
  tokens: string[],
  maxWidth: number,
  measureWidth: (s: string) => number
): string[] {
  const lines: string[] = [];
  let current = "";

  for (const rawToken of tokens) {
    const token = current === "" ? rawToken.replace(/^\s+/, "") : rawToken;
    if (!token) continue;

    const candidate = current + token;
    if (!current || measureWidth(candidate.trimEnd()) <= maxWidth) {
      current = candidate;
    } else {
      lines.push(current.trim());
      current = token.replace(/^\s+/, "");
    }
  }

  if (current.trim()) {
    lines.push(current.trim());
  }
  return lines;
}
