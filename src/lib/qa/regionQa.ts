import type { TextRegion } from "@/types";

export type QaIssueCode =
  | "empty"
  | "script_leak"
  | "untranslated"
  | "low_ocr"
  | "overflow_risk";

export interface QaIssue {
  code: QaIssueCode;
  label: string;
  severity: "error" | "warn";
  detail: string;
}

const FOREIGN_SCRIPT_RE =
  /[\u0400-\u052f\u0600-\u06ff\u0900-\u097f\u0e00-\u0e7f\u0e80-\u0eff\u10a0-\u10ff\u1200-\u137f\u1780-\u17ff\u3040-\u30ff\u3400-\u4dbf\u4e00-\u9fff\uac00-\ud7af]/;
const MYANMAR_CHAR_RE = /[\u1000-\u109f]/;
const LATIN_WORD_RE = /[A-Za-z]{2,}/g;

/**
 * Evaluate lightweight, high-signal QA warnings for a single manga text region so
 * proofreaders can jump directly to the ~5-10% of bubbles needing manual attention.
 */
export function getRegionQaIssues(
  region: TextRegion,
  keepNamesInEnglish = false
): QaIssue[] {
  if (region.deleted) return [];
  const issues: QaIssue[] = [];
  const eng = (region.englishText || "").trim();
  const bur = (region.burmeseText || "").trim();

  if (eng && !bur) {
    issues.push({
      code: "empty",
      label: "Empty",
      severity: "error",
      detail: "English text was detected, but Burmese translation is empty.",
    });
    return issues;
  }

  if (bur && FOREIGN_SCRIPT_RE.test(bur)) {
    issues.push({
      code: "script_leak",
      label: "Script Leak",
      severity: "error",
      detail: "Contains non-Myanmar foreign characters (e.g., Thai, CJK, Georgian, or Ethiopic).",
    });
  }

  if (bur && !MYANMAR_CHAR_RE.test(bur)) {
    const latinWords = bur.match(LATIN_WORD_RE) || [];
    const totalLatinChars = latinWords.reduce((sum, w) => sum + w.length, 0);
    // Ignore pure acronyms/punctuation/numbers (`FBI`, `!?`, `102`) and single proper names when Keep Names is on
    const minWordsForUntranslated = keepNamesInEnglish ? 3 : 1;
    const isJustAcronym =
      latinWords.length === 1 && latinWords[0] === latinWords[0].toUpperCase() && latinWords[0].length <= 4;
    if (latinWords.length >= minWordsForUntranslated && totalLatinChars >= 5 && !isJustAcronym) {
      issues.push({
        code: "untranslated",
        label: "Untranslated",
        severity: "warn",
        detail: "No Myanmar Unicode detected — text appears to remain in English.",
      });
    }
  }

  if (region.needsVisionFallback || (region.ocrConfidence > 0 && region.ocrConfidence < 0.72)) {
    issues.push({
      code: "low_ocr",
      label: "Low OCR",
      severity: "warn",
      detail: `Local OCR confidence was ${Math.round(region.ocrConfidence * 100)}% — verify against original bubble.`,
    });
  }

  // Flag very long Burmese text packed into a disproportionately tiny box
  const boxArea = Math.max(1, region.box.w * region.box.h);
  if (bur.length >= 75 && boxArea < 22000) {
    issues.push({
      code: "overflow_risk",
      label: "Tight Fit",
      severity: "warn",
      detail: "Long Burmese line inside a compact box — check readability on canvas.",
    });
  }

  return issues;
}
