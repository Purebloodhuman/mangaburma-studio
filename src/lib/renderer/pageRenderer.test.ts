import { describe, expect, it } from "vitest";
import { drawTextRegion, layoutRegionText } from "./pageRenderer";
import { DEFAULT_TEXT_STYLE, type TextRegion } from "@/types";

interface RecordedCall {
  op: "stroke" | "fill";
  text: string;
  y: number;
}

function createMyanmarMockCtx() {
  const calls: RecordedCall[] = [];
  let fontSize = 18;

  const parseSize = (font: string) => {
    const m = font.match(/(\d+(?:\.\d+)?)px/);
    return m ? Number(m[1]) : 18;
  };

  const hasTallDiacritic = (text: string) => /[ြီုူှံ့]/.test(text);

  const ctx = {
    _font: "400 18px sans-serif",
    get font() {
      return this._font;
    },
    set font(v: string) {
      this._font = v;
      fontSize = parseSize(v);
    },
    textBaseline: "alphabetic" as CanvasTextBaseline,
    textAlign: "left" as CanvasTextAlign,
    fillStyle: "#111111",
    strokeStyle: "#FFFFFF",
    lineWidth: 1,
    lineJoin: "miter" as CanvasLineJoin,
    miterLimit: 10,
    measureText(text: string) {
      const charW = fontSize * 0.62;
      const tall = hasTallDiacritic(text);
      return {
        width: [...text].length * charW,
        actualBoundingBoxAscent: fontSize * (tall ? 0.92 : 0.7),
        actualBoundingBoxDescent: fontSize * (tall ? 0.58 : 0.35),
      } as TextMetrics;
    },
    save() {},
    restore() {},
    translate() {},
    rotate() {},
    beginPath() {},
    rect() {},
    roundRect() {},
    clip() {},
    fill() {},
    strokeText(text: string, _x: number, y: number) {
      calls.push({ op: "stroke", text, y });
    },
    fillText(text: string, _x: number, y: number) {
      calls.push({ op: "fill", text, y });
    },
  };

  return {
    ctx: ctx as unknown as CanvasRenderingContext2D,
    calls,
  };
}

describe("pageRenderer Burmese line spacing and two-pass drawing", () => {
  it("prevents adjacent Myanmar stacked glyphs (ြ/ီ/ု/ူ/ှ) from colliding on multi-line auto-fit bubbles", () => {
    const { ctx } = createMyanmarMockCtx();
    const box = { x: 0, y: 0, w: 280, h: 320 };
    const text =
      "ဒီနောက်ဖေးခြံဝင်းကြီး က အကျယ်ကြီးပဲ။ ဒါ ပေမဲ့ ငါတို့ခြေရာတွေက လွဲလို့ တခြားခြေရာ လုံး ဝမရှိဘူး။။ ဒါဆို ငါတို့ ဘာဆက်လုပ်ကြမလဲ?";

    const layout = layoutRegionText(
      ctx,
      text,
      box,
      { ...DEFAULT_TEXT_STYLE, lineHeight: 1.38, autoFit: true },
      "bubble",
      1600
    );

    expect(layout.lines.length).toBeGreaterThanOrEqual(4);
    const maxAscent = layout.fontSize * 0.92;
    const maxDescent = layout.fontSize * 0.58;
    // Must never be crushed to 1.38x when Myanmar glyph descender + next ascender is 1.50x
    expect(layout.lineHeightPx).toBeGreaterThanOrEqual(maxDescent + maxAscent + 2);
    expect(layout.totalHeight).toBeLessThanOrEqual(box.h);
  });

  it("draws ALL strokes before ANY fills so lower-line halos never slice upper-line Burmese descenders", () => {
    const { ctx, calls } = createMyanmarMockCtx();
    const region: TextRegion = {
      id: "r1",
      order: 1,
      box: { x: 20, y: 40, w: 260, h: 280 },
      englishText: "Test",
      burmeseText: "ဒီနောက်ဖေးခြံဝင်းကြီး ငါတို့ခြေရာတွေက တခြားခြေရာ ဘာဆက်လုပ်ကြမလဲ?",
      ocrConfidence: 0.99,
      regionType: "bubble",
      style: {
        ...DEFAULT_TEXT_STYLE,
        strokeWidth: 2,
        strokeColor: "#FFFFFF",
        autoFit: true,
      },
      maskFile: null,
      deleted: false,
      needsVisionFallback: false,
    };

    drawTextRegion(ctx, region, 1600);

    const strokeIndices = calls
      .map((c, i) => (c.op === "stroke" ? i : -1))
      .filter((i) => i !== -1);
    const fillIndices = calls
      .map((c, i) => (c.op === "fill" ? i : -1))
      .filter((i) => i !== -1);

    expect(strokeIndices.length).toBeGreaterThan(1);
    expect(fillIndices.length).toBe(strokeIndices.length);
    expect(Math.max(...strokeIndices)).toBeLessThan(Math.min(...fillIndices));
  });

  it("centers the exact visual ink span symmetrically inside the bubble box", () => {
    const { ctx, calls } = createMyanmarMockCtx();
    const box = { x: 10, y: 50, w: 240, h: 220 };
    const region: TextRegion = {
      id: "r2",
      order: 1,
      box,
      englishText: "Test",
      burmeseText: "ဒီနောက်ဖေးခြံဝင်းကြီး ငါတို့ခြေရာတွေက ဘာဆက်လုပ်ကြမလဲ?",
      ocrConfidence: 0.99,
      regionType: "bubble",
      style: {
        ...DEFAULT_TEXT_STYLE,
        strokeWidth: 0,
        autoFit: true,
      },
      maskFile: null,
      deleted: false,
      needsVisionFallback: false,
    };

    const layout = layoutRegionText(ctx, region.burmeseText, box, region.style, "bubble", 1600);
    drawTextRegion(ctx, region, 1600);

    const fills = calls.filter((c) => c.op === "fill");
    expect(fills.length).toBe(layout.lines.length);

    const topInkY = fills[0].y - layout.firstAscent;
    const bottomInkY = fills[fills.length - 1].y + layout.lastDescent;
    const topMargin = topInkY - box.y;
    const bottomMargin = box.y + box.h - bottomInkY;

    expect(Math.abs(topMargin - bottomMargin)).toBeLessThan(0.5);
  });

  it("scales monotonically across compact < balanced < large <= max and max bypasses pageBaseFontSize", () => {
    const { ctx } = createMyanmarMockCtx();
    const box = { x: 0, y: 0, w: 300, h: 260 };
    const text = "ဟုတ်ကဲ့ သိပါပြီ!";
    const tightPageBase = 24;

    const compact = layoutRegionText(
      ctx,
      text,
      box,
      { ...DEFAULT_TEXT_STYLE, autoFit: true, fitMode: "compact" },
      "bubble",
      1600,
      tightPageBase
    );
    const balanced = layoutRegionText(
      ctx,
      text,
      box,
      { ...DEFAULT_TEXT_STYLE, autoFit: true, fitMode: "balanced" },
      "bubble",
      1600,
      tightPageBase
    );
    const large = layoutRegionText(
      ctx,
      text,
      box,
      { ...DEFAULT_TEXT_STYLE, autoFit: true, fitMode: "large" },
      "bubble",
      1600,
      tightPageBase
    );
    const maxWithBase = layoutRegionText(
      ctx,
      text,
      box,
      { ...DEFAULT_TEXT_STYLE, autoFit: true, fitMode: "max" },
      "bubble",
      1600,
      tightPageBase
    );
    const maxNoBase = layoutRegionText(
      ctx,
      text,
      box,
      { ...DEFAULT_TEXT_STYLE, autoFit: true, fitMode: "max" },
      "bubble",
      1600
    );

    expect(compact.fontSize).toBeLessThan(balanced.fontSize);
    expect(balanced.fontSize).toBeLessThan(large.fontSize);
    expect(large.fontSize).toBeLessThanOrEqual(maxWithBase.fontSize);
    expect(maxWithBase.fontSize).toBeGreaterThan(balanced.fontSize);
    expect(maxWithBase.fontSize).toBe(maxNoBase.fontSize);
  });

  it("preserves Myanmar diacritic line clearance in max fill mode without overflowing box height", () => {
    const { ctx } = createMyanmarMockCtx();
    const box = { x: 0, y: 0, w: 280, h: 320 };
    const text =
      "ဒီနောက်ဖေးခြံဝင်းကြီး က အကျယ်ကြီးပဲ။ ဒါ ပေမဲ့ ငါတို့ခြေရာတွေက လွဲလို့ တခြားခြေရာ လုံး ဝမရှိဘူး။။ ဒါဆို ငါတို့ ဘာဆက်လုပ်ကြမလဲ?";

    const layout = layoutRegionText(
      ctx,
      text,
      box,
      { ...DEFAULT_TEXT_STYLE, lineHeight: 1.38, autoFit: true, fitMode: "max" },
      "bubble",
      1600
    );

    const maxAscent = layout.fontSize * 0.92;
    const maxDescent = layout.fontSize * 0.58;
    expect(layout.lines.length).toBeGreaterThanOrEqual(2);
    expect(layout.lineHeightPx).toBeGreaterThanOrEqual(maxDescent + maxAscent + 2);
    expect(layout.totalHeight).toBeLessThanOrEqual(box.h);
  });
});
