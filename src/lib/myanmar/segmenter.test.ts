import { describe, expect, it } from "vitest";
import {
  containsMyanmar,
  segmentBurmeseTokens,
  segmentMangaTokens,
  splitMyanmarSyllables,
  wrapBurmeseTextBalanced,
  wrapBurmeseTextOval,
} from "./segmenter";

describe("Myanmar syllable segmentation & balanced wrapping", () => {
  it("detects Myanmar Unicode characters", () => {
    expect(containsMyanmar("မင်္ဂလာပါ")).toBe(true);
    expect(containsMyanmar("Hello world!")).toBe(false);
  });

  it("never splits stacked virama consonants or dependent vowel marks", () => {
    // မင်္ဂလာပါ (contains kinzi + stacked ဂ), ကျွန်တော် (contains medial ျ + ွ + final န် + ေ + ာ + ်)
    const syllables = splitMyanmarSyllables("ကျွန်တော်မင်္ဂလာပါ");
    expect(syllables.join("")).toBe("ကျွန်တော်မင်္ဂလာပါ");
    // No token should ever start with a dependent mark or virama
    for (const s of syllables) {
      expect(/^[\u102B-\u103E]/.test(s)).toBe(false);
    }
  });

  it("keeps Myanmar punctuation attached to preceding token", () => {
    const tokens = segmentBurmeseTokens("မင်းဘာလုပ်နေတာလဲ။");
    expect(tokens.join("")).toBe("မင်းဘာလုပ်နေတာလဲ။");
    expect(tokens[tokens.length - 1].endsWith("။")).toBe(true);
  });

  it("wraps long Burmese speech bubbles cleanly without exceeding maxWidth", () => {
    const sentence = "ဒီကိစ္စကို ငါတို့အတူတူ ဖြေရှင်းကြရအောင်။ မင်းအဆင်သင့်ဖြစ်ပြီလား!";
    const measure = (s: string) => s.length * 10;
    const lines = wrapBurmeseTextBalanced(sentence, 180, measure);
    expect(lines.length).toBeGreaterThan(1);
    for (const ln of lines) {
      expect(measure(ln)).toBeLessThanOrEqual(180);
    }
  });

  it("shapes multi-line speech bubbles into an oval silhouette without losing text", () => {
    const sentence =
      "အဖွဲ့အစည်းရဲ့ နံပါတ် နှစ် ရမ်မှာ အတုမျက်စိပါတယ်လို့ ကြားဖူးပေမဲ့ ဒီလူက တကယ်ဟုတ်နိုင်ပါ့မလား။";
    const measure = (s: string) => s.length * 10;
    const lines = wrapBurmeseTextOval(sentence, 260, measure);
    expect(lines.length).toBeGreaterThanOrEqual(3);
    expect(lines.join(" ").replace(/\s+/g, "")).toBe(sentence.replace(/\s+/g, ""));
    for (const ln of lines) {
      expect(measure(ln)).toBeLessThanOrEqual(270);
    }
  });

  it("applies CJK kinsoku punctuation rules for Japanese and Chinese", () => {
    const jaTokens = segmentMangaTokens("「本当に大丈夫なのか？」", "ja");
    expect(jaTokens[0].startsWith("「")).toBe(true);
    expect(jaTokens[0]).toBe("「本");
    expect(jaTokens[jaTokens.length - 1]).toContain("？」");
    expect(jaTokens.join("")).toBe("「本当に大丈夫なのか？」");

    const zhLines = wrapBurmeseTextBalanced(
      "这件事绝对没问题！我们一起出发吧。",
      90,
      (s) => s.length * 14,
      "zh-Hans"
    );
    expect(zhLines.length).toBeGreaterThan(1);
    for (const ln of zhLines) {
      expect(/^[。！，、？]/.test(ln)).toBe(false);
    }
  });

  it("wraps English dialogue cleanly at word boundaries without exceeding maxWidth", () => {
    const text = "Wait a second! Don't tell me he already figured out the truth?!";
    const measure = (s: string) => s.length * 8;
    const lines = wrapBurmeseTextBalanced(text, 160, measure, "en");
    expect(lines.length).toBeGreaterThan(2);
    expect(lines.join(" ")).toBe(text);
    for (const ln of lines) {
      expect(measure(ln)).toBeLessThanOrEqual(160);
    }
  });
});
