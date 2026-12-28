import { getLanguageMeta } from "@/lib/languages";
import type { LanguageCode, TextRegion } from "@/types";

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

const FOREIGN_SCRIPT_BY_TARGET: Record<LanguageCode, RegExp> = {
  my: /[\u0400-\u052f\u0600-\u06ff\u0900-\u097f\u0e00-\u0e7f\u0e80-\u0eff\u10a0-\u10ff\u1200-\u137f\u1780-\u17ff\u3040-\u30ff\u3400-\u4dbf\u4e00-\u9fff\uac00-\ud7af]/,
  en: /[\u0400-\u052f\u0600-\u06ff\u0900-\u097f\u0e00-\u0e7f\u0e80-\u0eff\u1000-\u109f\u10a0-\u10ff\u1200-\u137f\u1780-\u17ff\u3040-\u30ff\u3400-\u4dbf\u4e00-\u9fff\uac00-\ud7af]/,
  ja: /[\u0400-\u052f\u0600-\u06ff\u0900-\u097f\u0e00-\u0e7f\u0e80-\u0eff\u1000-\u109f\u10a0-\u10ff\u1200-\u137f\u1780-\u17ff\uac00-\ud7af]/,
  "zh-Hans":
    /[\u0400-\u052f\u0600-\u06ff\u0900-\u097f\u0e00-\u0e7f\u0e80-\u0eff\u1000-\u109f\u10a0-\u10ff\u1200-\u137f\u1780-\u17ff\u3040-\u30ff\uac00-\ud7af]/,
  "zh-Hant":
    /[\u0400-\u052f\u0600-\u06ff\u0900-\u097f\u0e00-\u0e7f\u0e80-\u0eff\u1000-\u109f\u10a0-\u10ff\u1200-\u137f\u1780-\u17ff\u3040-\u30ff\uac00-\ud7af]/,
};

const MYANMAR_CHAR_RE = /[\u1000-\u109f]/;
const JAPANESE_OR_CJK_RE = /[\u3040-\u30ff\u3400-\u4dbf\u4e00-\u9fff]/;
const CJK_RE = /[\u3400-\u4dbf\u4e00-\u9fff]/;
const LATIN_WORD_RE = /[A-Za-z]{2,}/g;

/**
 * Evaluate lightweight, high-signal QA warnings for a single manga text region so
 * proofreaders can jump directly to the ~5-10% of bubbles needing manual attention.
 */
export function getRegionQaIssues(
  region: TextRegion,
  keepNamesInEnglish = false,
  targetLang: LanguageCode = "my"
): QaIssue[] {
  if (region.deleted) return [];
  const issues: QaIssue[] = [];
  const src = (region.englishText || "").trim();
  const translated = (region.burmeseText || "").trim();
  const langMeta = getLanguageMeta(targetLang, "my");

  if (src && !translated) {
    issues.push({
      code: "empty",
      label: "Empty",
      severity: "error",
      detail: `Source text was detected, but ${langMeta.name} translation is empty.`,
    });
    return issues;
  }

  const leakRegex = FOREIGN_SCRIPT_BY_TARGET[targetLang] ?? FOREIGN_SCRIPT_BY_TARGET.my;
  if (translated && leakRegex.test(translated)) {
    issues.push({
      code: "script_leak",
      label: "Script Leak",
      severity: "error",
      detail: `Contains characters outside the expected ${langMeta.name} script.`,
    });
  }

  if (translated && targetLang !== "en") {
    const hasExpectedScript =
      targetLang === "my"
        ? MYANMAR_CHAR_RE.test(translated)
        : targetLang === "ja"
        ? JAPANESE_OR_CJK_RE.test(translated)
        : CJK_RE.test(translated);

    if (!hasExpectedScript) {
      const latinWords = translated.match(LATIN_WORD_RE) || [];
      const totalLatinChars = latinWords.reduce((sum, w) => sum + w.length, 0);
      // Ignore pure acronyms/punctuation/numbers (`FBI`, `!?`, `102`) and single proper names when Keep Names is on
      const minWordsForUntranslated = keepNamesInEnglish ? 3 : 1;
      const isJustAcronym =
        latinWords.length === 1 &&
        latinWords[0] === latinWords[0].toUpperCase() &&
        latinWords[0].length <= 4;
      if (latinWords.length >= minWordsForUntranslated && totalLatinChars >= 5 && !isJustAcronym) {
        issues.push({
          code: "untranslated",
          label: "Untranslated",
          severity: "warn",
          detail: `No ${langMeta.name} script detected — text appears to remain untranslated.`,
        });
      }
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

  // Flag very long text packed into a disproportionately tiny box
  const boxArea = Math.max(1, region.box.w * region.box.h);
  const tightLen = targetLang === "ja" || targetLang.startsWith("zh") ? 45 : 75;
  if (translated.length >= tightLen && boxArea < 22000) {
    issues.push({
      code: "overflow_risk",
      label: "Tight Fit",
      severity: "warn",
      detail: `Long ${langMeta.name} line inside a compact box — check readability on canvas.`,
    });
  }

  return issues;
}
