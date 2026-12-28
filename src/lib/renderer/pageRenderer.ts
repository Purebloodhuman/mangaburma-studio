import { getCanvasFallbackStack } from "@/lib/languages";
import { wrapBurmeseTextBalanced, wrapBurmeseTextOval } from "@/lib/myanmar/segmenter";
import type { BoundingBox, LanguageCode, TextRegion, TextStyle } from "@/types";

export interface FittedTextLayout {
  fontSize: number;
  lines: string[];
  lineHeightPx: number;
  totalHeight: number;
  firstAscent: number;
  lastDescent: number;
}

export function buildCanvasFont(
  style: TextStyle,
  fontSize: number,
  targetLang: LanguageCode = "my"
): string {
  const weight = style.bold ? "700" : "400";
  const slant = style.italic ? "italic" : "normal";
  const fallback = getCanvasFallbackStack(targetLang);
  const family = `"${style.fontFamily}", ${fallback}`;
  return `${slant} ${weight} ${fontSize}px ${family}`;
}

const layoutCache = new Map<string, FittedTextLayout>();
const MAX_LAYOUT_CACHE = 400;
const pageBaseFontCache = new Map<string, number | undefined>();
const MAX_PAGE_BASE_CACHE = 48;

/**
 * Binary-search optimal font size for Burmese text inside a speech bubble box
 * while respecting syllable boundaries and generous Myanmar ascender/descender headroom.
 * Results are memoized in an LRU cache so editing 1 bubble doesn't re-search all other bubbles.
 */
export function layoutRegionText(
  ctx: CanvasRenderingContext2D,
  text: string,
  box: BoundingBox,
  style: TextStyle,
  regionType: TextRegion["regionType"] = "bubble",
  pageWidth?: number,
  pageBaseFontSize?: number,
  targetLang: LanguageCode = "my"
): FittedTextLayout {
  const basePad = Math.max(2, style.padding ?? 6);
  const fitMode = style.fitMode ?? "balanced";
  // OCR/detector boxes already sit inside the bubble borders, so keep auto-fit inset
  // modest (capped in px) and scaled by the chosen Bubble Fill mode.
  let padX = basePad;
  let padY = basePad;
  if (style.autoFit) {
    if (fitMode === "compact") {
      padX =
        regionType === "bubble"
          ? Math.max(basePad, Math.min(26, Math.round(box.w * 0.07)))
          : Math.max(basePad, Math.min(16, Math.round(Math.min(box.w, box.h) * 0.045)));
      padY =
        regionType === "bubble"
          ? Math.max(basePad, Math.min(24, Math.round(box.h * 0.065)))
          : Math.max(basePad, Math.min(16, Math.round(Math.min(box.w, box.h) * 0.045)));
    } else if (fitMode === "large") {
      padX =
        regionType === "bubble"
          ? Math.max(Math.min(basePad, 5), Math.min(12, Math.round(box.w * 0.025)))
          : Math.max(Math.min(basePad, 4), Math.min(8, Math.round(Math.min(box.w, box.h) * 0.015)));
      padY =
        regionType === "bubble"
          ? Math.max(Math.min(basePad, 5), Math.min(10, Math.round(box.h * 0.02)))
          : Math.max(Math.min(basePad, 4), Math.min(8, Math.round(Math.min(box.w, box.h) * 0.015)));
    } else if (fitMode === "max") {
      padX =
        regionType === "bubble"
          ? Math.max(2, Math.min(basePad, 4, Math.round(box.w * 0.015)))
          : Math.max(2, Math.min(basePad, 3));
      padY =
        regionType === "bubble"
          ? Math.max(2, Math.min(basePad, 4, Math.round(box.h * 0.012)))
          : Math.max(2, Math.min(basePad, 3));
    } else {
      padX =
        regionType === "bubble"
          ? Math.max(basePad, Math.min(20, Math.round(box.w * 0.04)))
          : Math.max(basePad, Math.min(12, Math.round(Math.min(box.w, box.h) * 0.025)));
      padY =
        regionType === "bubble"
          ? Math.max(basePad, Math.min(18, Math.round(box.h * 0.035)))
          : Math.max(basePad, Math.min(12, Math.round(Math.min(box.w, box.h) * 0.025)));
    }
  }

  const innerW = Math.max(24, Math.round(box.w - padX * 2));
  const innerH = Math.max(20, Math.round(box.h - padY * 2));
  const lineRatio = Math.max(1.2, Math.min(2.0, style.lineHeight || 1.5));

  // Keep auto-fit font sizes visually proportional to page width AND gently harmonized
  // with neighboring bubbles according to the chosen Bubble Fill mode (max bypasses cap).
  const refPageW = pageWidth && pageWidth > 0 ? pageWidth : 1600;
  let maxByType =
    fitMode === "compact"
      ? regionType === "bubble"
        ? Math.round(Math.max(28, Math.min(140, refPageW * 0.032)))
        : Math.round(Math.max(24, Math.min(120, refPageW * 0.027)))
      : fitMode === "large"
      ? regionType === "bubble"
        ? Math.round(Math.max(42, Math.min(200, refPageW * 0.056)))
        : Math.round(Math.max(38, Math.min(180, refPageW * 0.048)))
      : fitMode === "max"
      ? regionType === "bubble"
        ? Math.round(Math.max(72, Math.min(240, refPageW * 0.14)))
        : Math.round(Math.max(64, Math.min(240, refPageW * 0.12)))
      : regionType === "bubble"
      ? Math.round(Math.max(34, Math.min(168, refPageW * 0.038)))
      : regionType === "narration"
      ? Math.round(Math.max(30, Math.min(144, refPageW * 0.032)))
      : Math.round(Math.max(30, Math.min(144, refPageW * 0.032)));

  if (fitMode !== "max" && pageBaseFontSize && pageBaseFontSize > 0) {
    const isShout = text.includes("!") && text.length <= 32;
    const isVerySpacious = box.w * box.h > refPageW * refPageW * 0.035;
    const factor =
      fitMode === "compact"
        ? isShout
          ? 1.3
          : isVerySpacious
          ? 1.25
          : regionType === "bubble"
          ? 1.12
          : 1.15
        : fitMode === "large"
        ? isShout
          ? 1.95
          : isVerySpacious
          ? 1.85
          : regionType === "bubble"
          ? 1.65
          : 1.7
        : isShout
        ? 1.55
        : isVerySpacious
        ? 1.45
        : regionType === "bubble"
        ? 1.28
        : 1.32;
    const uniformCap = Math.round(pageBaseFontSize * factor);
    maxByType = Math.max(18, Math.min(maxByType, uniformCap));
  }

  const useOvalWrap =
    regionType === "bubble" && style.align === "center" && Math.abs(style.rotation || 0) <= 45;

  const cacheKey = `${targetLang}|${text}|${innerW}x${innerH}|${regionType}|${useOvalWrap ? "O" : "R"}|${maxByType}|${style.fontFamily}|${style.bold ? 1 : 0}${style.italic ? 1 : 0}|${style.autoFit ? "A" : style.fontSize}|F${fitMode}|${lineRatio.toFixed(2)}|S${(style.strokeWidth || 0).toFixed(1)}`;
  const cached = layoutCache.get(cacheKey);
  if (cached) {
    return cached;
  }

  const measureAt = (size: number): FittedTextLayout => {
    ctx.font = buildCanvasFont(style, size, targetLang);
    const wrapFn = useOvalWrap ? wrapBurmeseTextOval : wrapBurmeseTextBalanced;
    const lines = wrapFn(text, innerW, (s) => ctx.measureText(s).width, targetLang);

    const prevBaseline = ctx.textBaseline;
    ctx.textBaseline = "middle";
    const ascents: number[] = [];
    const descents: number[] = [];
    try {
      for (const line of lines) {
        const m = ctx.measureText(line || "က");
        const asc =
          Number.isFinite(m.actualBoundingBoxAscent) && m.actualBoundingBoxAscent > 0
            ? m.actualBoundingBoxAscent
            : size * 0.78;
        const desc =
          Number.isFinite(m.actualBoundingBoxDescent) && m.actualBoundingBoxDescent > 0
            ? m.actualBoundingBoxDescent
            : size * 0.45;
        ascents.push(asc);
        descents.push(desc);
      }
    } finally {
      ctx.textBaseline = prevBaseline;
    }

    let maxPairSpan = 0;
    for (let i = 0; i < lines.length - 1; i++) {
      maxPairSpan = Math.max(maxPairSpan, descents[i] + ascents[i + 1]);
    }

    const strokePad = style.strokeWidth > 0 ? Math.min(size * 0.12, style.strokeWidth * 0.8) : 0;
    const minGapPx = Math.max(2, size * 0.14) + strokePad;
    const minSafeLineHeight = lines.length > 1 ? maxPairSpan + minGapPx : size * lineRatio;

    const lineHeightPx =
      style.autoFit || lineRatio >= 1.3
        ? Math.max(size * lineRatio, minSafeLineHeight)
        : size * lineRatio;

    const firstAscent = ascents[0] ?? size * 0.78;
    const lastDescent = descents[descents.length - 1] ?? size * 0.45;
    const inkHeight =
      lines.length > 0 ? (lines.length - 1) * lineHeightPx + firstAscent + lastDescent : 0;
    const totalHeight = Math.max(lines.length * lineHeightPx, inkHeight);

    return { fontSize: size, lines, lineHeightPx, totalHeight, firstAscent, lastDescent };
  };

  let best: FittedTextLayout;
  if (!style.autoFit) {
    best = measureAt(Math.max(10, Math.min(240, style.fontSize || 18)));
  } else {
    const isFloating = regionType === "floating";
    const boxRatio =
      fitMode === "compact"
        ? isFloating && text.length <= 16
          ? 0.36
          : 0.44
        : fitMode === "large"
        ? isFloating && text.length <= 16
          ? 0.58
          : 0.7
        : fitMode === "max"
        ? 0.9
        : isFloating && text.length <= 16
        ? 0.44
        : 0.54;
    const heightLimit =
      fitMode === "compact"
        ? innerH * 0.88
        : fitMode === "large"
        ? innerH * 0.97
        : fitMode === "max"
        ? innerH * 0.99
        : innerH * 0.96;
    const widthLimit = fitMode === "compact" ? innerW * 0.96 : innerW * 1.0;
    let lo = 11;
    let hi = Math.max(14, Math.min(maxByType, Math.round(Math.min(innerW, innerH) * boxRatio)));
    best = measureAt(lo);

    while (lo <= hi) {
      const mid = Math.floor((lo + hi) / 2);
      const layout = measureAt(mid);
      const maxLineW = layout.lines.reduce(
        (acc, ln) => Math.max(acc, ctx.measureText(ln).width),
        0
      );
      if (layout.totalHeight <= heightLimit && maxLineW <= widthLimit) {
        best = layout;
        lo = mid + 1;
      } else {
        hi = mid - 1;
      }
    }
  }

  if (layoutCache.size >= MAX_LAYOUT_CACHE) {
    const firstKey = layoutCache.keys().next().value;
    if (firstKey !== undefined) layoutCache.delete(firstKey);
  }
  layoutCache.set(cacheKey, best);
  return best;
}

/**
 * Compute a shared base dialogue font size for regular speech bubbles on a page so
 * neighboring bubbles harmonize without crowded tiny boxes dragging big bubbles down.
 */
export function computePageDialogueFontSize(
  ctx: CanvasRenderingContext2D,
  regions: TextRegion[],
  pageWidth?: number,
  targetLang: LanguageCode = "my"
): number | undefined {
  const candidates = regions.filter(
    (r) =>
      !r.deleted &&
      r.style.autoFit &&
      (r.regionType === "bubble" || r.regionType === "floating") &&
      Math.abs(r.style.rotation || 0) <= 45 &&
      (r.burmeseText || "").trim().length >= (targetLang === "en" || targetLang === "my" ? 8 : 3)
  );
  if (candidates.length < 2) return undefined;

  const refW = pageWidth && pageWidth > 0 ? pageWidth : 1600;
  // Cache page dialogue base size by region box/length/font signature so typing in 1 bubble
  // doesn't re-search every other bubble on every keystroke!
  const cacheKey =
    `${targetLang}|${refW}|` +
    candidates
      .map(
        (r) =>
          `${Math.round(r.box.w)}x${Math.round(r.box.h)}:${r.burmeseText.trim().length}:${r.style.fontFamily}:${r.style.bold ? 1 : 0}:${r.style.fitMode ?? "balanced"}`
      )
      .join(";");
  if (pageBaseFontCache.has(cacheKey)) {
    return pageBaseFontCache.get(cacheKey);
  }

  const sizes: number[] = [];
  for (const reg of candidates) {
    const layout = layoutRegionText(
      ctx,
      reg.burmeseText.trim(),
      reg.box,
      reg.style,
      reg.regionType,
      pageWidth,
      undefined,
      targetLang
    );
    sizes.push(layout.fontSize);
  }
  sizes.sort((a, b) => a - b);
  // Use 65th percentile so a few tight/crowded boxes never drag down spacious dialogue boxes
  const p65 = sizes[Math.min(sizes.length - 1, Math.floor(sizes.length * 0.65))];
  const minBase = Math.round(Math.max(18, refW * 0.0175));
  const maxBase = Math.round(Math.max(30, Math.min(136, refW * 0.03)));
  const result = Math.max(minBase, Math.min(maxBase, p65));

  if (pageBaseFontCache.size >= MAX_PAGE_BASE_CACHE) {
    const firstKey = pageBaseFontCache.keys().next().value;
    if (firstKey !== undefined) pageBaseFontCache.delete(firstKey);
  }
  pageBaseFontCache.set(cacheKey, result);
  return result;
}

/**
 * Draw a single TextRegion onto a 2D canvas context.
 * Shared 1:1 between interactive live preview and full-resolution export!
 */
export function drawTextRegion(
  ctx: CanvasRenderingContext2D,
  region: TextRegion,
  pageWidth?: number,
  pageBaseFontSize?: number,
  targetLang: LanguageCode = "my"
): void {
  if (region.deleted) return;
  const text = (region.burmeseText || "").trim();
  const { box, style } = region;

  ctx.save();

  // Support optional rotation (e.g., 90° / -90° for vertical margin blurbs).
  // When rotated ~90°, swap layout width/height around box center so Burmese
  // flows naturally along the long vertical axis instead of squishing horizontally!
  const rotDeg = style.rotation || 0;
  const cx = box.x + box.w / 2;
  const cy = box.y + box.h / 2;
  const normMod = Math.abs(((rotDeg % 180) + 180) % 180);
  const isQuarterTurn = normMod > 45 && normMod < 135;

  const drawBox: BoundingBox = isQuarterTurn
    ? { x: cx - box.h / 2, y: cy - box.w / 2, w: box.h, h: box.w }
    : box;

  if (Math.abs(rotDeg) > 0.1) {
    ctx.translate(cx, cy);
    ctx.rotate((rotDeg * Math.PI) / 180);
    ctx.translate(-cx, -cy);
  }

  // Optional background override (e.g., manual solid white/black box fill)
  if (style.bgOverride) {
    ctx.fillStyle = style.bgOverride;
    const r = Math.min(12, drawBox.w * 0.12, drawBox.h * 0.12);
    ctx.beginPath();
    ctx.roundRect(drawBox.x, drawBox.y, drawBox.w, drawBox.h, r);
    ctx.fill();
  }

  if (!text) {
    ctx.restore();
    return;
  }

  const layout = layoutRegionText(
    ctx,
    text,
    drawBox,
    style,
    region.regionType,
    pageWidth,
    pageBaseFontSize,
    targetLang
  );
  ctx.font = buildCanvasFont(style, layout.fontSize, targetLang);
  ctx.textBaseline = "middle";
  ctx.textAlign = style.align;

  // Clip gently inside box + margin so tall Myanmar diacritics and halos never bleed across panels
  const clipMargin = Math.max(6, Math.round(layout.fontSize * 0.3));
  ctx.beginPath();
  ctx.rect(
    drawBox.x - clipMargin,
    drawBox.y - clipMargin,
    drawBox.w + clipMargin * 2,
    drawBox.h + clipMargin * 2
  );
  ctx.clip();

  const pad = Math.max(2, style.padding ?? 8);
  let anchorX = drawBox.x + drawBox.w / 2;
  if (style.align === "left") anchorX = drawBox.x + pad;
  if (style.align === "right") anchorX = drawBox.x + drawBox.w - pad;

  // Center the exact visual ink span (first line top to last line bottom) inside drawBox
  const inkHeight =
    layout.lines.length > 0
      ? (layout.lines.length - 1) * layout.lineHeightPx +
        layout.firstAscent +
        layout.lastDescent
      : 0;
  const startY = drawBox.y + (drawBox.h - inkHeight) / 2 + layout.firstAscent;

  const resScale = pageWidth && pageWidth > 0 ? Math.max(1, pageWidth / 1200) : Math.max(1, layout.fontSize / 24);

  // Two-pass rendering: draw ALL outlines before ANY text fills so a lower line's
  // halo never slices off the upper line's tall Burmese descenders (ြ, ု, ူ).
  if (style.strokeWidth > 0) {
    ctx.lineJoin = "round";
    ctx.miterLimit = 2;
    ctx.lineWidth = Math.min(layout.fontSize * 0.34, style.strokeWidth * 2 * resScale);
    ctx.strokeStyle = style.strokeColor || "#FFFFFF";
    for (let i = 0; i < layout.lines.length; i++) {
      const line = layout.lines[i];
      if (!line) continue;
      ctx.strokeText(line, anchorX, startY + i * layout.lineHeightPx);
    }
  }

  ctx.fillStyle = style.color || "#111111";
  for (let i = 0; i < layout.lines.length; i++) {
    const line = layout.lines[i];
    if (!line) continue;
    ctx.fillText(line, anchorX, startY + i * layout.lineHeightPx);
  }

  ctx.restore();
}

let measureCanvasCtx: CanvasRenderingContext2D | null | undefined;

/**
 * Compute the live rendered font size (px) for a region so UI badges match the canvas 1:1.
 */
export function measureRegionDisplayFontSize(
  region: TextRegion,
  pageWidth?: number,
  pageRegions?: TextRegion[],
  targetLang: LanguageCode = "my"
): number {
  const text = (region.burmeseText || "").trim();
  if (!region.style.autoFit || !text) {
    return region.style.fontSize || 18;
  }
  if (typeof document === "undefined") {
    return region.style.fontSize || 18;
  }
  if (measureCanvasCtx === undefined) {
    measureCanvasCtx = document.createElement("canvas").getContext("2d");
  }
  const ctx = measureCanvasCtx;
  if (!ctx) {
    return region.style.fontSize || 18;
  }

  const { box, style } = region;
  const rotDeg = style.rotation || 0;
  const normMod = Math.abs(((rotDeg % 180) + 180) % 180);
  const isQuarterTurn = normMod > 45 && normMod < 135;
  const cx = box.x + box.w / 2;
  const cy = box.y + box.h / 2;
  const drawBox: BoundingBox = isQuarterTurn
    ? { x: cx - box.h / 2, y: cy - box.w / 2, w: box.h, h: box.w }
    : box;

  const pageBaseFontSize =
    (style.fitMode ?? "balanced") !== "max" && pageRegions
      ? computePageDialogueFontSize(ctx, pageRegions, pageWidth, targetLang)
      : undefined;

  return layoutRegionText(
    ctx,
    text,
    drawBox,
    style,
    region.regionType,
    pageWidth,
    pageBaseFontSize,
    targetLang
  ).fontSize;
}

export async function ensureFontsLoaded(): Promise<void> {
  if (typeof document !== "undefined" && document.fonts) {
    await document.fonts.ready;
    // Warm up bundled Myanmar & UI/English display fonts so first export never misses glyph outlines
    await Promise.allSettled([
      document.fonts.load('400 18px "Noto Sans Myanmar"', "မင်္ဂလာပါ"),
      document.fonts.load('700 18px "Noto Sans Myanmar"', "မင်္ဂလာပါ"),
      document.fonts.load('400 18px "Padauk"', "မင်္ဂလာပါ"),
      document.fonts.load('400 18px "Noto Serif Myanmar"', "မင်္ဂလာပါ"),
      document.fonts.load('400 18px "Space Grotesk"', "Hello!"),
      document.fonts.load('700 18px "Archivo"', "BOOM!"),
    ]);
  }
}

function loadImage(src: string): Promise<HTMLImageElement> {
  return new Promise((resolve, reject) => {
    const img = new Image();
    img.crossOrigin = "anonymous";
    img.onload = () => resolve(img);
    img.onerror = () => reject(new Error(`Failed to load image: ${src}`));
    img.src = src;
  });
}

/**
 * Render a composited manga page (cleaned base image + Burmese regions)
 * to a PNG/JPG/WebP Blob for instant download or streaming to the multi-format exporter.
 * Optionally downscales cleanly to `maxWidth` while rendering crisp vector Burmese text
 * directly at the target resolution for fast, upload-ready Telegram/Reader exports.
 */
export async function renderPageToBlob(
  baseImageUrl: string,
  width: number,
  height: number,
  regions: TextRegion[],
  mimeType: "image/png" | "image/jpeg" | "image/webp" = "image/png",
  quality = 0.94,
  maxWidth?: number | null,
  targetLang: LanguageCode = "my"
): Promise<Blob> {
  await ensureFontsLoaded();

  // Prefer createImageBitmap so 4K GPU textures can be explicitly released via .close()
  // right after each page renders (keeps RAM flat across 40+ page exports).
  let bitmap: ImageBitmap | null = null;
  let imgEl: HTMLImageElement | null = null;
  if (typeof createImageBitmap === "function") {
    try {
      const resp = await fetch(baseImageUrl);
      if (resp.ok) {
        const blob = await resp.blob();
        bitmap = await createImageBitmap(blob);
      }
    } catch {
      bitmap = null;
    }
  }
  if (!bitmap) {
    imgEl = await loadImage(baseImageUrl);
  }

  try {
    // Use logical page dimensions for vector Burmese layout coordinates so pre-scaled
    // base images (?max_dim=...) align 1:1 with native bubble box coordinates!
    const logicalW = width || (bitmap ? bitmap.width : imgEl!.naturalWidth);
    const logicalH = height || (bitmap ? bitmap.height : imgEl!.naturalHeight);
    const scale = maxWidth && maxWidth > 0 && logicalW > maxWidth ? maxWidth / logicalW : 1;

    const canvas = document.createElement("canvas");
    canvas.width = Math.max(1, Math.round(logicalW * scale));
    canvas.height = Math.max(1, Math.round(logicalH * scale));

    const ctx = canvas.getContext("2d");
    if (!ctx) {
      throw new Error("2D canvas context unavailable");
    }

    ctx.imageSmoothingEnabled = true;
    ctx.imageSmoothingQuality = "high";
    ctx.drawImage(bitmap || imgEl!, 0, 0, canvas.width, canvas.height);

    ctx.save();
    if (scale !== 1) {
      ctx.scale(scale, scale);
    }
    const pageBaseFontSize = computePageDialogueFontSize(ctx, regions, logicalW, targetLang);
    for (const reg of regions) {
      if (!reg.deleted) {
        drawTextRegion(ctx, reg, logicalW, pageBaseFontSize, targetLang);
      }
    }
    ctx.restore();

    const outBlob = await new Promise<Blob>((resolve, reject) => {
      canvas.toBlob(
        (blob) => {
          if (!blob) reject(new Error("Failed to encode rendered manga page"));
          else resolve(blob);
        },
        mimeType,
        quality
      );
    });
    // Explicitly release backing canvas GPU buffer immediately
    canvas.width = 0;
    canvas.height = 0;
    return outBlob;
  } finally {
    bitmap?.close();
  }
}
