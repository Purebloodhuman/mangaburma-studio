import { describe, expect, it } from "vitest";
import { getRegionQaIssues } from "./regionQa";
import { DEFAULT_TEXT_STYLE, type TextRegion } from "@/types";

function makeRegion(overrides: Partial<TextRegion> = {}): TextRegion {
  return {
    id: "r1",
    order: 1,
    box: { x: 100, y: 100, w: 400, h: 300 },
    englishText: "WHO ARE YOU?!",
    burmeseText: "မင်း ဘယ်သူလဲ?!",
    ocrConfidence: 0.95,
    regionType: "bubble",
    style: { ...DEFAULT_TEXT_STYLE },
    maskFile: null,
    deleted: false,
    needsVisionFallback: false,
    ...overrides,
  };
}

describe("getRegionQaIssues", () => {
  it("returns empty list for clean high-confidence Burmese translation", () => {
    expect(getRegionQaIssues(makeRegion())).toEqual([]);
  });

  it("flags foreign script leaks and empty translations", () => {
    const leaked = getRegionQaIssues(makeRegion({ burmeseText: "အလောင်း 吊 လုပ်ထားတယ်" }));
    expect(leaked.some((i) => i.code === "script_leak")).toBe(true);

    const empty = getRegionQaIssues(makeRegion({ burmeseText: "" }));
    expect(empty.some((i) => i.code === "empty")).toBe(true);
  });

  it("respects keepNamesInEnglish without false-flagging English proper names", () => {
    const withBurmese = makeRegion({ burmeseText: "Yamato က အဲဒီလို ပြောခဲ့တာလား?" });
    expect(getRegionQaIssues(withBurmese, true)).toEqual([]);

    const pureName = makeRegion({ englishText: "AKAI-SAN!", burmeseText: "Akai-san!" });
    expect(getRegionQaIssues(pureName, true)).toEqual([]);

    const fullEnglishSentence = makeRegion({
      englishText: "WHAT ARE YOU DOING HERE RIGHT NOW?",
      burmeseText: "What are you doing here right now?",
    });
    expect(getRegionQaIssues(fullEnglishSentence, true).some((i) => i.code === "untranslated")).toBe(true);
  });

  it("validates English, Japanese, and Chinese target languages cleanly", () => {
    expect(
      getRegionQaIssues(
        makeRegion({ englishText: "お前は誰だ？", burmeseText: "Who are you?" }),
        false,
        "en"
      )
    ).toEqual([]);
    expect(
      getRegionQaIssues(
        makeRegion({ englishText: "Who are you?", burmeseText: "お前は誰だ？" }),
        false,
        "ja"
      )
    ).toEqual([]);
    expect(
      getRegionQaIssues(
        makeRegion({ englishText: "Who are you?", burmeseText: "你是谁？" }),
        false,
        "zh-Hans"
      )
    ).toEqual([]);
    expect(
      getRegionQaIssues(
        makeRegion({ englishText: "Who are you?", burmeseText: "你是誰？" }),
        false,
        "zh-Hant"
      )
    ).toEqual([]);

    // Foreign script leaks are caught for each target language
    expect(
      getRegionQaIssues(
        makeRegion({ englishText: "မင်းဘယ်သူလဲ", burmeseText: "Who ဘယ်သူလဲ?" }),
        false,
        "en"
      ).some((i) => i.code === "script_leak")
    ).toBe(true);
    expect(
      getRegionQaIssues(
        makeRegion({ englishText: "Who are you?", burmeseText: "你是の谁？" }),
        false,
        "zh-Hans"
      ).some((i) => i.code === "script_leak")
    ).toBe(true);
    expect(
      getRegionQaIssues(
        makeRegion({ englishText: "Who are you?", burmeseText: "お前 မင်း だ？" }),
        false,
        "ja"
      ).some((i) => i.code === "script_leak")
    ).toBe(true);
  });
});
