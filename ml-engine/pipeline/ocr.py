from __future__ import annotations

import os
import re
import tempfile
import threading
from typing import Optional
import cv2
import httpx
import numpy as np

from core.interfaces import BaseOCR, OCRResult
from core.model_manager import MODEL_SPECS, model_manager

try:
    from rapidocr_onnxruntime import RapidOCR
except Exception:  # pragma: no cover
    RapidOCR = None  # type: ignore


def clean_english_ocr_text(lines: list[str]) -> str:
    """Join manga bubble lines, fixing split hyphenation and excessive spacing."""
    joined = ""
    for raw in lines:
        part = raw.strip()
        if not part:
            continue
        if not joined:
            joined = part
        elif joined.endswith("-") and not joined.endswith("--"):
            joined = joined[:-1] + part
        else:
            joined = f"{joined} {part}"
    joined = re.sub(r"\s+", " ", joined).strip()
    # Fix common OCR punctuation spacing artifacts
    joined = re.sub(r"\s+([?!.,;:])", r"\1", joined)
    return joined


def clean_ocr_text(lines: list[str], source_lang: str = "en") -> str:
    """Join manga bubble lines using spacing rules appropriate for the source script."""
    if source_lang in ("ja", "zh-Hans", "zh-Hant"):
        cleaned = [raw.strip() for raw in lines if raw and raw.strip()]
        return re.sub(r"[ \t]+", "", "".join(cleaned)).strip()
    if source_lang == "my":
        cleaned = [raw.strip() for raw in lines if raw and raw.strip()]
        return re.sub(r"\s+", " ", " ".join(cleaned)).strip()
    return clean_english_ocr_text(lines)


class RapidOCREngine(BaseOCR):
    def __init__(self) -> None:
        # Cache RapidOCR instances per OCR mode ("en", "ja", "zh")
        self._engines: dict[str, tuple[object, Optional[str]]] = {}
        self._auto_fetch_attempted: bool = False
        self._lock = threading.RLock()

    def _ensure_english_rec_model(self) -> Optional[str]:
        """Return installed English PP-OCRv3 ONNX path, auto-caching the 8.6 MB model once if online."""
        existing = model_manager.get_model_path("rapidocr_en_rec")
        if existing is not None:
            return str(existing)
        if self._auto_fetch_attempted:
            return None
        self._auto_fetch_attempted = True

        spec = MODEL_SPECS.get("rapidocr_en_rec")
        if not spec or not spec.url:
            return None
        target = model_manager.models_dir / spec.filename
        try:
            model_manager.models_dir.mkdir(parents=True, exist_ok=True)
            with httpx.Client(follow_redirects=True, timeout=15.0) as client:
                resp = client.get(spec.url)
                resp.raise_for_status()
                if len(resp.content) < 1024 * 1024:
                    return None
                fd, tmp = tempfile.mkstemp(dir=str(model_manager.models_dir), suffix=".onnx")
                os.close(fd)
                try:
                    with open(tmp, "wb") as fp:
                        fp.write(resp.content)
                    os.replace(tmp, target)
                except Exception:
                    if os.path.exists(tmp):
                        os.unlink(tmp)
                    raise
            return str(target)
        except Exception as exc:
            print(f"[OCR] Using bundled fallback model (English rec model unavailable offline: {exc})")
            return None

    def _get_engine(self, source_lang: str = "en"):
        if RapidOCR is None:
            raise RuntimeError("rapidocr-onnxruntime is not installed")
        mode = (
            "en"
            if source_lang == "en"
            else "ja"
            if source_lang == "ja"
            else "zh"
        )
        with self._lock:
            rec_path: Optional[str] = None
            if mode == "en":
                rec_path = self._ensure_english_rec_model()
            elif mode == "ja":
                ja_path = model_manager.get_model_path("rapidocr_ja_rec")
                rec_path = str(ja_path) if ja_path is not None else None

            cached = self._engines.get(mode)
            if cached is None or cached[1] != rec_path:
                # Disable 180° angle classifier (`use_cls=False`) so short uppercase words
                # never flip upside-down. Use det_limit_side_len=1280 and det_box_thresh=0.42
                # so tiny 2-3 letter bubbles aren't dropped before OCR.
                if rec_path:
                    engine = RapidOCR(
                        use_cls=False,
                        rec_model_path=rec_path,
                        det_limit_side_len=1280,
                        det_box_thresh=0.42,
                    )
                else:
                    engine = RapidOCR(
                        use_cls=False,
                        det_limit_side_len=1280,
                        det_box_thresh=0.42,
                    )
                self._engines[mode] = (engine, rec_path)
            return self._engines[mode][0]

    def detect_full_page_lines(
        self,
        image_bgr: np.ndarray,
        max_dim: int = 2048,
        source_lang: str = "en",
    ) -> list[tuple[int, int, int, int, float, str]]:
        """
        Run RapidOCR on a full page (downscaled to <=max_dim for 4x-5x speed on 4K scans)
        and map every detected text line box straight back to full native resolution.
        """
        engine = self._get_engine(source_lang)
        orig_h, orig_w = image_bgr.shape[:2]
        longest = max(orig_h, orig_w)
        if max_dim > 0 and longest > max_dim:
            scale = float(max_dim) / float(longest)
            det_img = cv2.resize(
                image_bgr,
                (max(1, int(round(orig_w * scale))), max(1, int(round(orig_h * scale)))),
                interpolation=cv2.INTER_AREA,
            )
        else:
            scale = 1.0
            det_img = image_bgr

        with self._lock:
            result, _ = engine(det_img, use_cls=False)
        boxes: list[tuple[int, int, int, int, float, str]] = []
        if not result:
            return boxes
        inv_scale = 1.0 / scale
        for item in result:
            poly, text, score = item[0], str(item[1]).strip(), float(item[2])
            if not text:
                continue
            xs = [p[0] * inv_scale for p in poly]
            ys = [p[1] * inv_scale for p in poly]
            x1 = max(0, min(orig_w, int(round(min(xs)))))
            y1 = max(0, min(orig_h, int(round(min(ys)))))
            x2 = max(x1 + 1, min(orig_w, int(round(max(xs)))))
            y2 = max(y1 + 1, min(orig_h, int(round(max(ys)))))
            boxes.append((x1, y1, x2, y2, score, text))
        return boxes

    def recognize(self, crop_bgr: np.ndarray, source_lang: str = "en") -> OCRResult:
        if crop_bgr is None or crop_bgr.size == 0:
            return OCRResult(text="", confidence=0.0)

        engine = self._get_engine(source_lang)
        h, w = crop_bgr.shape[:2]

        # Pad around bubble crop so RapidOCR detector never clips boundary glyphs
        pad = max(12, int(min(h, w) * 0.12))
        border_val = [int(np.median(crop_bgr[:, :, c])) for c in range(3)]
        padded = cv2.copyMakeBorder(
            crop_bgr, pad, pad, pad, pad, cv2.BORDER_CONSTANT, value=border_val
        )

        # Scale crop into PaddleOCR's sweet spot (upscale tiny crops, downscale giant 4K crops)
        ph, pw = padded.shape[:2]
        if min(ph, pw) < 96:
            scale = min(2.5, 96.0 / max(1, min(ph, pw)))
            padded = cv2.resize(
                padded,
                (int(pw * scale), int(ph * scale)),
                interpolation=cv2.INTER_CUBIC,
            )
        elif max(ph, pw) > 720:
            scale = 720.0 / float(max(ph, pw))
            padded = cv2.resize(
                padded,
                (max(1, int(round(pw * scale))), max(1, int(round(ph * scale)))),
                interpolation=cv2.INTER_AREA,
            )

        with self._lock:
            result, _ = engine(padded, use_cls=False)
        if not result:
            return OCRResult(text="", confidence=0.0)

        # Sort lines top-to-bottom, then left-to-right within each line
        entries: list[tuple[float, float, str, float]] = []
        for item in result:
            poly, text, score = item[0], str(item[1]).strip(), float(item[2])
            if not text:
                continue
            cy = sum(p[1] for p in poly) / len(poly)
            cx = sum(p[0] for p in poly) / len(poly)
            entries.append((cy, cx, text, score))

        if not entries:
            return OCRResult(text="", confidence=0.0)

        # Row-tolerant sorting so slightly angled lines stay in reading order
        line_bucket = max(14.0, padded.shape[0] * 0.08)
        entries.sort(key=lambda e: (round(e[0] / line_bucket), e[1]))

        lines = [e[2] for e in entries]
        avg_conf = sum(e[3] for e in entries) / len(entries)
        return OCRResult(
            text=clean_ocr_text(lines, source_lang=source_lang),
            confidence=round(avg_conf, 4),
        )

    def recognize_line(self, crop_bgr: np.ndarray, source_lang: str = "en") -> OCRResult:
        """
        Fast rec-only OCR (~10-15ms) for an already-cropped single horizontal text line
        (skips DBNet detection to avoid 1.5s+ overhead and out-of-order sub-word splits).
        """
        if (
            crop_bgr is None
            or crop_bgr.size == 0
            or crop_bgr.shape[0] < 4
            or crop_bgr.shape[1] < 4
        ):
            return OCRResult(text="", confidence=0.0)

        engine = self._get_engine(source_lang)
        try:
            with self._lock:
                result, _ = engine(crop_bgr, use_det=False, use_cls=False, use_rec=True)
        except Exception:
            return OCRResult(text="", confidence=0.0)
        if not result:
            return OCRResult(text="", confidence=0.0)

        lines: list[str] = []
        scores: list[float] = []
        for item in result:
            if not item:
                continue
            if len(item) == 2:
                text, score = str(item[0]).strip(), float(item[1])
            elif len(item) >= 3:
                text, score = str(item[1]).strip(), float(item[2])
            else:
                continue
            if text:
                lines.append(text)
                scores.append(score)

        if not lines:
            return OCRResult(text="", confidence=0.0)
        avg_conf = sum(scores) / len(scores)
        return OCRResult(
            text=clean_ocr_text(lines, source_lang=source_lang),
            confidence=round(avg_conf, 4),
        )

    def recognize_rotated(
        self, crop_bgr: np.ndarray, source_lang: str = "en"
    ) -> tuple[OCRResult, float]:
        """
        Read a 90°-rotated vertical strip by testing both upright orientations:
          - rotate 90° CCW -> recovers text written rotated +90° clockwise (top faces right)
          - rotate 90° CW  -> recovers text written rotated -90° counter-clockwise (top faces left)
        Returns (best_ocr_result, canvas_rotation_degrees).
        """
        ccw = cv2.rotate(crop_bgr, cv2.ROTATE_90_COUNTERCLOCKWISE)
        res_cw_text = self.recognize(ccw, source_lang=source_lang)  # original text was +90° CW

        # Early-exit when the first upright pass already finds crisp text, skipping the 2nd full OCR pass (~2x faster)
        if source_lang in ("ja", "zh-Hans", "zh-Hant"):
            cjk_count = len(re.findall(r"[\u3040-\u30ff\u3400-\u9fff]", res_cw_text.text))
            if res_cw_text.confidence >= 0.85 and cjk_count >= 3:
                return res_cw_text, 90.0
        else:
            eng_words = re.findall(r"[A-Za-z]{2,}", res_cw_text.text)
            if res_cw_text.confidence >= 0.85 and len(eng_words) >= 2:
                return res_cw_text, 90.0

        cw = cv2.rotate(crop_bgr, cv2.ROTATE_90_CLOCKWISE)
        res_ccw_text = self.recognize(cw, source_lang=source_lang)  # original text was -90° CCW

        def score(r: OCRResult) -> float:
            if source_lang in ("ja", "zh-Hans", "zh-Hant"):
                cjk_chars = len(re.findall(r"[\u3040-\u30ff\u3400-\u9fff]", r.text))
                return r.confidence * (cjk_chars + len(r.text.strip()) * 0.5)
            # Prefer real English words with spaces and high OCR confidence
            words = re.findall(r"[A-Za-z]{2,}", r.text)
            letters = sum(len(w) for w in words)
            return r.confidence * (letters + len(words) * 2.5)

        if score(res_cw_text) >= score(res_ccw_text):
            return res_cw_text, 90.0
        return res_ccw_text, -90.0
