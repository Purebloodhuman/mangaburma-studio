from __future__ import annotations

from pathlib import Path
from typing import Optional
import cv2
import numpy as np

from core.interfaces import BaseInpainter
from core.model_manager import model_manager
from core.onnx_runtime import create_session
from core.schemas import BoundingBox
from pipeline.detector import _estimate_ink_mask_in_crop


FAST_PNG_PARAMS = [int(cv2.IMWRITE_PNG_COMPRESSION), 1]


class HybridInpainter(BaseInpainter):
    """
    Two-tier non-destructive bubble cleaner:
      1. Fast uniform bubble fill (<10ms) for solid white/gray/black bubbles.
      2. Cropped ONNX LaMa inpainting (512x512) for gradients, screentones, and textured backgrounds.
      3. OpenCV Telea fallback when LaMa ONNX model isn't downloaded yet.
    """

    def __init__(self, force_cpu: bool = False) -> None:
        self.force_cpu = force_cpu
        self._lama_session = None
        self._loaded_path: Optional[str] = None

    def _ensure_lama(self):
        model_path = model_manager.get_model_path("lama_inpainter")
        if model_path is None:
            self._lama_session = None
            self._loaded_path = None
            return None
        path_str = str(model_path)
        if self._lama_session is None or self._loaded_path != path_str:
            self._lama_session = create_session(model_path, force_cpu=self.force_cpu)
            self._loaded_path = path_str
        return self._lama_session

    def inpaint_region(
        self,
        image_bgr: np.ndarray,
        box: BoundingBox,
        mask: Optional[np.ndarray] = None,
        mode: str = "auto",
    ) -> np.ndarray:
        out = image_bgr.copy()
        img_h, img_w = out.shape[:2]

        x1 = max(0, int(round(box.x)))
        y1 = max(0, int(round(box.y)))
        x2 = min(img_w, int(round(box.x + box.w)))
        y2 = min(img_h, int(round(box.y + box.h)))
        if x2 <= x1 + 2 or y2 <= y1 + 2:
            return out

        crop = out[y1:y2, x1:x2]
        if mask is None or mask.shape[:2] != crop.shape[:2]:
            local_mask, _ = _estimate_ink_mask_in_crop(crop)
        else:
            local_mask = mask.copy()

        # Dilate mask proportionally to image resolution so 4K HD anti-aliased comic lettering vanishes cleanly
        res_scale = max(1, int(round(max(img_h, img_w) / 1400.0)))
        ksize = max(3, min(11, (3 + res_scale * 2) | 1))
        kernel = cv2.getStructuringElement(cv2.MORPH_ELLIPSE, (ksize, ksize))
        dilated = cv2.dilate(local_mask, kernel, iterations=2)

        # Sample ring pixels immediately around the text strokes to measure true bubble background
        outer = cv2.dilate(dilated, kernel, iterations=3)
        ring = cv2.subtract(outer, dilated)
        ring_pixels = crop[ring > 127]
        if len(ring_pixels) < 12:
            ring_pixels = np.concatenate(
                [crop[0, :], crop[-1, :], crop[:, 0], crop[:, -1]], axis=0
            )

        bg_std = float(np.mean(np.std(ring_pixels.astype(np.float32), axis=0)))
        # Use bright 75th percentile on bright bubbles (avoids stray dark tips tinting white gray)
        # and dark 25th percentile on dark/inverted bubbles (avoids white anti-aliased edges smudging black gray)
        ring_med = np.median(ring_pixels, axis=0)
        ring_luma = float(np.mean(ring_med))
        if ring_luma > 175:
            bg_color = np.percentile(ring_pixels, 75, axis=0).astype(np.uint8)
        elif ring_luma < 95:
            bg_color = np.percentile(ring_pixels, 25, axis=0).astype(np.uint8)
        else:
            bg_color = ring_med.astype(np.uint8)

        use_fast_fill = (mode == "fill") or (
            mode == "auto" and (bg_std < 26.0 or ring_luma > 225.0 or ring_luma < 55.0)
        )

        if use_fast_fill:
            filled = crop.copy()
            filled[dilated > 127] = bg_color
            # Gentle 1px feather to blend smoothly into anti-aliased bubble tones
            alpha = cv2.GaussianBlur(dilated.astype(np.float32) / 255.0, (3, 3), 0)[..., None]
            blended = (filled.astype(np.float32) * alpha + crop.astype(np.float32) * (1.0 - alpha))
            out[y1:y2, x1:x2] = np.clip(blended, 0, 255).astype(np.uint8)
            return out

        # Try neural LaMa ONNX on a padded crop around the region
        lama = self._ensure_lama() if mode in ("auto", "lama") else None
        if lama is not None:
            try:
                return self._inpaint_lama_crop(out, x1, y1, x2, y2, dilated, lama)
            except Exception as exc:
                print(f"[Inpainter] LaMa ONNX fallback to OpenCV Telea: {exc}")

        # OpenCV Telea fallback on padded crop
        pad = 24
        px1, py1 = max(0, x1 - pad), max(0, y1 - pad)
        px2, py2 = min(img_w, x2 + pad), min(img_h, y2 + pad)
        full_crop = out[py1:py2, px1:px2]
        full_mask = np.zeros((py2 - py1, px2 - px1), dtype=np.uint8)
        full_mask[y1 - py1 : y2 - py1, x1 - px1 : x2 - px1] = dilated
        inpainted = cv2.inpaint(full_crop, full_mask, inpaintRadius=5, flags=cv2.INPAINT_TELEA)
        out[py1:py2, px1:px2] = inpainted
        return out

    def _inpaint_lama_crop(
        self,
        image_bgr: np.ndarray,
        x1: int,
        y1: int,
        x2: int,
        y2: int,
        dilated_mask: np.ndarray,
        session,
    ) -> np.ndarray:
        img_h, img_w = image_bgr.shape[:2]
        bw, bh = x2 - x1, y2 - y1
        margin = max(48, int(max(bw, bh) * 0.45))

        cx = (x1 + x2) // 2
        cy = (y1 + y2) // 2
        half = max(bw, bh) // 2 + margin

        px1 = max(0, cx - half)
        py1 = max(0, cy - half)
        px2 = min(img_w, cx + half)
        py2 = min(img_h, cy + half)

        crop_bgr = image_bgr[py1:py2, px1:px2]
        crop_rgb = cv2.cvtColor(crop_bgr, cv2.COLOR_BGR2RGB)
        ch, cw = crop_rgb.shape[:2]

        full_mask = np.zeros((ch, cw), dtype=np.uint8)
        full_mask[y1 - py1 : y2 - py1, x1 - px1 : x2 - px1] = dilated_mask

        img_512 = cv2.resize(crop_rgb, (512, 512), interpolation=cv2.INTER_AREA)
        mask_512 = cv2.resize(full_mask, (512, 512), interpolation=cv2.INTER_NEAREST)

        img_tensor = np.transpose(img_512.astype(np.float32) / 255.0, (2, 0, 1))[None, ...]
        mask_tensor = (mask_512.astype(np.float32) > 127.0).astype(np.float32)[None, None, ...]

        inputs = session.get_inputs()
        feed = {
            inputs[0].name: img_tensor,
            inputs[1].name: mask_tensor,
        }
        pred = session.run(None, feed)[0]
        pred = np.squeeze(pred)
        if pred.ndim == 3 and pred.shape[0] == 3:
            pred = np.transpose(pred, (1, 2, 0))
        if float(pred.max()) <= 1.5:
            pred = pred * 255.0
        pred_rgb = np.clip(pred, 0, 255).astype(np.uint8)
        pred_bgr = cv2.cvtColor(cv2.resize(pred_rgb, (cw, ch), interpolation=cv2.INTER_CUBIC), cv2.COLOR_RGB2BGR)

        # Feather blend ONLY inside the text mask so surrounding artwork stays 100% original
        alpha = cv2.GaussianBlur(full_mask.astype(np.float32) / 255.0, (5, 5), 0)[..., None]
        blended = pred_bgr.astype(np.float32) * alpha + crop_bgr.astype(np.float32) * (1.0 - alpha)
        image_bgr[py1:py2, px1:px2] = np.clip(blended, 0, 255).astype(np.uint8)
        return image_bgr


def restore_region_from_original(
    original_path: Path,
    cleaned_path: Path,
    box: BoundingBox,
    mask_path: Optional[Path] = None,
) -> None:
    """Restore original pixels inside a deleted/false-positive region cleanly."""
    if not original_path.exists() or not cleaned_path.exists():
        return
    orig = cv2.imread(str(original_path), cv2.IMREAD_COLOR)
    cleaned = cv2.imread(str(cleaned_path), cv2.IMREAD_COLOR)
    if orig is None or cleaned is None or orig.shape != cleaned.shape:
        return

    h, w = orig.shape[:2]
    x1 = max(0, int(round(box.x)) - 6)
    y1 = max(0, int(round(box.y)) - 6)
    x2 = min(w, int(round(box.x + box.w)) + 6)
    y2 = min(h, int(round(box.y + box.h)) + 6)
    if x2 <= x1 or y2 <= y1:
        return

    if mask_path and mask_path.exists():
        mask = cv2.imread(str(mask_path), cv2.IMREAD_GRAYSCALE)
        if mask is not None and mask.shape[:2] == (y2 - y1, x2 - x1):
            kernel = cv2.getStructuringElement(cv2.MORPH_ELLIPSE, (9, 9))
            dilated = cv2.dilate(mask, kernel, iterations=2)
            alpha = cv2.GaussianBlur(dilated.astype(np.float32) / 255.0, (5, 5), 0)[..., None]
            patch = (
                orig[y1:y2, x1:x2].astype(np.float32) * alpha
                + cleaned[y1:y2, x1:x2].astype(np.float32) * (1.0 - alpha)
            )
            cleaned[y1:y2, x1:x2] = np.clip(patch, 0, 255).astype(np.uint8)
            cv2.imwrite(str(cleaned_path), cleaned, FAST_PNG_PARAMS)
            return

    cleaned[y1:y2, x1:x2] = orig[y1:y2, x1:x2]
    cv2.imwrite(str(cleaned_path), cleaned, FAST_PNG_PARAMS)


def apply_manual_cleanup(
    orig_bgr: np.ndarray,
    cleaned_bgr: np.ndarray,
    shape: str = "brush",
    mode: str = "white",
    points: Optional[list[tuple[float, float]]] = None,
    radius: float = 20.0,
    box: Optional[BoundingBox] = None,
    inpainter: Optional[HybridInpainter] = None,
) -> np.ndarray:
    """
    Apply a precision manual cleanup edit (freehand brush stroke or tight rectangle)
    directly onto the cleaned manga layer:
      - `white`:   crisp pure white fill (#FFFFFF), ideal inside white speech bubbles
      - `sample`:  auto-matches surrounding bubble/paper/black background tone
      - `inpaint`: local LaMa / OpenCV Telea texture fill for hair, gradients & screentones
      - `restore`: paints exact original uncleaned artwork pixels back in
    Operates strictly on a tight padded local crop around the edit for <50ms speed even on 4K scans.
    """
    out = cleaned_bgr.copy()
    h, w = out.shape[:2]

    pts = points or []
    r = max(2, min(260, int(round(radius))))

    if shape == "rect":
        if box is None:
            return out
        x1 = max(0, min(w - 1, int(round(box.x))))
        y1 = max(0, min(h - 1, int(round(box.y))))
        x2 = max(x1 + 1, min(w, int(round(box.x + box.w))))
        y2 = max(y1 + 1, min(h, int(round(box.y + box.h))))
        margin = max(24, min(64, int(max(x2 - x1, y2 - y1) * 0.25)))
    else:
        if not pts:
            return out
        xs = [p[0] for p in pts]
        ys = [p[1] for p in pts]
        x1 = max(0, min(w - 1, int(round(min(xs) - r - 2))))
        y1 = max(0, min(h - 1, int(round(min(ys) - r - 2))))
        x2 = max(x1 + 1, min(w, int(round(max(xs) + r + 2))))
        y2 = max(y1 + 1, min(h, int(round(max(ys) + r + 2))))
        margin = max(24, min(64, r * 2))

    px1 = max(0, x1 - margin)
    py1 = max(0, y1 - margin)
    px2 = min(w, x2 + margin)
    py2 = min(h, y2 + margin)
    cw, ch = px2 - px1, py2 - py1
    if cw < 2 or ch < 2:
        return out

    mask = np.zeros((ch, cw), dtype=np.uint8)
    if shape == "rect":
        mask[y1 - py1 : y2 - py1, x1 - px1 : x2 - px1] = 255
    else:
        int_pts = [
            (
                max(0, min(cw - 1, int(round(px - px1)))),
                max(0, min(ch - 1, int(round(py - py1)))),
            )
            for px, py in pts
        ]
        if len(int_pts) == 1:
            cv2.circle(mask, int_pts[0], r, 255, -1, lineType=cv2.LINE_AA)
        else:
            for a, b in zip(int_pts, int_pts[1:]):
                cv2.line(mask, a, b, 255, thickness=max(2, r * 2), lineType=cv2.LINE_AA)
            for pt in int_pts:
                cv2.circle(mask, pt, r, 255, -1, lineType=cv2.LINE_AA)

    if np.count_nonzero(mask) == 0:
        return out

    crop_clean = out[py1:py2, px1:px2]

    if mode == "restore":
        if orig_bgr is None or orig_bgr.shape != out.shape:
            return out
        crop_orig = orig_bgr[py1:py2, px1:px2]
        if shape == "rect":
            crop_clean[mask > 127] = crop_orig[mask > 127]
            out[py1:py2, px1:px2] = crop_clean
        else:
            alpha = cv2.GaussianBlur(mask.astype(np.float32) / 255.0, (3, 3), 0)[..., None]
            blended = crop_orig.astype(np.float32) * alpha + crop_clean.astype(np.float32) * (1.0 - alpha)
            out[py1:py2, px1:px2] = np.clip(blended, 0, 255).astype(np.uint8)
        return out

    if mode == "white":
        if shape == "rect":
            crop_clean[mask > 127] = (255, 255, 255)
            out[py1:py2, px1:px2] = crop_clean
        else:
            alpha = cv2.GaussianBlur(mask.astype(np.float32) / 255.0, (3, 3), 0)[..., None]
            blended = 255.0 * alpha + crop_clean.astype(np.float32) * (1.0 - alpha)
            out[py1:py2, px1:px2] = np.clip(blended, 0, 255).astype(np.uint8)
        return out

    if mode == "sample":
        bin_mask = (mask > 127).astype(np.uint8) * 255
        ring_k = cv2.getStructuringElement(cv2.MORPH_ELLIPSE, (9, 9))
        ring = cv2.subtract(cv2.dilate(bin_mask, ring_k, iterations=2), bin_mask)
        ring_px = crop_clean[ring > 127]
        if len(ring_px) < 8:
            ring_px = np.concatenate(
                [crop_clean[0, :], crop_clean[-1, :], crop_clean[:, 0], crop_clean[:, -1]], axis=0
            )
        ring_med = np.median(ring_px, axis=0)
        if float(np.mean(ring_med)) > 180.0:
            fill_col = np.percentile(ring_px, 75, axis=0).astype(np.float32)
        else:
            fill_col = ring_med.astype(np.float32)
        if shape == "rect":
            crop_clean[mask > 127] = np.clip(fill_col, 0, 255).astype(np.uint8)
            out[py1:py2, px1:px2] = crop_clean
        else:
            alpha = cv2.GaussianBlur(mask.astype(np.float32) / 255.0, (3, 3), 0)[..., None]
            blended = fill_col[None, None, :] * alpha + crop_clean.astype(np.float32) * (1.0 - alpha)
            out[py1:py2, px1:px2] = np.clip(blended, 0, 255).astype(np.uint8)
        return out

    # mode == "inpaint": neural LaMa (if installed) or OpenCV Telea strictly on local crop
    bin_mask = (mask > 127).astype(np.uint8) * 255
    if inpainter is not None:
        lama = inpainter._ensure_lama()
        if lama is not None:
            try:
                sub_mask = bin_mask[y1 - py1 : y2 - py1, x1 - px1 : x2 - px1]
                return inpainter._inpaint_lama_crop(out, x1, y1, x2, y2, sub_mask, lama)
            except Exception as exc:
                print(f"[ManualCleanup] LaMa fallback to Telea: {exc}")

    inpaint_r = max(3, min(11, int(round(max(3.0, min(r, 12) * 0.6)))))
    inpainted = cv2.inpaint(crop_clean, bin_mask, inpaintRadius=inpaint_r, flags=cv2.INPAINT_TELEA)
    if shape == "rect":
        crop_clean[bin_mask > 127] = inpainted[bin_mask > 127]
        out[py1:py2, px1:px2] = crop_clean
    else:
        alpha = cv2.GaussianBlur(mask.astype(np.float32) / 255.0, (3, 3), 0)[..., None]
        blended = inpainted.astype(np.float32) * alpha + crop_clean.astype(np.float32) * (1.0 - alpha)
        out[py1:py2, px1:px2] = np.clip(blended, 0, 255).astype(np.uint8)
    return out
