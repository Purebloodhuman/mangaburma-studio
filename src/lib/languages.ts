import type { LanguageCode } from "@/types";

export interface LanguageFontOption {
  id: string;
  label: string;
}

export interface LanguageOption {
  code: LanguageCode;
  name: string;
  nativeName: string;
  shortLabel: string;
  isoCode: string;
  exportSuffix: string;
  defaultFont: string;
  serifFont: string;
  defaultLineHeight: number;
  placeholder: string;
  fontFallbackStack: string;
  fonts: LanguageFontOption[];
}

export const SUPPORTED_LANGUAGES: ReadonlyArray<LanguageOption> = [
  {
    code: "en",
    name: "English",
    nativeName: "English",
    shortLabel: "EN",
    isoCode: "en",
    exportSuffix: "EN",
    defaultFont: "Space Grotesk",
    serifFont: "Georgia",
    defaultLineHeight: 1.3,
    placeholder: "Enter English translation...",
    fontFallbackStack: `"Space Grotesk", "Archivo", "Segoe UI", system-ui, sans-serif`,
    fonts: [
      { id: "Space Grotesk", label: "Space Grotesk (Clean Comic Default)" },
      { id: "Archivo", label: "Archivo (Bold Display / Action)" },
      { id: "Comic Sans MS", label: "Comic Sans MS (Classic Bubble)" },
      { id: "Arial", label: "Arial (Neutral Sans)" },
      { id: "Georgia", label: "Georgia (Narration / Serif)" },
    ],
  },
  {
    code: "my",
    name: "Burmese",
    nativeName: "မြန်မာ",
    shortLabel: "MY",
    isoCode: "my",
    exportSuffix: "MM",
    defaultFont: "Noto Sans Myanmar",
    serifFont: "Noto Serif Myanmar",
    defaultLineHeight: 1.5,
    placeholder: "မြန်မာဘာသာပြန် ရေးထည့်ပါ...",
    fontFallbackStack: `"Noto Sans Myanmar", "Padauk", "Pyidaungsu", sans-serif`,
    fonts: [
      { id: "Noto Sans Myanmar", label: "Noto Sans Myanmar (Clean Manga Default)" },
      { id: "Padauk", label: "Padauk (SIL Compact Bubble)" },
      { id: "Noto Serif Myanmar", label: "Noto Serif Myanmar (Narration / Classic)" },
      { id: "Pyidaungsu", label: "Pyidaungsu (System Standard)" },
    ],
  },
  {
    code: "ja",
    name: "Japanese",
    nativeName: "日本語",
    shortLabel: "JA",
    isoCode: "ja",
    exportSuffix: "JA",
    defaultFont: "Yu Gothic UI",
    serifFont: "Yu Mincho",
    defaultLineHeight: 1.32,
    placeholder: "日本語の訳文を入力...",
    fontFallbackStack: `"Yu Gothic UI", "Meiryo", "Hiragino Sans", "Noto Sans JP", "MS Gothic", sans-serif`,
    fonts: [
      { id: "Yu Gothic UI", label: "Yu Gothic UI (Clean Manga Default)" },
      { id: "Meiryo", label: "Meiryo (Readable Dialogue)" },
      { id: "Hiragino Sans", label: "Hiragino Sans (macOS Crisp)" },
      { id: "Noto Sans JP", label: "Noto Sans JP (Universal)" },
      { id: "MS Gothic", label: "MS Gothic (Classic Compact)" },
    ],
  },
  {
    code: "zh-Hans",
    name: "Chinese (Simplified)",
    nativeName: "简体中文",
    shortLabel: "ZH-S",
    isoCode: "zh",
    exportSuffix: "ZHS",
    defaultFont: "Microsoft YaHei",
    serifFont: "SimSun",
    defaultLineHeight: 1.32,
    placeholder: "输入简体中文译文...",
    fontFallbackStack: `"Microsoft YaHei", "PingFang SC", "Noto Sans SC", "SimHei", sans-serif`,
    fonts: [
      { id: "Microsoft YaHei", label: "Microsoft YaHei (Clean Default)" },
      { id: "PingFang SC", label: "PingFang SC (macOS Crisp)" },
      { id: "Noto Sans SC", label: "Noto Sans SC (Universal)" },
      { id: "SimHei", label: "SimHei (Bold Comic)" },
      { id: "KaiTi", label: "KaiTi (Narration / Brush)" },
    ],
  },
  {
    code: "zh-Hant",
    name: "Chinese (Traditional)",
    nativeName: "繁體中文",
    shortLabel: "ZH-T",
    isoCode: "zh-Hant",
    exportSuffix: "ZHT",
    defaultFont: "Microsoft JhengHei",
    serifFont: "PMingLiU",
    defaultLineHeight: 1.32,
    placeholder: "輸入繁體中文譯文...",
    fontFallbackStack: `"Microsoft JhengHei", "PingFang TC", "Noto Sans TC", "PMingLiU", sans-serif`,
    fonts: [
      { id: "Microsoft JhengHei", label: "Microsoft JhengHei (Clean Default)" },
      { id: "PingFang TC", label: "PingFang TC (macOS Crisp)" },
      { id: "Noto Sans TC", label: "Noto Sans TC (Universal)" },
      { id: "PMingLiU", label: "PMingLiU (Classic Serif)" },
      { id: "DFKai-SB", label: "DFKai-SB (Narration / Brush)" },
    ],
  },
];

const BY_CODE = new Map<string, LanguageOption>(
  SUPPORTED_LANGUAGES.map((lang) => [lang.code, lang])
);

export function getLanguageMeta(
  code?: string | null,
  fallback: LanguageCode = "my"
): LanguageOption {
  if (code && BY_CODE.has(code)) {
    return BY_CODE.get(code)!;
  }
  return BY_CODE.get(fallback) || SUPPORTED_LANGUAGES[1];
}

export function getFontsForLanguage(code?: LanguageCode): LanguageFontOption[] {
  return getLanguageMeta(code, "my").fonts;
}

export function getCanvasFallbackStack(code?: LanguageCode): string {
  return getLanguageMeta(code, "my").fontFallbackStack;
}
