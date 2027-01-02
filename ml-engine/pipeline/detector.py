from __future__ import annotations

import re
from typing import Optional
import cv2
import numpy as np

from core.interfaces import BaseDetector, DetectedRegion
from core.model_manager import model_manager
from core.onnx_runtime import create_session
from core.schemas import BoundingBox, DetectionScope, ReadingDirection, RegionType
from pipeline.ocr import clean_ocr_text


LineBox = tuple[int, int, int, int, float, str]
PAGE_NUMBER_RE = re.compile(r"^\d{1,3}$")
ZERO_NOISE_RE = re.compile(r"^[0oO\s]+$")


def _letterbox(
    img: np.ndarray,
    new_shape: int = 1024,
    color: tuple[int, int, int] = (114, 114, 114),
) -> tuple[np.ndarray, float, tuple[int, int]]:
    h, w = img.shape[:2]
    scale = min(new_shape / h, new_shape / w)
    nh, nw = int(round(h * scale)), int(round(w * scale))
    resized = cv2.resize(img, (nw, nh), interpolation=cv2.INTER_LINEAR)
    canvas = np.full((new_shape, new_shape, 3), color, dtype=np.uint8)
    canvas[:nh, :nw] = resized
    return canvas, scale, (nw, nh)


def _nms(boxes: np.ndarray, scores: np.ndarray, iou_thresh: float = 0.45) -> list[int]:
    if len(boxes) == 0:
        return []
    x1, y1, x2, y2 = boxes[:, 0], boxes[:, 1], boxes[:, 2], boxes[:, 3]
    areas = np.maximum(0.0, x2 - x1) * np.maximum(0.0, y2 - y1)
    order = scores.argsort()[::-1]
    keep: list[int] = []
    while order.size > 0:
        i = int(order[0])
        keep.append(i)
        if order.size == 1:
            break
        xx1 = np.maximum(x1[i], x1[order[1:]])
        yy1 = np.maximum(y1[i], y1[order[1:]])
        xx2 = np.minimum(x2[i], x2[order[1:]])
        yy2 = np.minimum(y2[i], y2[order[1:]])
        inter = np.maximum(0.0, xx2 - xx1) * np.maximum(0.0, yy2 - yy1)
        union = areas[i] + areas[order[1:]] - inter + 1e-6
        iou = inter / union
        order = order[np.where(iou <= iou_thresh)[0] + 1]
    return keep


def _is_vertical_line(x1: int, y1: int, x2: int, y2: int) -> bool:
    """Return True if a text line is oriented vertically (90° rotated)."""
    bw = max(1, x2 - x1)
    bh = max(1, y2 - y1)
    return (bh / float(bw)) >= 1.75 and bh >= 60


def _is_standalone_page_number(
    x1: int, y1: int, x2: int, y2: int, text: str, img_w: int, img_h: int
) -> bool:
    """Filter tiny isolated page numbers in margins/gutters (e.g. '2', '3', '14')."""
    cleaned = text.strip()
    if not PAGE_NUMBER_RE.match(cleaned):
        return False
    bw = x2 - x1
    bh = y2 - y1
    if bw < img_w * 0.04 and bh < img_h * 0.03:
        near_edge = (
            x1 < img_w * 0.08
            or x2 > img_w * 0.92
            or y1 < img_h * 0.08
            or y2 > img_h * 0.92
        )
        if near_edge:
            return True
    return False


def _is_noise_line(
    x1: int,
    y1: int,
    x2: int,
    y2: int,
    conf: float,
    text: str,
    source_lang: str = "en",
) -> bool:
    """
    Conservatively filter tiny stray art/bubble-dot OCR false positives on English pages
    (e.g. '0', 'O', '0 0', ')', '///', 'U', 'S', low-conf '1 -') while keeping short real
    words, punctuation reactions, emoticons, and ratios ('IT...', 'Eh?', ':(', '!!', '5/5', 'I').
    """
    if source_lang != "en":
        return False
    s = (text or "").strip()
    if not s:
        return False
    bw, bh = x2 - x1, y2 - y1
    letters = sum(c.isalpha() for c in s)
    digits = sum(c.isdigit() for c in s)
    # 1) Small standalone 0 / O / o / "0 0" (bubble tail dots / katakana circles)
    if ZERO_NOISE_RE.match(s) and bw < 95 and bh < 95:
        return True
    # 2) Pure punctuation with no ! or ? and not a known emoticon / ellipsis
    if letters == 0 and digits == 0:
        if any(c in "!?" for c in s):
            return False
        if s in (":(", ":)", ":-)", ":-(", "...", ".."):
            return False
        return True
    # 3) Tiny single-letter non-word fragment (e.g. stray 'S', 'U', 'Y')
    if len(s) == 1 and letters == 1 and bw < 55 and bh < 55 and s.upper() != "I":
        return True
    # 4) Small low-confidence digit+punct fragment like '1 -' (keep ratios like '5/5' or 'Lv:1')
    if (
        letters == 0
        and digits > 0
        and conf < 0.72
        and bw < 95
        and bh < 95
        and "/" not in s
        and ":" not in s
        and "%" not in s
    ):
        return True
    return False


def _line_bg_polarity(gray: np.ndarray, line: LineBox) -> str:
    """Return 'dark', 'light', or 'mixed' based on local background around a text line."""
    h, w = gray.shape[:2]
    x1, y1, x2, y2 = line[0], line[1], line[2], line[3]
    px1, py1 = max(0, x1 - 4), max(0, y1 - 4)
    px2, py2 = min(w, x2 + 4), min(h, y2 + 4)
    roi = gray[py1:py2, px1:px2]
    if roi.size == 0:
        return "mixed"
    p85 = float(np.percentile(roi, 85))
    med = float(np.median(roi))
    if p85 < 140.0 and med < 85.0:
        return "dark"
    if p85 > 205.0 and med > 150.0:
        return "light"
    return "mixed"


def _recover_bubble_interior_text(
    gray: np.ndarray,
    x1: int,
    y1: int,
    x2: int,
    y2: int,
    line_thickness: float,
    forbidden_boxes: Optional[list[tuple[int, int, int, int]]] = None,
) -> tuple[int, int, int, int, Optional[np.ndarray]]:
    """
    For horizontal text inside a bright white speech bubble or starburst glow,
    probe a modest margin around the OCR box (stopping strictly at dark bubble/panel walls)
    to recover missed top/bottom lines (like 'COULD' or trailing '...' ellipses).
    Returns updated (bx1, by1, bx2, by2, extra_interior_mask_or_None).
    """
    img_h, img_w = gray.shape[:2]
    bw, bh = max(1, x2 - x1), max(1, y2 - y1)
    # Search modestly above/below for missed lines or '...' ellipses without wandering onto nearby faces
    search_pad_x = max(12, int(round(line_thickness * 0.55)))
    search_pad_y = max(20, int(round(line_thickness * 1.65)))

    sx1 = max(0, x1 - search_pad_x)
    sy1 = max(0, y1 - search_pad_y)
    sx2 = min(img_w, x2 + search_pad_x)
    sy2 = min(img_h, y2 + search_pad_y)
    roi = gray[sy1:sy2, sx1:sx2]
    rh, rw = roi.shape[:2]
    if rh < 12 or rw < 12:
        return x1, y1, x2, y2, None

    # Only run bright-bubble recovery if the OCR core clearly sits on a white paper/bubble interior
    core = gray[y1:y2, x1:x2]
    if core.size == 0 or float(np.percentile(core, 85)) < 225.0:
        return x1, y1, x2, y2, None

    # Bright interior mask (>232 is pure white speech bubble background)
    bright = (roi > 232).astype(np.uint8)
    num_bg, bg_labels = cv2.connectedComponents(bright, connectivity=4)

    # Identify connected white background component(s) present inside the original OCR core
    cx1, cy1 = x1 - sx1, y1 - sy1
    cx2, cy2 = x2 - sx1, y2 - sy1
    core_bg_labels = bg_labels[cy1:cy2, cx1:cx2]
    vals, counts = np.unique(core_bg_labels[core_bg_labels > 0], return_counts=True)
    if len(vals) == 0:
        return x1, y1, x2, y2, None
    main_bg_label = int(vals[int(np.argmax(counts))])
    bubble_white = (bg_labels == main_bg_label).astype(np.uint8) * 255

    # Close small holes (letters/dots completely enclosed inside this white bubble!)
    # Anything NOT connected to the ROI outer dark/panel artwork is interior ink!
    non_white = (roi <= 228).astype(np.uint8) * 255
    num_ink, ink_labels, ink_stats, _ = cv2.connectedComponentsWithStats(non_white, connectivity=8)

    # Test each ink component's outer 2px boundary ring against the bubble's white interior
    # (works reliably on thick 4K bold letters and closed loops like O, D, B, C!)
    ring_kernel = cv2.getStructuringElement(cv2.MORPH_ELLIPSE, (5, 5))

    recovered_mask = np.zeros((rh, rw), dtype=np.uint8)
    new_x1, new_y1, new_x2, new_y2 = x1, y1, x2, y2
    max_glyph_dim = max(line_thickness * 2.2, 120.0)
    max_glyph_area = (line_thickness * 2.4) ** 2

    for idx in range(1, num_ink):
        ix, iy, iw, ih, area = ink_stats[idx]
        if area < 3:
            continue
        # Never grab components touching the search ROI outer edge (bubble outline / panel border / hair)
        if ix <= 1 or iy <= 1 or (ix + iw) >= (rw - 1) or (iy + ih) >= (rh - 1):
            continue
        # Skip huge artwork blobs
        if iw > max_glyph_dim or ih > max_glyph_dim or area > max_glyph_area:
            continue

        # Fast cheap geometric checks BEFORE allocating local masks or running cv2.dilate (~3-5x faster on screentones)
        gx1, gy1, gx2, gy2 = sx1 + ix, sy1 + iy, sx1 + ix + iw, sy1 + iy + ih
        if gx2 < x1 - line_thickness * 0.38 or gx1 > x2 + line_thickness * 0.38:
            continue

        # Never absorb ink belonging to an adjacent text column / sibling bubble
        if forbidden_boxes:
            hits_neighbor = False
            for fx1, fy1, fx2, fy2 in forbidden_boxes:
                if gx2 > (fx1 - 2) and gx1 < (fx2 + 2) and gy2 > (fy1 - 2) and gy1 < (fy2 + 2):
                    hits_neighbor = True
                    break
            if hits_neighbor:
                continue

        # Check perimeter pixels surrounding this component:
        # Closed-loop letters (O, D, B, P, Q, 0, 8) have both an outer ring (touching main bubble_white)
        # and an inner hole ring (bright white, disconnected from main_bg_label).
        px1, py1 = max(0, ix - 3), max(0, iy - 3)
        px2, py2 = min(rw, ix + iw + 3), min(rh, iy + ih + 3)
        sub_comp = (ink_labels[py1:py2, px1:px2] == idx).astype(np.uint8) * 255
        outer_ring = cv2.subtract(cv2.dilate(sub_comp, ring_kernel, iterations=1), sub_comp)
        ring_mask = outer_ring > 0
        ring_main_white = bubble_white[py1:py2, px1:px2][ring_mask]
        ring_any_bright = roi[py1:py2, px1:px2][ring_mask] > 225
        if (
            ring_main_white.size == 0
            or float(np.mean(ring_main_white > 0)) < 0.35
            or float(np.mean(ring_any_bright)) < 0.85
        ):
            continue

        comp_mask = ink_labels[iy : iy + ih, ix : ix + iw] == idx
        recovered_mask[iy : iy + ih, ix : ix + iw][comp_mask] = 255
        new_x1 = min(new_x1, gx1)
        new_y1 = min(new_y1, gy1)
        new_x2 = max(new_x2, gx2)
        new_y2 = max(new_y2, gy2)

    if np.count_nonzero(recovered_mask) == 0:
        return x1, y1, x2, y2, None

    # Crop recovered_mask to the updated (new_x1..new_x2, new_y1..new_y2) bounds
    rx1, ry1 = new_x1 - sx1, new_y1 - sy1
    rx2, ry2 = new_x2 - sx1, new_y2 - sy1
    return new_x1, new_y1, new_x2, new_y2, recovered_mask[ry1:ry2, rx1:rx2]


def _estimate_ink_mask_in_crop(
    crop_bgr: np.ndarray,
    sub_boxes: Optional[list[tuple[int, int, int, int]]] = None,
) -> tuple[np.ndarray, RegionType]:
    """
    Build a tight binary mask of text strokes inside a bubble/caption crop.
    Handles BOTH black comic ink AND pale gray italic thoughts (e.g., gray ~160-210 on white)
    without ever erasing surrounding artwork or speech-bubble borders.
    """
    h, w = crop_bgr.shape[:2]
    if h < 4 or w < 4:
        return np.full((max(1, h), max(1, w)), 255, dtype=np.uint8), "bubble"

    gray = cv2.cvtColor(crop_bgr, cv2.COLOR_BGR2GRAY)
    border = np.concatenate([gray[0, :], gray[-1, :], gray[:, 0], gray[:, -1]])
    bg_median = float(np.median(border))
    bg_std = float(np.std(border))

    # If we know exact OCR line sub-boxes inside this crop, compute ink strictly inside
    # those line boxes so surrounding starburst rays, panel walls, and faces are untouched!
    if sub_boxes:
        mask = np.zeros((h, w), dtype=np.uint8)
        for lx1, ly1, lx2, ly2 in sub_boxes:
            thickness = min(max(1, lx2 - lx1), max(1, ly2 - ly1))
            pad = max(2, min(14, int(round(thickness * 0.08))))
            sx1 = max(0, lx1 - pad)
            sy1 = max(0, ly1 - pad)
            sx2 = min(w, lx2 + pad)
            sy2 = min(h, ly2 + pad)
            if sx2 <= sx1 + 1 or sy2 <= sy1 + 1:
                continue
            sub = gray[sy1:sy2, sx1:sx2]
            p90 = float(np.percentile(sub, 90))
            p10 = float(np.percentile(sub, 10))
            if p90 > 150:
                # Dark or pale-gray text on bright bubble interior
                # Use a tight offset from local paper white so gray italics (~170 on 255) are captured!
                thresh = int(min(p90 - 18, max(p10 + (p90 - p10) * 0.55, p90 - 45)))
                sub_mask = (sub < thresh).astype(np.uint8) * 255
            else:
                # Light text on dark bubble/narration box
                thresh = int(max(p10 + 18, min(p90 - (p90 - p10) * 0.45, p10 + 45)))
                sub_mask = (sub > thresh).astype(np.uint8) * 255
            mask[sy1:sy2, sx1:sx2] = cv2.bitwise_or(mask[sy1:sy2, sx1:sx2], sub_mask)
    else:
        p90 = float(np.percentile(gray, 90))
        p10 = float(np.percentile(gray, 10))
        if bg_median > 128 or p90 > 180:
            # Capture black AND light-gray italic lettering without letting border std disable masking
            thresh_val = int(max(110, min(232, p90 - max(22.0, min(42.0, bg_std * 0.5)))))
            mask = (gray < thresh_val).astype(np.uint8) * 255
        else:
            thresh_val = int(min(145, max(28, p10 + max(22.0, min(42.0, bg_std * 0.5)))))
            mask = (gray > thresh_val).astype(np.uint8) * 255

        # Remove border-touching bubble outlines so speech bubble borders stay crisp
        num_labels, labels, stats, _ = cv2.connectedComponentsWithStats(mask, connectivity=8)
        cleaned = np.zeros_like(mask)
        for idx in range(1, num_labels):
            lx, ly, lw, lh, area = stats[idx]
            if area < 4:
                continue
            touches_border = lx == 0 or ly == 0 or (lx + lw >= w) or (ly + lh >= h)
            if touches_border and (lw > w * 0.55 or lh > h * 0.55):
                continue
            cleaned[labels == idx] = 255
        mask = cleaned

    if np.count_nonzero(mask) < 12:
        mask = np.zeros((h, w), dtype=np.uint8)
        pad_x, pad_y = max(2, int(w * 0.08)), max(2, int(h * 0.08))
        mask[pad_y : max(pad_y + 1, h - pad_y), pad_x : max(pad_x + 1, w - pad_x)] = 255

    region_type: RegionType = "bubble" if bg_std < 35 else "floating"
    if bg_median < 80 and bg_std < 35:
        region_type = "narration"
    return mask, region_type


def _has_dark_barrier_between(
    gray: np.ndarray,
    a: LineBox,
    b: LineBox,
) -> bool:
    """
    Check if a solid dark ink border (speech bubble wall or panel gutter border)
    cuts across the gap between two text lines. Prevents merging separate speech bubbles.
    """
    h, w = gray.shape[:2]
    x1a, y1a, x2a, y2a, _, _ = a
    x1b, y1b, x2b, y2b, _, _ = b

    # Horizontal gap between two side-by-side boxes
    if max(x1a, x1b) > min(x2a, x2b) + 4:
        gx1 = max(0, min(x2a, x2b))
        gx2 = min(w, max(x1a, x1b))
        gy1 = max(0, min(y1a, y1b))
        gy2 = min(h, max(y2a, y2b))
        if gx2 > gx1 + 3 and gy2 > gy1 + 3:
            strip = gray[gy1:gy2, gx1:gx2]
            # If any vertical column in the gap is mostly dark ink (bubble/panel border), don't merge!
            col_dark_ratio = np.mean(strip < 110, axis=0)
            if float(np.max(col_dark_ratio)) > 0.42:
                return True

    # Curved/slanted dark bubble outline across a narrow horizontal gap on shared vertical band
    if max(x1a, x1b) > min(x2a, x2b) + 2:
        gx1 = max(0, min(x2a, x2b))
        gx2 = min(w, max(x1a, x1b))
        ov_y1 = max(0, max(y1a, y1b))
        ov_y2 = min(h, min(y2a, y2b))
        if ov_y2 - ov_y1 < 8:
            ov_y1 = max(0, min(y1a, y1b))
            ov_y2 = min(h, max(y2a, y2b))
        if gx2 > gx1 + 2 and ov_y2 > ov_y1 + 6:
            strip = gray[ov_y1:ov_y2, gx1:gx2]
            if float(np.max(np.mean(strip < 120, axis=0))) > 0.42:
                return True
            if (gx2 - gx1) <= 45 and float(np.mean(np.any(strip < 115, axis=1))) >= 0.72:
                return True

    # Vertical gap between two stacked boxes
    if max(y1a, y1b) > min(y2a, y2b) + 4:
        gy1 = max(0, min(y2a, y2b))
        gy2 = min(h, max(y1a, y1b))
        gx1 = max(0, max(x1a, x1b))
        gx2 = min(w, min(x2a, x2b))
        if gx2 <= gx1 + 4:
            gx1 = max(0, min(x1a, x1b))
            gx2 = min(w, max(x2a, x2b))
        if gy2 > gy1 + 3 and gx2 > gx1 + 3:
            strip = gray[gy1:gy2, gx1:gx2]
            row_dark_ratio = np.mean(strip < 110, axis=1)
            if float(np.max(row_dark_ratio)) > 0.48:
                return True

    return False


def _box_overlaps_any(
    x1: int,
    y1: int,
    x2: int,
    y2: int,
    boxes: list[tuple[int, int, int, int]],
) -> bool:
    for fx1, fy1, fx2, fy2 in boxes:
        if x2 > fx1 and x1 < fx2 and y2 > fy1 and y1 < fy2:
            return True
    return False


def _is_plausible_recovered_strip_text(
    text: str,
    conf: float,
    existing_text: str = "",
) -> bool:
    """Validate text read from an interior-recovered top/bottom strip and reject duplicates."""
    s = (text or "").strip()
    if not s or conf < 0.72:
        return False
    if existing_text:
        ex_low = existing_text.strip().lower()
        s_low = s.lower()
        if ex_low.startswith(s_low) or ex_low.endswith(s_low):
            return False
    letters = sum(c.isalpha() for c in s)
    if letters >= 2 or any(c in "!?" for c in s) or s in ("...", "..", "I", "a", "A"):
        return True
    return False


class ComicTextDetectorONNX(BaseDetector):
    """Primary ONNX comic-text-detector with automatic OpenCV+OCR fallback when model isn't downloaded."""

    def __init__(self, force_cpu: bool = False) -> None:
        self.force_cpu = force_cpu
        self._session = None
        self._loaded_path: Optional[str] = None

    def _ensure_session(self):
        model_path = model_manager.get_model_path("comic_text_detector")
        if model_path is None:
            self._session = None
            self._loaded_path = None
            return None
        path_str = str(model_path)
        if self._session is None or self._loaded_path != path_str:
            self._session = create_session(model_path, force_cpu=self.force_cpu)
            self._loaded_path = path_str
        return self._session

    def detect(
        self,
        image_bgr: np.ndarray,
        ocr_engine=None,
        scope: DetectionScope = "bubbles_and_margins",
        source_lang: str = "en",
    ) -> list[DetectedRegion]:
        orig_h, orig_w = image_bgr.shape[:2]
        session = self._ensure_session()
        regions: list[DetectedRegion] = []
        if session is not None:
            try:
                regions = self._detect_onnx(session, image_bgr, scope=scope)
            except Exception as exc:
                print(f"[Detector] ONNX inference fallback triggered: {exc}")
        if not regions:
            regions = self._detect_fallback(
                image_bgr, ocr_engine=ocr_engine, scope=scope, source_lang=source_lang
            )
        regions = deduplicate_detections(regions, orig_w, orig_h)
        regions = resolve_adjacent_overlaps(regions, orig_w, orig_h)
        return regions

    def _detect_onnx(
        self,
        session,
        image_bgr: np.ndarray,
        scope: DetectionScope = "bubbles_and_margins",
    ) -> list[DetectedRegion]:
        orig_h, orig_w = image_bgr.shape[:2]
        rgb = cv2.cvtColor(image_bgr, cv2.COLOR_BGR2RGB)
        canvas, scale, (nw, nh) = _letterbox(rgb, 1024)
        blob = canvas.astype(np.float32) / 255.0
        blob = np.transpose(blob, (2, 0, 1))[None, ...]

        input_name = session.get_inputs()[0].name
        outputs = session.run(None, {input_name: blob})

        blk_preds = outputs[0]
        seg_mask_raw = outputs[1] if len(outputs) > 1 else None

        full_seg_mask: Optional[np.ndarray] = None
        if seg_mask_raw is not None:
            seg = np.squeeze(seg_mask_raw)
            if seg.ndim == 3:
                seg = seg[0]
            seg_bin = (seg > 0.35).astype(np.uint8) * 255
            sh, sw = seg_bin.shape[:2]
            crop_h = max(1, int(round(nh * (sh / 1024.0))))
            crop_w = max(1, int(round(nw * (sw / 1024.0))))
            seg_cropped = seg_bin[:crop_h, :crop_w]
            full_seg_mask = cv2.resize(
                seg_cropped, (orig_w, orig_h), interpolation=cv2.INTER_NEAREST
            )

        preds = np.squeeze(blk_preds)
        if preds.ndim == 1:
            preds = preds[None, :]

        raw_boxes: list[list[float]] = []
        raw_scores: list[float] = []
        for row in preds:
            if row.shape[0] < 5:
                continue
            obj_conf = float(row[4])
            if obj_conf < 0.35:
                continue
            cls_conf = float(np.max(row[5:])) if row.shape[0] > 5 else 1.0
            score = obj_conf * cls_conf
            if score < 0.38:
                continue
            cx, cy, bw, bh = float(row[0]), float(row[1]), float(row[2]), float(row[3])
            x1 = max(0.0, (cx - bw / 2.0) / scale)
            y1 = max(0.0, (cy - bh / 2.0) / scale)
            x2 = min(float(orig_w), (cx + bw / 2.0) / scale)
            y2 = min(float(orig_h), (cy + bh / 2.0) / scale)
            if (x2 - x1) < 16 or (y2 - y1) < 14:
                continue
            raw_boxes.append([x1, y1, x2, y2])
            raw_scores.append(score)

        regions: list[DetectedRegion] = []
        if raw_boxes:
            arr_boxes = np.array(raw_boxes, dtype=np.float32)
            arr_scores = np.array(raw_scores, dtype=np.float32)
            keep = _nms(arr_boxes, arr_scores, iou_thresh=0.42)
            for idx in keep:
                x1, y1, x2, y2 = [int(round(v)) for v in arr_boxes[idx]]
                is_vert = _is_vertical_line(x1, y1, x2, y2)
                if scope == "bubbles_only" and is_vert:
                    continue

                pad_x = int((x2 - x1) * 0.06)
                pad_y = int((y2 - y1) * 0.06)
                x1 = max(0, x1 - pad_x)
                y1 = max(0, y1 - pad_y)
                x2 = min(orig_w, x2 + pad_x)
                y2 = min(orig_h, y2 + pad_y)
                crop = image_bgr[y1:y2, x1:x2]
                if full_seg_mask is not None:
                    mask = full_seg_mask[y1:y2, x1:x2].copy()
                    if np.count_nonzero(mask) < 10:
                        mask, rtype = _estimate_ink_mask_in_crop(crop)
                    else:
                        _, rtype = _estimate_ink_mask_in_crop(crop)
                else:
                    mask, rtype = _estimate_ink_mask_in_crop(crop)

                area_ratio = ((x2 - x1) * (y2 - y1)) / max(1.0, float(orig_w * orig_h))
                max_area = 0.35 if scope == "all_including_sfx" else 0.22
                if area_ratio > max_area:
                    continue
                if scope == "bubbles_only" and rtype == "floating":
                    # Check if background is noisy artwork rather than clean speech bubble
                    gray_c = cv2.cvtColor(crop, cv2.COLOR_BGR2GRAY)
                    if float(np.percentile(gray_c, 85)) < 215.0:
                        continue

                regions.append(
                    DetectedRegion(
                        box=BoundingBox(
                            x=float(x1), y=float(y1), w=float(x2 - x1), h=float(y2 - y1)
                        ),
                        mask=mask,
                        confidence=float(arr_scores[idx]),
                        region_type="narration" if is_vert else rtype,
                        rotation=90.0 if is_vert else 0.0,
                    )
                )
        return regions

    def _detect_fallback(
        self,
        image_bgr: np.ndarray,
        ocr_engine=None,
        scope: DetectionScope = "bubbles_and_margins",
        source_lang: str = "en",
    ) -> list[DetectedRegion]:
        """
        Lightweight local fallback detector using RapidOCR line boxes clustered into
        speech-bubble groups with dark-border separation, scope filtering
        (bubbles_only | bubbles_and_margins | all_including_sfx), and tight ink masking.
        """
        orig_h, orig_w = image_bgr.shape[:2]
        line_boxes: list[LineBox] = []
        min_conf = 0.28 if scope == "all_including_sfx" else 0.45

        if ocr_engine is not None:
            try:
                raw_lines = ocr_engine.detect_full_page_lines(image_bgr, source_lang=source_lang)
            except TypeError:
                raw_lines = ocr_engine.detect_full_page_lines(image_bgr)
            for item in raw_lines:
                if len(item) == 6:
                    x1, y1, x2, y2, conf, text = item
                else:
                    x1, y1, x2, y2, conf = item
                    text = ""
                if (x2 - x1) < 8 or (y2 - y1) < 8 or conf < min_conf:
                    continue
                if scope == "bubbles_only" and _is_vertical_line(x1, y1, x2, y2):
                    continue
                # Skip tiny standalone page numbers in margins
                if _is_standalone_page_number(x1, y1, x2, y2, text, orig_w, orig_h):
                    continue
                if scope != "all_including_sfx" and _is_noise_line(
                    x1, y1, x2, y2, conf, text, source_lang=source_lang
                ):
                    continue
                line_boxes.append((x1, y1, x2, y2, conf, text))

        if not line_boxes:
            return []

        max_w_ratio = 0.72 if scope == "all_including_sfx" else 0.55
        max_h_ratio = 0.60 if scope == "all_including_sfx" else 0.45

        gray = cv2.cvtColor(image_bgr, cv2.COLOR_BGR2GRAY)
        raw_groups = _cluster_text_lines(line_boxes, gray, orig_w, orig_h)
        # Split side-by-side multi-column double speech bubbles along clean vertical whitespace gutters,
        # handle figure-8 bridged double bubbles, and rescue oversize mega-clusters instead of dropping them.
        groups: list[list[LineBox]] = []
        for g in raw_groups:
            for sg in _split_multicolumn_group(g, gray):
                for bg in _split_bridged_double_bubble(
                    sg, image_bgr, gray, ocr_engine=ocr_engine, source_lang=source_lang
                ):
                    if all(_is_vertical_line(it[0], it[1], it[2], it[3]) for it in bg):
                        groups.append(bg)
                    else:
                        groups.extend(
                            _rescue_oversize_group(
                                bg, orig_w, orig_h, max_w_ratio=max_w_ratio, max_h_ratio=max_h_ratio
                            )
                        )

        raw_group_boxes = [
            (
                min(it[0] for it in g),
                min(it[1] for it in g),
                max(it[2] for it in g),
                max(it[3] for it in g),
            )
            for g in groups
        ]

        regions: list[DetectedRegion] = []
        for g_idx, group_lines in enumerate(groups):
            x1, y1, x2, y2 = raw_group_boxes[g_idx]
            conf = sum(it[4] for it in group_lines) / len(group_lines)

            bw, bh = x2 - x1, y2 - y1
            is_vert_group = all(_is_vertical_line(it[0], it[1], it[2], it[3]) for it in group_lines)

            if scope == "bubbles_only" and is_vert_group:
                continue

            # Guard against giant runaway clusters while allowing SFX/signs in all_including_sfx mode
            if is_vert_group:
                if bw > orig_w * 0.26 or bh > orig_h * 0.90:
                    continue
            else:
                if bw > orig_w * max_w_ratio or bh > orig_h * max_h_ratio:
                    continue

            # In bubbles_only mode, skip text sitting on heavily textured artwork (paper signs / SFX)
            if scope == "bubbles_only":
                roi_g = gray[y1:y2, x1:x2]
                if roi_g.size > 0:
                    p85 = float(np.percentile(roi_g, 85))
                    p15 = float(np.percentile(roi_g, 15))
                    # Keep bright speech bubbles (p85 >= 215) OR solid black narration boxes (p15 <= 55 & p85 <= 120)
                    is_clean_white_bubble = p85 >= 215.0
                    is_dark_narration = p15 <= 55.0 and float(np.median(roi_g)) <= 90.0
                    if not (is_clean_white_bubble or is_dark_narration):
                        continue

            # In bubbles_and_margins mode (default), filter noisy low-confidence artwork text outside bubbles
            if scope == "bubbles_and_margins" and not is_vert_group:
                roi_g = gray[y1:y2, x1:x2]
                if roi_g.size > 0:
                    p85 = float(np.percentile(roi_g, 85))
                    med = float(np.median(roi_g))
                    if p85 < 195.0 and med > 95.0 and conf < 0.78:
                        continue

            pad_x = max(8, int(bw * (0.12 if is_vert_group else 0.09)))
            pad_y = max(8, int(bh * (0.02 if is_vert_group else 0.10)))

            base_parts: list[str] = []
            base_text = ""
            if not is_vert_group:
                line_bucket = max(14.0, (bh * 0.08))
                ordered_lines = sorted(
                    group_lines,
                    key=lambda it: (round(((it[1] + it[3]) * 0.5) / line_bucket), (it[0] + it[2]) * 0.5),
                )
                base_parts = [it[5] for it in ordered_lines if it[5].strip()]
                base_text = clean_ocr_text(base_parts, source_lang=source_lang)

            extra_mask: Optional[np.ndarray] = None
            extra_origin = (x1, y1)
            extra_top_txt = ""
            extra_bot_txt = ""
            recovered_new_line = False
            if not is_vert_group:
                ox1, oy1, ox2, oy2 = x1, y1, x2, y2
                line_h = float(np.median([max(8, it[3] - it[1]) for it in group_lines]))
                sibling_boxes = [b for bi, b in enumerate(raw_group_boxes) if bi != g_idx]
                rx1, ry1, rx2, ry2, rec_mask = _recover_bubble_interior_text(
                    gray,
                    x1,
                    y1,
                    x2,
                    y2,
                    line_thickness=line_h,
                    forbidden_boxes=sibling_boxes,
                )
                if rec_mask is not None:
                    if ocr_engine is not None and hasattr(ocr_engine, "recognize_line"):
                        # Fast rec-only OCR (~12ms) strictly on genuinely recovered top/bottom strips
                        # instead of re-running slow DBNet+CRNN over the whole bubble.
                        if (oy1 - ry1) > line_h * 0.55 and (oy1 - ry1) <= line_h * 2.2:
                            strip_mask = rec_mask[: oy1 - ry1, :]
                            ys_m, xs_m = np.where(strip_mask > 0)
                            if xs_m.size >= 15 and (int(xs_m.max()) - int(xs_m.min())) >= line_h * 0.5:
                                sy1 = max(0, ry1 + int(ys_m.min()) - 3)
                                sy2 = min(orig_h, ry1 + int(ys_m.max()) + 4)
                                sx1 = max(0, rx1 + int(xs_m.min()) - 4)
                                sx2 = min(orig_w, rx1 + int(xs_m.max()) + 5)
                                if not _box_overlaps_any(sx1, sy1, sx2, sy2, sibling_boxes):
                                    rres = ocr_engine.recognize_line(
                                        image_bgr[sy1:sy2, sx1:sx2], source_lang=source_lang
                                    )
                                    if _is_plausible_recovered_strip_text(
                                        rres.text, rres.confidence, existing_text=base_text
                                    ):
                                        extra_top_txt = rres.text
                        if (ry2 - oy2) > line_h * 0.55 and (ry2 - oy2) <= line_h * 2.2:
                            strip_mask = rec_mask[oy2 - ry1 :, :]
                            ys_m, xs_m = np.where(strip_mask > 0)
                            if xs_m.size >= 15 and (int(xs_m.max()) - int(xs_m.min())) >= line_h * 0.35:
                                sy1 = max(0, oy2 + int(ys_m.min()) - 3)
                                sy2 = min(orig_h, oy2 + int(ys_m.max()) + 4)
                                sx1 = max(0, rx1 + int(xs_m.min()) - 4)
                                sx2 = min(orig_w, rx1 + int(xs_m.max()) + 5)
                                if not _box_overlaps_any(sx1, sy1, sx2, sy2, sibling_boxes):
                                    rres = ocr_engine.recognize_line(
                                        image_bgr[sy1:sy2, sx1:sx2], source_lang=source_lang
                                    )
                                    if _is_plausible_recovered_strip_text(
                                        rres.text, rres.confidence, existing_text=base_text
                                    ):
                                        extra_bot_txt = rres.text
                    elif (oy1 - ry1) > line_h * 0.55 or (ry2 - oy2) > line_h * 0.55:
                        recovered_new_line = True
                    extra_origin = (rx1, ry1)
                    extra_mask = rec_mask
                    x1, y1, x2, y2 = rx1, ry1, rx2, ry2
                    bw, bh = x2 - x1, y2 - y1

            bx1 = max(0, x1 - pad_x)
            by1 = max(0, y1 - pad_y)
            bx2 = min(orig_w, x2 + pad_x)
            by2 = min(orig_h, y2 + pad_y)
            crop = image_bgr[by1:by2, bx1:bx2]

            rel_subs = [
                (it[0] - bx1, it[1] - by1, it[2] - bx1, it[3] - by1) for it in group_lines
            ]
            mask, rtype = _estimate_ink_mask_in_crop(crop, sub_boxes=rel_subs)
            if extra_mask is not None:
                ex_off_x = extra_origin[0] - bx1
                ex_off_y = extra_origin[1] - by1
                eh, ew = extra_mask.shape[:2]
                paste_h = min(eh, mask.shape[0] - ex_off_y)
                paste_w = min(ew, mask.shape[1] - ex_off_x)
                if paste_h > 0 and paste_w > 0 and ex_off_x >= 0 and ex_off_y >= 0:
                    mask[
                        ex_off_y : ex_off_y + paste_h,
                        ex_off_x : ex_off_x + paste_w,
                    ] = cv2.bitwise_or(
                        mask[
                            ex_off_y : ex_off_y + paste_h,
                            ex_off_x : ex_off_x + paste_w,
                        ],
                        extra_mask[:paste_h, :paste_w],
                    )
            # Join already-recognized full-page OCR lines (plus any fast rec-only recovered
            # top/bottom strip) so crisp horizontal bubbles skip slow full-bubble crop OCR.
            grouped_ocr_text = ""
            if not is_vert_group:
                parts = (
                    ([extra_top_txt] if extra_top_txt else [])
                    + base_parts
                    + ([extra_bot_txt] if extra_bot_txt else [])
                )
                grouped_ocr_text = clean_ocr_text(parts, source_lang=source_lang)

            # Re-run high-res crop OCR only when needed: vertical rotated strips, bubbles where
            # interior recovery expanded enough to catch a missed word/line (e.g. 'COULD'),
            # low confidence, or empty text.
            has_empty_split_line = any(not (it[5] or "").strip() for it in group_lines)
            needs_crop_ocr = (
                is_vert_group
                or recovered_new_line
                or has_empty_split_line
                or (conf < 0.72)
                or (not grouped_ocr_text)
            )

            regions.append(
                DetectedRegion(
                    box=BoundingBox(
                        x=float(bx1),
                        y=float(by1),
                        w=float(bx2 - bx1),
                        h=float(by2 - by1),
                    ),
                    mask=mask,
                    confidence=conf,
                    region_type="narration" if is_vert_group else rtype,
                    rotation=90.0 if is_vert_group else 0.0,
                    ocr_text=grouped_ocr_text,
                    needs_crop_ocr=needs_crop_ocr,
                )
            )
        return regions


def _cluster_text_lines(
    lines: list[LineBox],
    gray: np.ndarray,
    img_w: int,
    img_h: int,
) -> list[list[LineBox]]:
    """
    Group horizontally overlapping / vertically adjacent OCR lines into speech bubbles,
    refusing to merge across dark bubble/panel walls or mismatched orientations.
    """
    n = len(lines)
    parent = list(range(n))

    def find(i: int) -> int:
        while parent[i] != i:
            parent[i] = parent[parent[i]]
            i = parent[i]
        return i

    def union(a: int, b: int) -> None:
        ra, rb = find(a), find(b)
        if ra != rb:
            parent[rb] = ra

    # Reference typical horizontal line height so vertical strips never inflate horizontal thresholds
    horiz_heights = sorted(
        max(1, it[3] - it[1])
        for it in lines
        if not _is_vertical_line(it[0], it[1], it[2], it[3])
    )
    median_h = float(horiz_heights[len(horiz_heights) // 2]) if horiz_heights else img_h * 0.02
    max_sane_h = max(median_h * 2.2, img_h * 0.045)
    pols = [_line_bg_polarity(gray, it) for it in lines]

    for i in range(n):
        x1a, y1a, x2a, y2a, _, _ = lines[i]
        wa, ha = max(1, x2a - x1a), max(1, y2a - y1a)
        cya = (y1a + y2a) * 0.5
        vert_a = _is_vertical_line(x1a, y1a, x2a, y2a)
        for j in range(i + 1, n):
            x1b, y1b, x2b, y2b, _, _ = lines[j]
            wb, hb = max(1, x2b - x1b), max(1, y2b - y1b)
            cyb = (y1b + y2b) * 0.5
            vert_b = _is_vertical_line(x1b, y1b, x2b, y2b)

            # Never mix vertical text with horizontal dialogue lines
            if vert_a != vert_b:
                continue

            # Never merge opposite background polarity (white-on-black banner vs black-on-white bubble)
            if (pols[i] == "dark" and pols[j] == "light") or (
                pols[i] == "light" and pols[j] == "dark"
            ):
                continue

            horiz_gap = max(0, max(x1a, x1b) - min(x2a, x2b))
            vert_gap = max(0, max(y1a, y1b) - min(y2a, y2b))
            horiz_overlap = min(x2a, x2b) - max(x1a, x1b)
            vert_overlap = min(y2a, y2b) - max(y1a, y1b)

            if vert_a:
                # Parallel vertical lines (side-by-side rotated margin blurb) OR collinear vertical continuation
                ref_w = min(img_w * 0.06, (wa + wb) / 2.0)
                parallel_vertical = (
                    horiz_gap <= max(14.0, ref_w * 1.45)
                    and vert_overlap > min(ha, hb) * 0.25
                )
                same_col_vertical = (
                    horiz_overlap > ref_w * 0.35
                    and vert_gap <= max(20.0, ref_w * 1.6)
                )
                should_merge = parallel_vertical or same_col_vertical
            else:
                ref_h = min(max_sane_h, (ha + hb) / 2.0)
                min_w = min(wa, wb)
                min_ov = 2.0 if min_w < ref_h * 1.6 else max(6.0, min_w * 0.16)
                h_ratio = max(ha, hb) / float(min(ha, hb))
                same_bubble_vertical = (
                    vert_gap <= max(14.0, ref_h * 1.15)
                    and horiz_overlap >= min_ov
                )
                same_line_horizontal = (
                    h_ratio <= 1.55
                    and vert_overlap > ref_h * 0.50
                    and abs(cya - cyb) <= ref_h * 0.35
                    and horiz_gap <= max(10.0, ref_h * 0.42)
                    and horiz_overlap <= ref_h * 0.25
                )
                should_merge = same_bubble_vertical or same_line_horizontal

            if should_merge and not _has_dark_barrier_between(gray, lines[i], lines[j]):
                union(i, j)

    grouped: dict[int, list[LineBox]] = {}
    for i, item in enumerate(lines):
        grouped.setdefault(find(i), []).append(item)

    return list(grouped.values())


def _split_multicolumn_group(
    group_lines: list[LineBox],
    gray: np.ndarray,
    depth: int = 0,
) -> list[list[LineBox]]:
    """
    Detect and split side-by-side multi-column / double speech bubbles (two stacked
    text columns sharing one white balloon without a black divider line) along a clean
    vertical whitespace valley so each column gets its own box and unscrambled OCR.
    """
    if depth >= 3 or len(group_lines) < 4:
        return [group_lines]
    if all(_is_vertical_line(it[0], it[1], it[2], it[3]) for it in group_lines):
        return [group_lines]

    heights = sorted(max(4, it[3] - it[1]) for it in group_lines)
    ref_h = float(heights[len(heights) // 2])
    img_h, img_w = gray.shape[:2]

    # Quick check: must contain at least 2 distinct vertically-overlapping side-by-side line pairs
    side_by_side_pairs = 0
    for i in range(len(group_lines)):
        x1a, y1a, x2a, y2a, _, _ = group_lines[i]
        ha = max(1, y2a - y1a)
        wa = max(1, x2a - x1a)
        for j in range(i + 1, len(group_lines)):
            x1b, y1b, x2b, y2b, _, _ = group_lines[j]
            hb = max(1, y2b - y1b)
            wb = max(1, x2b - x1b)
            v_ov = min(y2a, y2b) - max(y1a, y1b)
            h_ov = min(x2a, x2b) - max(x1a, x1b)
            if v_ov > min(ha, hb) * 0.30 and h_ov < min(wa, wb) * 0.25:
                side_by_side_pairs += 1
    if side_by_side_pairs < 2:
        return [group_lines]

    # Candidate vertical split coordinates from gaps between line edges & sorted centers
    candidates: set[int] = set()
    centers = sorted(((it[0] + it[2]) * 0.5) for it in group_lines)
    for k in range(len(centers) - 1):
        if centers[k + 1] - centers[k] >= ref_h * 0.45:
            candidates.add(int(round((centers[k] + centers[k + 1]) * 0.5)))
    for a in group_lines:
        for b in group_lines:
            if b[0] >= a[2] - ref_h * 0.35 and b[0] - a[2] <= ref_h * 2.5:
                candidates.add(int(round((a[2] + b[0]) * 0.5)))

    tol = max(4.0, ref_h * 0.32)
    best_split: Optional[tuple[float, list[LineBox], list[LineBox]]] = None

    for x_cut in sorted(candidates):
        left = [it for it in group_lines if (it[0] + it[2]) * 0.5 < x_cut]
        right = [it for it in group_lines if (it[0] + it[2]) * 0.5 >= x_cut]
        if len(left) < 2 or len(right) < 2:
            continue

        # Every line on each side must stay on its side of x_cut (within tiny OCR box padding tol)
        max_left_intrusion = max(it[2] - x_cut for it in left)
        max_right_intrusion = max(x_cut - it[0] for it in right)
        if max_left_intrusion > tol or max_right_intrusion > tol:
            continue

        # Both columns must actually overlap vertically across at least 2 rows
        ly1, ly2 = min(it[1] for it in left), max(it[3] for it in left)
        ry1, ry2 = min(it[1] for it in right), max(it[3] for it in right)
        ov_y1, ov_y2 = max(ly1, ry1), min(ly2, ry2)
        if (ov_y2 - ov_y1) < ref_h * 1.5:
            continue

        # Verify there is a genuinely ink-free vertical whitespace river in the actual image pixels!
        sx1 = max(0, int(round(x_cut - max(5.0, ref_h * 0.45))))
        sx2 = min(img_w, int(round(x_cut + max(5.0, ref_h * 0.45))))
        sy1 = max(0, int(ov_y1))
        sy2 = min(img_h, int(ov_y2))
        if sx2 <= sx1 + 1 or sy2 <= sy1 + 2:
            continue

        strip = gray[sy1:sy2, sx1:sx2]
        # Count ink pixels per vertical column (relative to bright bubble background)
        bg_p90 = float(np.percentile(strip, 90))
        ink_thresh = max(120.0, bg_p90 - 45.0)
        col_ink_ratio = np.mean(strip < ink_thresh, axis=0)
        min_col_ink = float(np.min(col_ink_ratio))
        if min_col_ink > 0.025:
            continue

        # Measure contiguous ink-free whitespace river width in pixels
        clean_cols = col_ink_ratio <= 0.025
        best_run = 0
        cur_run = 0
        for ok_c in clean_cols:
            if ok_c:
                cur_run += 1
                best_run = max(best_run, cur_run)
            else:
                cur_run = 0

        # Guard against falsely splitting a tiny 2-line single-column bubble with aligned spaces:
        # require either >=3 lines on at least one side OR a river wider than a normal word space.
        if max(len(left), len(right)) < 3 and best_run < max(6, int(ref_h * 0.35)):
            continue

        # Score favors wider clean rivers, more balanced multi-line columns, and minimal box intrusion
        score = (
            best_run * 2.0
            + min(len(left), len(right)) * 4.0
            - max(0.0, max_left_intrusion)
            - max(0.0, max_right_intrusion)
        )
        if best_split is None or score > best_split[0]:
            best_split = (score, left, right)

    if best_split is None:
        return [group_lines]

    _, left_col, right_col = best_split
    return _split_multicolumn_group(left_col, gray, depth + 1) + _split_multicolumn_group(
        right_col, gray, depth + 1
    )


def _find_bridge_cut(
    gray: np.ndarray,
    line: LineBox,
    x_hint: float,
    search_half: float,
) -> Optional[tuple[int, str, float]]:
    """Find a dark bubble wall or clean white vertical gap (>=4px) inside `line` near `x_hint`."""
    x1, y1, x2, y2 = line[0], line[1], line[2], line[3]
    h, w = gray.shape[:2]
    sx1 = max(x1 + 14, int(round(x_hint - search_half)))
    sx2 = min(x2 - 14, int(round(x_hint + search_half)))
    if sx2 <= sx1 + 4:
        return None
    strip = gray[max(0, y1) : min(h, y2), sx1:sx2]
    if strip.size == 0 or strip.shape[0] < 6:
        return None
    full_strip = gray[max(0, y1) : min(h, y2), max(0, x1) : min(w, x2)]
    bg = float(np.percentile(full_strip, 90))
    ink = strip < max(120.0, bg - 45.0)
    col_ink = np.mean(ink, axis=0)

    # 1) Prefer a dark bubble wall cutting top-to-bottom of the line box
    wall_cols = [
        sx1 + i
        for i in range(strip.shape[1])
        if np.min(strip[:4, i]) < 130 and np.min(strip[-4:, i]) < 130
    ]
    if wall_cols:
        best_w = min(wall_cols, key=lambda c: abs(c - x_hint))
        return best_w, "wall", 10.0

    # 2) Clean ink-free white gap >= 4px
    best_run: Optional[tuple[int, str, float, int]] = None
    cur: Optional[int] = None
    for i, v in enumerate(col_ink):
        if v <= 0.03:
            if cur is None:
                cur = i
        else:
            if cur is not None:
                run_w = i - cur
                if run_w >= 4:
                    mid = sx1 + (cur + i) * 0.5
                    score = run_w * 2.0 - abs(mid - x_hint) * 0.35
                    if best_run is None or score > best_run[2]:
                        best_run = (int(round(mid)), "gap", score, run_w)
                cur = None
    if cur is not None:
        run_w = len(col_ink) - cur
        if run_w >= 4:
            mid = sx1 + (cur + len(col_ink)) * 0.5
            score = run_w * 2.0 - abs(mid - x_hint) * 0.35
            if best_run is None or score > best_run[2]:
                best_run = (int(round(mid)), "gap", score, run_w)
    if best_run is not None:
        return best_run[0], best_run[1], float(best_run[3])
    return None


def _split_bridged_double_bubble(
    group_lines: list[LineBox],
    image_bgr: np.ndarray,
    gray: np.ndarray,
    ocr_engine=None,
    source_lang: str = "en",
    depth: int = 0,
) -> list[list[LineBox]]:
    """
    Split figure-8 / touching double speech bubbles where RapidOCR merged 1-2 middle
    rows across both bubbles while >=2 pure left lines and >=2 pure right lines exist
    on opposite sides of a vertical seam. Re-reads split half-lines via fast rec-only OCR.
    """
    if depth >= 3 or len(group_lines) < 5:
        return [group_lines]
    if all(_is_vertical_line(it[0], it[1], it[2], it[3]) for it in group_lines):
        return [group_lines]

    heights = sorted(max(4, it[3] - it[1]) for it in group_lines)
    ref_h = float(heights[len(heights) // 2])
    gx1 = min(it[0] for it in group_lines)
    gx2 = max(it[2] for it in group_lines)
    if (gx2 - gx1) < ref_h * 5.2:
        return [group_lines]

    candidates: set[int] = set()
    for it in group_lines:
        w = it[2] - it[0]
        if w < (gx2 - gx1) * 0.72:
            candidates.add(it[2])
            candidates.add(it[0])

    tol = max(6.0, ref_h * 0.38)
    min_bridge_arm = max(24.0, ref_h * 1.15)
    best: Optional[tuple[float, list[LineBox], list[LineBox], list[tuple[LineBox, int, str, float]]]] = None

    for x_cut in sorted(candidates):
        if x_cut < gx1 + ref_h * 1.8 or x_cut > gx2 - ref_h * 1.8:
            continue
        pure_l: list[LineBox] = []
        pure_r: list[LineBox] = []
        bridging: list[LineBox] = []
        invalid = False
        for it in group_lines:
            l_arm = x_cut - it[0]
            r_arm = it[2] - x_cut
            if l_arm >= min_bridge_arm and r_arm >= min_bridge_arm:
                bridging.append(it)
            elif it[2] <= x_cut + tol:
                pure_l.append(it)
            elif it[0] >= x_cut - tol:
                pure_r.append(it)
            else:
                invalid = True
                break
        if invalid:
            continue
        if len(pure_l) < 2 or len(pure_r) < 2 or not (1 <= len(bridging) <= 2):
            continue
        l_med_cx = float(np.median([(it[0] + it[2]) * 0.5 for it in pure_l]))
        r_med_cx = float(np.median([(it[0] + it[2]) * 0.5 for it in pure_r]))
        if (r_med_cx - l_med_cx) < ref_h * 2.8:
            continue

        cuts: list[tuple[LineBox, int, str, float]] = []
        ok = True
        total_gap_w = 0.0
        for b_line in bridging:
            res = _find_bridge_cut(gray, b_line, x_cut, search_half=max(16.0, ref_h * 0.75))
            if res is None:
                ok = False
                break
            cx, kind, gw = res
            cuts.append((b_line, cx, kind, gw))
            total_gap_w += gw
        if not ok:
            continue

        score = min(len(pure_l), len(pure_r)) * 10.0 + total_gap_w * 1.5 - len(bridging) * 3.0
        if best is None or score > best[0]:
            best = (score, pure_l, pure_r, cuts)

    if best is None:
        return [group_lines]

    _, pure_l, pure_r, cuts = best
    left_group = list(pure_l)
    right_group = list(pure_r)
    h, w = image_bgr.shape[:2]
    can_rec_line = ocr_engine is not None and hasattr(ocr_engine, "recognize_line")

    for b_line, cx, _kind, _gw in cuts:
        x1, y1, x2, y2, conf, _ = b_line
        ly1, ly2 = max(0, y1 - 2), min(h, y2 + 2)
        if cx - x1 >= 14:
            lx1, lx2 = max(0, x1 - 2), min(w, cx - 1)
            l_txt = ""
            l_conf = conf
            if can_rec_line and lx2 > lx1 + 3 and ly2 > ly1 + 3:
                l_res = ocr_engine.recognize_line(image_bgr[ly1:ly2, lx1:lx2], source_lang=source_lang)
                if l_res and l_res.text.strip():
                    l_txt = l_res.text
                    l_conf = l_res.confidence
            left_group.append((x1, y1, cx - 1, y2, l_conf, l_txt))
        if x2 - cx >= 14:
            rx1, rx2 = max(0, cx + 1), min(w, x2 + 2)
            r_txt = ""
            r_conf = conf
            if can_rec_line and rx2 > rx1 + 3 and ly2 > ly1 + 3:
                r_res = ocr_engine.recognize_line(image_bgr[ly1:ly2, rx1:rx2], source_lang=source_lang)
                if r_res and r_res.text.strip():
                    r_txt = r_res.text
                    r_conf = r_res.confidence
            right_group.append((cx + 1, y1, x2, y2, r_conf, r_txt))

    return _split_bridged_double_bubble(
        left_group, image_bgr, gray, ocr_engine=ocr_engine, source_lang=source_lang, depth=depth + 1
    ) + _split_bridged_double_bubble(
        right_group, image_bgr, gray, ocr_engine=ocr_engine, source_lang=source_lang, depth=depth + 1
    )


def _rescue_oversize_group(
    group_lines: list[LineBox],
    orig_w: int,
    orig_h: int,
    max_w_ratio: float = 0.55,
    max_h_ratio: float = 0.45,
    depth: int = 0,
) -> list[list[LineBox]]:
    """
    Recursively split an oversize horizontal cluster along its widest inter-line gap
    so adjacent speech bubbles are rescued instead of silently dropped by size guards.
    """
    if depth >= 4 or len(group_lines) <= 1:
        return [group_lines]
    x1 = min(it[0] for it in group_lines)
    y1 = min(it[1] for it in group_lines)
    x2 = max(it[2] for it in group_lines)
    y2 = max(it[3] for it in group_lines)
    bw, bh = x2 - x1, y2 - y1
    if bw <= orig_w * max_w_ratio and bh <= orig_h * max_h_ratio:
        return [group_lines]

    if bw / max(1.0, orig_w * max_w_ratio) >= bh / max(1.0, orig_h * max_h_ratio):
        by_x = sorted(group_lines, key=lambda it: (it[0] + it[2]) * 0.5)
        best_gap, best_idx = -1e9, -1
        for k in range(1, len(by_x)):
            gap = min(it[0] for it in by_x[k:]) - max(it[2] for it in by_x[:k])
            if gap > best_gap:
                best_gap, best_idx = gap, k
        if best_idx > 0:
            return _rescue_oversize_group(
                by_x[:best_idx], orig_w, orig_h, max_w_ratio, max_h_ratio, depth + 1
            ) + _rescue_oversize_group(
                by_x[best_idx:], orig_w, orig_h, max_w_ratio, max_h_ratio, depth + 1
            )
    else:
        by_y = sorted(group_lines, key=lambda it: (it[1] + it[3]) * 0.5)
        best_gap, best_idx = -1e9, -1
        for k in range(1, len(by_y)):
            gap = min(it[1] for it in by_y[k:]) - max(it[3] for it in by_y[:k])
            if gap > best_gap:
                best_gap, best_idx = gap, k
        if best_idx > 0:
            return _rescue_oversize_group(
                by_y[:best_idx], orig_w, orig_h, max_w_ratio, max_h_ratio, depth + 1
            ) + _rescue_oversize_group(
                by_y[best_idx:], orig_w, orig_h, max_w_ratio, max_h_ratio, depth + 1
            )
    return [group_lines]


def _paste_mask_into(
    target_mask: np.ndarray,
    target_box: BoundingBox,
    src_mask: np.ndarray,
    src_box: BoundingBox,
) -> None:
    """Copy src_mask (sized to src_box) into target_mask (sized to target_box) safely."""
    if src_mask is None or src_mask.size == 0 or target_mask.size == 0:
        return
    th, tw = target_mask.shape[:2]
    sh, sw = src_mask.shape[:2]
    ox = int(round(src_box.x - target_box.x))
    oy = int(round(src_box.y - target_box.y))

    dst_x1 = max(0, ox)
    dst_y1 = max(0, oy)
    src_x1 = max(0, -ox)
    src_y1 = max(0, -oy)
    copy_w = min(tw - dst_x1, sw - src_x1)
    copy_h = min(th - dst_y1, sh - src_y1)
    if copy_w > 0 and copy_h > 0:
        target_mask[dst_y1 : dst_y1 + copy_h, dst_x1 : dst_x1 + copy_w] = cv2.bitwise_or(
            target_mask[dst_y1 : dst_y1 + copy_h, dst_x1 : dst_x1 + copy_w],
            src_mask[src_y1 : src_y1 + copy_h, src_x1 : src_x1 + copy_w],
        )


def _crop_mask_to_box(
    src_mask: np.ndarray,
    old_box: BoundingBox,
    new_box: BoundingBox,
) -> np.ndarray:
    nw = max(1, int(round(new_box.w)))
    nh = max(1, int(round(new_box.h)))
    out = np.zeros((nh, nw), dtype=np.uint8)
    _paste_mask_into(out, new_box, src_mask, old_box)
    return out


def deduplicate_detections(
    regions: list[DetectedRegion],
    img_w: int,
    img_h: int,
    iou_thresh: float = 0.28,
    containment_thresh: float = 0.55,
) -> list[DetectedRegion]:
    """
    Merge duplicate/contained detections covering the same speech bubble or text block
    (e.g., overlapping `bubble` + `floating` boxes) so the same text is never translated
    and rendered twice on top of itself.
    """
    if len(regions) <= 1:
        return list(regions)

    type_priority = {"bubble": 3, "narration": 2, "floating": 1, "sfx": 0}
    items = list(regions)
    changed = True

    while changed:
        changed = False
        n = len(items)
        merged_out: list[DetectedRegion] = []
        used = [False] * n

        for i in range(n):
            if used[i]:
                continue
            cur = items[i]
            used[i] = True
            cur_vert = abs(cur.rotation) > 45.0

            for j in range(i + 1, n):
                if used[j]:
                    continue
                other = items[j]
                other_vert = abs(other.rotation) > 45.0
                if cur_vert != other_vert:
                    continue

                ax1, ay1 = cur.box.x, cur.box.y
                ax2, ay2 = ax1 + cur.box.w, ay1 + cur.box.h
                bx1, by1 = other.box.x, other.box.y
                bx2, by2 = bx1 + other.box.w, by1 + other.box.h

                ix1, iy1 = max(ax1, bx1), max(ay1, by1)
                ix2, iy2 = min(ax2, bx2), min(ay2, by2)
                iw, ih = max(0.0, ix2 - ix1), max(0.0, iy2 - iy1)
                inter = iw * ih
                if inter <= 0:
                    continue

                area_a = max(1.0, cur.box.w * cur.box.h)
                area_b = max(1.0, other.box.w * other.box.h)
                union = area_a + area_b - inter
                iou = inter / union
                containment = inter / min(area_a, area_b)

                if iou >= iou_thresh or containment >= containment_thresh:
                    ux1 = max(0.0, min(ax1, bx1))
                    uy1 = max(0.0, min(ay1, by1))
                    ux2 = min(float(img_w), max(ax2, bx2))
                    uy2 = min(float(img_h), max(ay2, by2))
                    new_box = BoundingBox(x=ux1, y=uy1, w=max(1.0, ux2 - ux1), h=max(1.0, uy2 - uy1))
                    new_mask = np.zeros(
                        (max(1, int(round(new_box.h))), max(1, int(round(new_box.w)))),
                        dtype=np.uint8,
                    )
                    _paste_mask_into(new_mask, new_box, cur.mask, cur.box)
                    _paste_mask_into(new_mask, new_box, other.mask, other.box)
                    best_type = (
                        cur.region_type
                        if type_priority.get(cur.region_type, 0) >= type_priority.get(other.region_type, 0)
                        else other.region_type
                    )
                    cur = DetectedRegion(
                        box=new_box,
                        mask=new_mask,
                        confidence=max(cur.confidence, other.confidence),
                        region_type=best_type,
                        rotation=cur.rotation if cur.confidence >= other.confidence else other.rotation,
                        ocr_text="",
                        needs_crop_ocr=True,
                    )
                    used[j] = True
                    changed = True

            merged_out.append(cur)
        items = merged_out

    return items


def resolve_adjacent_overlaps(
    regions: list[DetectedRegion],
    img_w: int,
    img_h: int,
) -> list[DetectedRegion]:
    """
    For genuinely separate adjacent bubbles (e.g., touching figure-8 bubbles) whose
    padded bounding rectangles slightly intersect, trim their shared border at the
    midpoint along the shallower overlap axis so rendered Burmese text never collides.
    """
    if len(regions) <= 1:
        return list(regions)

    out = [
        DetectedRegion(
            box=BoundingBox(x=r.box.x, y=r.box.y, w=r.box.w, h=r.box.h),
            mask=r.mask.copy(),
            confidence=r.confidence,
            region_type=r.region_type,
            rotation=r.rotation,
            ocr_text=r.ocr_text,
            needs_crop_ocr=r.needs_crop_ocr,
        )
        for r in regions
    ]

    n = len(out)
    for i in range(n):
        for j in range(i + 1, n):
            a, b = out[i], out[j]
            ax1, ay1, ax2, ay2 = a.box.x, a.box.y, a.box.x + a.box.w, a.box.y + a.box.h
            bx1, by1, bx2, by2 = b.box.x, b.box.y, b.box.x + b.box.w, b.box.y + b.box.h

            ox = min(ax2, bx2) - max(ax1, bx1)
            oy = min(ay2, by2) - max(ay1, by1)
            if ox <= 2.0 or oy <= 2.0:
                continue

            min_w = max(1.0, min(a.box.w, b.box.w))
            min_h = max(1.0, min(a.box.h, b.box.h))
            # Split along whichever axis has the smaller relative intrusion
            if (ox / min_w) <= (oy / min_h):
                mid_x = (max(ax1, bx1) + min(ax2, bx2)) / 2.0
                if (ax1 + ax2) <= (bx1 + bx2):
                    new_ax2 = max(ax1 + 24.0, mid_x - 2.0)
                    new_bx1 = min(bx2 - 24.0, mid_x + 2.0)
                    new_a_box = BoundingBox(x=ax1, y=ay1, w=max(24.0, new_ax2 - ax1), h=a.box.h)
                    new_b_box = BoundingBox(x=new_bx1, y=by1, w=max(24.0, bx2 - new_bx1), h=b.box.h)
                else:
                    new_bx2 = max(bx1 + 24.0, mid_x - 2.0)
                    new_ax1 = min(ax2 - 24.0, mid_x + 2.0)
                    new_b_box = BoundingBox(x=bx1, y=by1, w=max(24.0, new_bx2 - bx1), h=b.box.h)
                    new_a_box = BoundingBox(x=new_ax1, y=ay1, w=max(24.0, ax2 - new_ax1), h=a.box.h)
            else:
                mid_y = (max(ay1, by1) + min(ay2, by2)) / 2.0
                if (ay1 + ay2) <= (by1 + by2):
                    new_ay2 = max(ay1 + 24.0, mid_y - 2.0)
                    new_by1 = min(by2 - 24.0, mid_y + 2.0)
                    new_a_box = BoundingBox(x=ax1, y=ay1, w=a.box.w, h=max(24.0, new_ay2 - ay1))
                    new_b_box = BoundingBox(x=bx1, y=new_by1, w=b.box.w, h=max(24.0, by2 - new_by1))
                else:
                    new_by2 = max(by1 + 24.0, mid_y - 2.0)
                    new_ay1 = min(ay2 - 24.0, mid_y + 2.0)
                    new_b_box = BoundingBox(x=bx1, y=by1, w=b.box.w, h=max(24.0, new_by2 - by1))
                    new_a_box = BoundingBox(x=ax1, y=new_ay1, w=a.box.w, h=max(24.0, ay2 - new_ay1))

            a.mask = _crop_mask_to_box(a.mask, a.box, new_a_box)
            a.box = new_a_box
            if not a.ocr_text.strip() or a.confidence < 0.72:
                a.needs_crop_ocr = True
            b.mask = _crop_mask_to_box(b.mask, b.box, new_b_box)
            b.box = new_b_box
            if not b.ocr_text.strip() or b.confidence < 0.72:
                b.needs_crop_ocr = True

    return out


def sort_reading_order(
    regions: list[DetectedRegion],
    img_width: int,
    img_height: int,
    direction: ReadingDirection = "rtl",
) -> list[DetectedRegion]:
    """
    Panel/row-aware manga reading order sorter.
    Groups bubbles into vertical bands, sorts bands top-to-bottom, and within
    each band sorts right-to-left (manga) or left-to-right (comic/webtoon).
    """
    if len(regions) <= 1:
        return list(regions)

    band_threshold = max(48.0, img_height * 0.14)

    def center(r: DetectedRegion) -> tuple[float, float]:
        return (r.box.x + r.box.w / 2.0, r.box.y + r.box.h / 2.0)

    by_y = sorted(regions, key=lambda r: r.box.y)
    bands: list[list[DetectedRegion]] = []
    for reg in by_y:
        if not bands:
            bands.append([reg])
            continue
        cur_band = bands[-1]
        band_min_y = min(r.box.y for r in cur_band)
        band_max_y = max(r.box.y + r.box.h for r in cur_band)
        overlaps = reg.box.y <= band_max_y + band_threshold * 0.25
        close_top = abs(reg.box.y - band_min_y) <= band_threshold
        if overlaps and close_top:
            cur_band.append(reg)
        else:
            bands.append([reg])

    ordered: list[DetectedRegion] = []
    for band in bands:
        if direction == "rtl":
            band.sort(
                key=lambda r: (-round(center(r)[0] / max(1.0, img_width * 0.08)), center(r)[1])
            )
        else:
            band.sort(
                key=lambda r: (round(center(r)[0] / max(1.0, img_width * 0.08)), center(r)[1])
            )
        ordered.extend(band)
    return ordered
