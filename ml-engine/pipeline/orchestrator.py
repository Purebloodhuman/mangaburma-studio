from __future__ import annotations

import asyncio
from collections import OrderedDict
from concurrent.futures import ThreadPoolExecutor
import copy
import json
import os
import tempfile
import threading
import uuid
from dataclasses import dataclass, field
from pathlib import Path
from typing import Any, AsyncGenerator, Optional
import cv2
import numpy as np

from core.config import atomic_replace
from core.glossaries import glossary_store, merge_glossaries
from core.interfaces import OCRResult, TranslationItem
from core.projects import project_store
from core.schemas import (
    BoundingBox,
    DetectionScope,
    GlossaryEntry,
    PageRecord,
    ProjectData,
    TextRegion,
    TextStyle,
    TranslateJobRequest,
    TranslatorConfig,
)
from llm.base import normalize_myanmar_unicode
from llm.registry import get_translator
from llm.retry import sleep_cancellable
from pipeline.detector import ComicTextDetectorONNX, _estimate_ink_mask_in_crop, sort_reading_order
from pipeline.inpainter import (
    FAST_PNG_PARAMS,
    HybridInpainter,
    apply_manual_cleanup,
    restore_region_from_original,
)
from pipeline.ocr import RapidOCREngine


MAX_CLI_BATCH_BUBBLES = 26


def can_append_to_cli_batch(
    current_pages: list[PageRecord],
    next_page: PageRecord,
    max_pages: int,
    page_context_mode: str,
    source_lang: str,
    max_bubbles: int = MAX_CLI_BATCH_BUBBLES,
) -> bool:
    """
    Decide whether `next_page` can safely share a multi-page CLI translation call
    with `current_pages` without exceeding the bubble cap or mixing image-inspection pages.
    """
    if len(current_pages) >= max_pages:
        return False
    if not current_pages:
        return True

    def _bubble_count(pg: PageRecord) -> int:
        if source_lang == "my":
            return sum(1 for r in pg.regions if not r.deleted)
        return sum(1 for r in pg.regions if not r.deleted and r.englishText.strip())

    cur_bubbles = sum(_bubble_count(p) for p in current_pages)
    next_bubbles = _bubble_count(next_page)
    if cur_bubbles + next_bubbles > max_bubbles:
        return False

    cur_needs_img = any(
        PipelineOrchestrator._should_attach_page_image(p.regions, page_context_mode, source_lang)
        for p in current_pages
    )
    next_needs_img = PipelineOrchestrator._should_attach_page_image(
        next_page.regions, page_context_mode, source_lang
    )
    if cur_needs_img or next_needs_img:
        return False
    return True


def expand_box_to_bubble_interior(
    cleaned_bgr: np.ndarray,
    box: BoundingBox,
    other_boxes: list[BoundingBox],
) -> BoundingBox:
    """
    Gently expand a tight OCR text box to fill the enclosed uniform interior of its
    speech bubble (white or dark) without crossing the black bubble border or
    overlapping neighboring text boxes. Prevents tiny Burmese text inside huge bubbles.
    """
    img_h, img_w = cleaned_bgr.shape[:2]
    x1 = max(0, int(round(box.x)))
    y1 = max(0, int(round(box.y)))
    x2 = min(img_w, int(round(box.x + box.w)))
    y2 = min(img_h, int(round(box.y + box.h)))
    bw = x2 - x1
    bh = y2 - y1
    if bw < 16 or bh < 16:
        return box

    gray = cv2.cvtColor(cleaned_bgr[y1:y2, x1:x2], cv2.COLOR_BGR2GRAY)
    interior_med = float(np.median(gray))
    interior_std = float(np.std(gray))
    # Only expand inside clean uniform white (>210) or dark/inverted (<75) speech bubbles
    is_white_bubble = interior_med >= 210.0 and interior_std <= 26.0
    is_dark_bubble = interior_med <= 75.0 and interior_std <= 26.0
    if not (is_white_bubble or is_dark_bubble):
        return box

    # Search window large enough to reach the actual enclosing bubble border, yet bounded for speed
    max_pad_x = int(min(max(bw * 1.4, 90), img_w * 0.24))
    max_pad_y = int(min(max(bh * 1.4, 80), img_h * 0.22))
    wx1 = max(0, x1 - max_pad_x)
    wy1 = max(0, y1 - max_pad_y)
    wx2 = min(img_w, x2 + max_pad_x)
    wy2 = min(img_h, y2 + max_pad_y)
    win_gray = cv2.cvtColor(cleaned_bgr[wy1:wy2, wx1:wx2], cv2.COLOR_BGR2GRAY)
    wh, ww = win_gray.shape[:2]

    if is_white_bubble:
        interior_mask = (win_gray >= max(185, int(interior_med - 28))).astype(np.uint8)
    else:
        interior_mask = (win_gray <= min(95, int(interior_med + 28))).astype(np.uint8)

    # Mask out neighboring boxes (+8px margin) so expansion never collides with another bubble
    gap = 8
    for nb in other_boxes:
        nx1 = max(0, int(round(nb.x - gap)) - wx1)
        ny1 = max(0, int(round(nb.y - gap)) - wy1)
        nx2 = min(ww, int(round(nb.x + nb.w + gap)) - wx1)
        ny2 = min(wh, int(round(nb.y + nb.h + gap)) - wy1)
        if nx2 > nx1 and ny2 > ny1:
            interior_mask[ny1:ny2, nx1:nx2] = 0

    # Ensure seed center inside original box is connected
    sx = max(0, min(ww - 1, (x1 + x2) // 2 - wx1))
    sy = max(0, min(wh - 1, (y1 + y2) // 2 - wy1))
    if interior_mask[sy, sx] == 0:
        return box

    num_labels, labels = cv2.connectedComponents(interior_mask, connectivity=4)
    seed_label = int(labels[sy, sx])
    if seed_label <= 0:
        return box
    comp = labels == seed_label

    # Abort if the component leaks to all 4 search-window edges (open page background, not an enclosed bubble!)
    touches_top = bool(comp[0, :].any())
    touches_bot = bool(comp[-1, :].any())
    touches_left = bool(comp[:, 0].any())
    touches_right = bool(comp[:, -1].any())
    if touches_top and touches_bot and touches_left and touches_right:
        return box

    # Measure safe inscribed oval chords across the middle 50% band (avoids clipping curved corners)
    ys, xs = np.where(comp)
    if len(xs) < 20:
        return box
    cy1, cy2 = int(ys.min()), int(ys.max())
    cx1, cx2 = int(xs.min()), int(xs.max())
    ch = cy2 - cy1 + 1
    cw = cx2 - cx1 + 1
    if cw <= bw and ch <= bh:
        return box

    band_y1 = cy1 + int(ch * 0.22)
    band_y2 = max(band_y1 + 1, cy2 - int(ch * 0.22))
    band_cols = [np.where(comp[row])[0] for row in range(band_y1, band_y2 + 1)]
    band_cols = [c for c in band_cols if len(c) > 0]
    if not band_cols:
        return box

    safe_lx = int(np.percentile([c[0] for c in band_cols], 75))
    safe_rx = int(np.percentile([c[-1] for c in band_cols], 25))

    band_x1 = cx1 + int(cw * 0.22)
    band_x2 = max(band_x1 + 1, cx2 - int(cw * 0.22))
    band_rows = [np.where(comp[:, col])[0] for col in range(band_x1, band_x2 + 1)]
    band_rows = [r for r in band_rows if len(r) > 0]
    if not band_rows:
        return box

    safe_ty = int(np.percentile([r[0] for r in band_rows], 75))
    safe_by = int(np.percentile([r[-1] for r in band_rows], 25))

    # Inset slightly from the bubble wall so Burmese glyphs never touch the black outline
    inset_x = max(4, int(round((safe_rx - safe_lx) * 0.04)))
    inset_y = max(4, int(round((safe_by - safe_ty) * 0.04)))

    new_x1 = min(x1, wx1 + safe_lx + inset_x)
    new_x2 = max(x2, wx1 + safe_rx - inset_x)
    new_y1 = min(y1, wy1 + safe_ty + inset_y)
    new_y2 = max(y2, wy1 + safe_by - inset_y)

    # Cap maximum growth to 1.6x width / 1.45x height so boxes remain balanced & natural
    new_x1 = max(x1 - int(bw * 0.3), new_x1)
    new_x2 = min(x2 + int(bw * 0.3), new_x2)
    new_y1 = max(y1 - int(bh * 0.22), new_y1)
    new_y2 = min(y2 + int(bh * 0.22), new_y2)

    final_w = max(bw, new_x2 - new_x1)
    final_h = max(bh, new_y2 - new_y1)
    return BoundingBox(
        x=float(max(0, new_x1)),
        y=float(max(0, new_y1)),
        w=float(min(img_w - max(0, new_x1), final_w)),
        h=float(min(img_h - max(0, new_y1), final_h)),
    )


@dataclass
class TranslationJob:
    id: str
    project_id: str
    status: str = "running"  # running | done | error | cancelled
    events: list[dict[str, Any]] = field(default_factory=list)
    subscribers: list[asyncio.Event] = field(default_factory=list)
    cancel_event: asyncio.Event = field(default_factory=asyncio.Event)
    cancelled_emitted: bool = False

    def emit(self, event: dict[str, Any]) -> None:
        self.events.append(event)
        for wake in list(self.subscribers):
            wake.set()


def _write_png_atomic(path: Path, data: np.ndarray | bytes) -> None:
    path.parent.mkdir(parents=True, exist_ok=True)
    if isinstance(data, np.ndarray):
        ok, buf = cv2.imencode(".png", data, FAST_PNG_PARAMS)
        if not ok:
            raise RuntimeError(f"Failed to encode PNG: {path.name}")
        raw = buf.tobytes()
    else:
        raw = data
    fd, tmp = tempfile.mkstemp(dir=str(path.parent), suffix=".png.tmp")
    try:
        with os.fdopen(fd, "wb") as fp:
            fp.write(raw)
        atomic_replace(tmp, path)
    except Exception:
        if os.path.exists(tmp):
            try:
                os.unlink(tmp)
            except OSError:
                pass
        raise


class PipelineOrchestrator:
    def __init__(self) -> None:
        self._detector = ComicTextDetectorONNX()
        self._ocr = RapidOCREngine()
        self._inpainter = HybridInpainter()
        self._jobs: dict[str, TranslationJob] = {}
        self._tasks: dict[str, asyncio.Task[None]] = {}
        # Per-(project_id, page_id) undo/redo stacks of cleaned PNG snapshots (up to 20 steps, LRU 8 pages)
        self._max_undo_pages = 8
        self._cleanup_undo: OrderedDict[tuple[str, str], list[bytes]] = OrderedDict()
        self._cleanup_redo: dict[tuple[str, str], list[bytes]] = {}
        # 2-page LRU RAM pixel cache so consecutive Clean Up brush strokes skip 2x 4K PNG disk decodes
        self._pixel_cache: OrderedDict[tuple[str, str], dict[str, Any]] = OrderedDict()
        self._cache_lock = threading.RLock()

    def clear_page_caches(self, project_id: str, page_id: str) -> None:
        key = (project_id, page_id)
        with self._cache_lock:
            self._pixel_cache.pop(key, None)
            self._cleanup_undo.pop(key, None)
            self._cleanup_redo.pop(key, None)

    def clear_project_caches(self, project_id: str) -> None:
        with self._cache_lock:
            for k in [k for k in self._pixel_cache.keys() if k[0] == project_id]:
                self._pixel_cache.pop(k, None)
            for k in [k for k in self._cleanup_undo.keys() if k[0] == project_id]:
                self._cleanup_undo.pop(k, None)
            for k in [k for k in self._cleanup_redo.keys() if k[0] == project_id]:
                self._cleanup_redo.pop(k, None)

    def _invalidate_pixel_cache(self, project_id: str, page_id: str) -> None:
        with self._cache_lock:
            self._pixel_cache.pop((project_id, page_id), None)

    def _file_sig(self, path: Path) -> tuple[int, int]:
        if not path.exists():
            return (0, 0)
        st = path.stat()
        return (st.st_mtime_ns, st.st_size)

    def _load_page_pixels(
        self,
        project_id: str,
        page_id: str,
        orig_path: Path,
        cleaned_path: Path,
    ) -> tuple[np.ndarray, np.ndarray]:
        key = (project_id, page_id)
        orig_sig = self._file_sig(orig_path)
        clean_sig = self._file_sig(cleaned_path)
        with self._cache_lock:
            entry = self._pixel_cache.get(key)
            if entry is not None and entry["orig_sig"] == orig_sig:
                self._pixel_cache.move_to_end(key)
                orig_bgr = entry["orig_bgr"]
                if cleaned_path.exists():
                    if entry["clean_sig"] == clean_sig and entry["cleaned_bgr"] is not None:
                        return orig_bgr, entry["cleaned_bgr"]
                    cleaned_bgr = cv2.imread(str(cleaned_path), cv2.IMREAD_COLOR)
                    if cleaned_bgr is None:
                        cleaned_bgr = orig_bgr.copy()
                    entry["cleaned_bgr"] = cleaned_bgr
                    entry["clean_sig"] = clean_sig
                    return orig_bgr, cleaned_bgr
                return orig_bgr, orig_bgr.copy()

        orig_bgr = cv2.imread(str(orig_path), cv2.IMREAD_COLOR)
        if orig_bgr is None:
            raise RuntimeError("Failed to load original page image")
        cleaned_bgr = (
            cv2.imread(str(cleaned_path), cv2.IMREAD_COLOR)
            if cleaned_path.exists()
            else orig_bgr.copy()
        )
        if cleaned_bgr is None:
            cleaned_bgr = orig_bgr.copy()
        with self._cache_lock:
            self._pixel_cache[key] = {
                "orig_bgr": orig_bgr,
                "orig_sig": orig_sig,
                "cleaned_bgr": cleaned_bgr,
                "clean_sig": clean_sig,
            }
            self._pixel_cache.move_to_end(key)
            while len(self._pixel_cache) > 2:
                self._pixel_cache.popitem(last=False)
        return orig_bgr, cleaned_bgr

    def _store_cleaned_pixels(
        self,
        project_id: str,
        page_id: str,
        orig_bgr: np.ndarray,
        orig_path: Path,
        cleaned_bgr: np.ndarray,
        cleaned_path: Path,
    ) -> None:
        key = (project_id, page_id)
        with self._cache_lock:
            self._pixel_cache[key] = {
                "orig_bgr": orig_bgr,
                "orig_sig": self._file_sig(orig_path),
                "cleaned_bgr": cleaned_bgr,
                "clean_sig": self._file_sig(cleaned_path),
            }
            self._pixel_cache.move_to_end(key)
            while len(self._pixel_cache) > 2:
                self._pixel_cache.popitem(last=False)

    def warmup(self) -> None:
        """Pre-warm RapidOCR ONNX sessions silently after sidecar startup to avoid Page 1 cold stall."""
        try:
            self._ocr._get_engine()
        except Exception as exc:
            print(f"[Warmup] RapidOCR pre-warm skipped: {exc}")

    def _set_force_cpu(self, force_cpu: bool) -> None:
        if self._detector.force_cpu != force_cpu:
            self._detector = ComicTextDetectorONNX(force_cpu=force_cpu)
        if self._inpainter.force_cpu != force_cpu:
            self._inpainter = HybridInpainter(force_cpu=force_cpu)

    def start_job(self, project_id: str, req: TranslateJobRequest) -> TranslationJob:
        if len(self._jobs) > 25:
            stale_ids = [
                jid
                for jid, j in self._jobs.items()
                if j.status in ("done", "error", "cancelled")
                and (jid not in self._tasks or self._tasks[jid].done())
            ]
            for jid in stale_ids:
                self._jobs.pop(jid, None)
                self._tasks.pop(jid, None)
        job_id = uuid.uuid4().hex[:12]
        job = TranslationJob(id=job_id, project_id=project_id)
        self._jobs[job_id] = job
        task = asyncio.create_task(self._run_job(job, req))
        self._tasks[job_id] = task
        return job

    def get_job(self, job_id: str) -> Optional[TranslationJob]:
        return self._jobs.get(job_id)

    def cancel_job(self, job_id: str) -> bool:
        job = self._jobs.get(job_id)
        if not job or job.status in ("done", "error", "cancelled"):
            return False
        job.cancel_event.set()
        task = self._tasks.get(job_id)
        if task is not None and not task.done():
            # Cancel the running asyncio task so active Cloud httpx requests abort immediately
            # instead of hanging up to 120s; _run_job's CancelledError handler will reset
            # "processing" pages, set job.status = "cancelled", and emit "cancelled" once.
            task.cancel()
        else:
            job.status = "cancelled"
            if not job.cancelled_emitted:
                job.cancelled_emitted = True
                job.emit({"type": "cancelled", "message": "Translation cancelled by user."})
        return True

    def _save_page_update(self, project_id: str, page: PageRecord) -> None:
        """Merge ONLY this page's pipeline fields into the latest project.json under lock
        so user edits on other pages or glossary are never overwritten during Translate All."""
        snapshot = page.model_copy(deep=True)

        def _apply(latest: ProjectData) -> None:
            target = next((p for p in latest.pages if p.id == snapshot.id), None)
            if target is None:
                return
            target.status = snapshot.status
            target.error = snapshot.error
            target.cleanedFile = snapshot.cleanedFile
            target.regions = snapshot.regions

        project_store.update_project(project_id, _apply)

    async def subscribe(self, job_id: str) -> AsyncGenerator[str, None]:
        job = self._jobs.get(job_id)
        if not job:
            yield f"data: {json.dumps({'type': 'error', 'message': 'Job not found'})}\n\n"
            return

        # Register wake event BEFORE replaying history so no event emitted mid-replay can be dropped
        wake = asyncio.Event()
        job.subscribers.append(wake)
        idx = 0
        try:
            while True:
                while idx < len(job.events):
                    ev = job.events[idx]
                    idx += 1
                    yield f"data: {json.dumps(ev, ensure_ascii=False)}\n\n"
                    if ev.get("type") in ("complete", "error", "cancelled"):
                        return
                if job.status in ("done", "error", "cancelled"):
                    return
                wake.clear()
                if idx < len(job.events):
                    continue
                try:
                    await asyncio.wait_for(wake.wait(), timeout=15.0)
                except asyncio.TimeoutError:
                    yield ": keepalive\n\n"
        finally:
            if wake in job.subscribers:
                job.subscribers.remove(wake)

    def _run_vision_for_page(
        self,
        project_id: str,
        page_id: str,
        page_filename: str,
        page_original_file: str,
        reading_direction: str,
        default_style: TextStyle,
        job: TranslationJob,
        scope: DetectionScope = "bubbles_and_margins",
        emit_stage: bool = True,
        source_lang: str = "en",
    ) -> tuple[str, list[TextRegion]]:
        orig_path = project_store.resolve_asset_path(project_id, page_original_file)
        img_bgr = cv2.imread(str(orig_path), cv2.IMREAD_COLOR)
        if img_bgr is None:
            raise RuntimeError(f"Failed to read page image: {page_filename}")

        img_h, img_w = img_bgr.shape[:2]

        if emit_stage:
            job.emit(
                {
                    "type": "stage",
                    "pageId": page_id,
                    "stage": "detect",
                    "message": f"Detecting text ({scope.replace('_', ' ')}) on {page_filename}...",
                }
            )
        detected = self._detector.detect(
            img_bgr, ocr_engine=self._ocr, scope=scope, source_lang=source_lang
        )
        ordered = sort_reading_order(detected, img_w, img_h, direction=reading_direction)

        if emit_stage:
            job.emit(
                {
                    "type": "stage",
                    "pageId": page_id,
                    "stage": "ocr",
                    "message": f"Reading {len(ordered)} bubble(s) on {page_filename}...",
                }
            )

        cleaned_img = img_bgr.copy()
        pdir = project_store.ensure_dirs(project_id)
        regions: list[TextRegion] = []
        vision_primary_source = source_lang == "my"

        # Pre-compute crop OCR concurrently for regions needing crop recognition (~25-35% faster on dense 4K pages)
        ocr_results: list[tuple[OCRResult, float]] = [
            (OCRResult(text=det.ocr_text, confidence=round(det.confidence, 4)), det.rotation)
            for det in ordered
        ]
        crop_jobs: list[tuple[int, np.ndarray, float]] = []
        if not vision_primary_source:
            for idx, det in enumerate(ordered):
                x1 = max(0, int(round(det.box.x)))
                y1 = max(0, int(round(det.box.y)))
                x2 = min(img_w, int(round(det.box.x + det.box.w)))
                y2 = min(img_h, int(round(det.box.y + det.box.h)))
                if abs(det.rotation) > 45.0 or det.needs_crop_ocr or not det.ocr_text.strip():
                    crop_jobs.append((idx, img_bgr[y1:y2, x1:x2], det.rotation))

        if len(crop_jobs) >= 2:
            def _run_crop_ocr(entry: tuple[int, np.ndarray, float]) -> tuple[int, OCRResult, float]:
                i, crop_img, rot = entry
                if abs(rot) > 45.0:
                    res, out_rot = self._ocr.recognize_rotated(crop_img, source_lang=source_lang)
                    return i, res, out_rot
                return i, self._ocr.recognize(crop_img, source_lang=source_lang), rot

            with ThreadPoolExecutor(max_workers=min(4, len(crop_jobs))) as pool:
                for i, res, out_rot in pool.map(_run_crop_ocr, crop_jobs):
                    ocr_results[i] = (res, out_rot)
        elif len(crop_jobs) == 1:
            i, crop_img, rot = crop_jobs[0]
            if abs(rot) > 45.0:
                res, out_rot = self._ocr.recognize_rotated(crop_img, source_lang=source_lang)
                ocr_results[i] = (res, out_rot)
            else:
                ocr_results[i] = (self._ocr.recognize(crop_img, source_lang=source_lang), rot)

        mask_writes: list[tuple[str, np.ndarray]] = []
        for idx, det in enumerate(ordered):
            if job.cancel_event.is_set():
                raise asyncio.CancelledError()

            x1 = max(0, int(round(det.box.x)))
            y1 = max(0, int(round(det.box.y)))
            x2 = min(img_w, int(round(det.box.x + det.box.w)))
            y2 = min(img_h, int(round(det.box.y + det.box.h)))

            ocr_res, detected_rotation = ocr_results[idx]
            region_id = f"{page_id}_r{idx + 1}"

            # Queue per-region mask write for concurrent disk flush
            mask_rel = f"masks/{region_id}.png"
            mask_path = pdir / mask_rel
            mx1, my1 = max(0, x1 - 6), max(0, y1 - 6)
            mx2, my2 = min(img_w, x2 + 6), min(img_h, y2 + 6)
            padded_mask = np.zeros((my2 - my1, mx2 - mx1), dtype=np.uint8)
            mh, mw = det.mask.shape[:2]
            paste_h = min(mh, y2 - y1)
            paste_w = min(mw, x2 - x1)
            padded_mask[
                y1 - my1 : y1 - my1 + paste_h,
                x1 - mx1 : x1 - mx1 + paste_w,
            ] = det.mask[:paste_h, :paste_w]
            mask_writes.append((str(mask_path), padded_mask))

            # RapidOCR does not read Myanmar script, so for Burmese source pages clear
            # garbled non-Myanmar output and rely on Vision LLM / multimodal page context.
            if vision_primary_source:
                if ocr_res.text and not any("\u1000" <= ch <= "\u109f" for ch in ocr_res.text):
                    ocr_res = OCRResult(text="", confidence=0.0)
                needs_vision = True
                should_clean = det.confidence >= 0.45
            else:
                needs_vision = (not ocr_res.text.strip()) or (ocr_res.confidence < 0.72)
                should_clean = bool(ocr_res.text.strip())

            # Never erase artwork/logos for empty-OCR boxes on OCR-primary languages
            if should_clean:
                cleaned_img = self._inpainter.inpaint_region(
                    cleaned_img, det.box, mask=det.mask, mode="auto"
                )

                # Measure brightness on the CLEANED interior so inverted/dark bubbles with heavy
                # white English lettering are accurately detected and styled with crisp white Burmese text
                cleaned_crop = cleaned_img[y1:y2, x1:x2]
                cleaned_gray = (
                    cv2.cvtColor(cleaned_crop, cv2.COLOR_BGR2GRAY)
                    if cleaned_crop.size
                    else np.array([[255]])
                )
                cleaned_med = float(np.median(cleaned_gray))
                if cleaned_gray.shape[0] >= 3 and cleaned_gray.shape[1] >= 3:
                    border_px = np.concatenate(
                        [
                            cleaned_gray[0, :],
                            cleaned_gray[-1, :],
                            cleaned_gray[:, 0],
                            cleaned_gray[:, -1],
                        ]
                    )
                    cleaned_std = float(np.std(border_px))
                else:
                    cleaned_std = 0.0

                style = copy.deepcopy(default_style)
                style.rotation = detected_rotation
                if cleaned_med < 105.0:
                    style.color = "#FAFAFA"
                    style.strokeColor = "#09090B"
                    style.strokeWidth = 2.2
                elif det.region_type in ("floating", "sfx") and cleaned_std >= 28.0:
                    style.color = "#111111"
                    style.strokeColor = "#FFFFFF"
                    style.strokeWidth = 2.8
                else:
                    style.color = "#111111"
                    style.strokeColor = "#FFFFFF"
                    style.strokeWidth = 0.0

                # Gently expand tight OCR boxes inside uniform enclosed speech bubbles
                display_box = det.box
                if det.region_type == "bubble" and abs(detected_rotation) <= 45.0:
                    other_boxes = [d.box for j, d in enumerate(ordered) if j != idx]
                    display_box = expand_box_to_bubble_interior(cleaned_img, det.box, other_boxes)

                regions.append(
                    TextRegion(
                        id=region_id,
                        order=idx + 1,
                        box=display_box,
                        cleanedBox=det.box.model_copy(),
                        englishText=ocr_res.text,
                        burmeseText="",
                        ocrConfidence=ocr_res.confidence,
                        regionType=det.region_type,
                        style=style,
                        maskFile=mask_rel,
                        deleted=False,
                        needsVisionFallback=needs_vision,
                    )
                )

        if emit_stage:
            job.emit(
                {
                    "type": "stage",
                    "pageId": page_id,
                    "stage": "clean",
                    "message": f"Cleaned {len(regions)} region(s) on {page_filename}.",
                }
            )

        cleaned_rel = f"cleaned/{page_id}.png"
        # Flush per-bubble masks and fast-lossless cleaned 4K PNG in parallel (~3x faster disk I/O)
        with ThreadPoolExecutor(max_workers=4) as io_pool:
            futs = [
                io_pool.submit(cv2.imwrite, mp, m_arr, FAST_PNG_PARAMS)
                for mp, m_arr in mask_writes
            ]
            futs.append(io_pool.submit(cv2.imwrite, str(pdir / cleaned_rel), cleaned_img, FAST_PNG_PARAMS))
            for fut in futs:
                fut.result()
        self._invalidate_pixel_cache(project_id, page_id)
        project_store.invalidate_previews(project_id, cleaned_rel)
        return cleaned_rel, regions

    async def _maybe_vision_fallback(
        self,
        project: ProjectData,
        page: PageRecord,
        region: TextRegion,
        config: TranslatorConfig,
    ) -> bool:
        if config.visionFallback == "off":
            return False
        if config.visionFallback == "auto" and not region.needsVisionFallback:
            return False

        v_provider = config.visionProvider or config.provider
        if v_provider not in ("gemini", "openai", "claude", "openrouter", "custom"):
            return False

        eff_glossary, base_eff_config = self._resolve_glossary_and_config(project, config)
        same_provider = v_provider == config.provider
        v_config = base_eff_config.model_copy(
            update={
                "provider": v_provider,
                "apiKey": config.visionApiKey if config.visionApiKey else (config.apiKey if same_provider else None),
                "model": config.visionModel if config.visionModel else (config.model if same_provider else ""),
                "baseUrl": config.baseUrl if (same_provider or v_provider == "custom") else None,
            }
        )
        translator = get_translator(v_provider)
        if not hasattr(translator, "vision_ocr_and_translate"):
            return False

        orig_path = project_store.resolve_asset_path(project.id, page.originalFile)
        img_bgr = cv2.imread(str(orig_path), cv2.IMREAD_COLOR)
        if img_bgr is None:
            return False
        h, w = img_bgr.shape[:2]
        x1 = max(0, int(region.box.x) - 8)
        y1 = max(0, int(region.box.y) - 8)
        x2 = min(w, int(region.box.x + region.box.w) + 8)
        y2 = min(h, int(region.box.y + region.box.h) + 8)
        if x2 <= x1 or y2 <= y1:
            return False
        crop = img_bgr[y1:y2, x1:x2]
        if crop is None or crop.size == 0:
            return False
        ok, buf = cv2.imencode(".png", crop)
        if not ok:
            return False

        try:
            eng, bur = await translator.vision_ocr_and_translate(
                buf.tobytes(),
                config=v_config,
                tone=project.tone,
                glossary=eff_glossary,
            )
            if eng:
                region.englishText = eng
            if bur:
                region.burmeseText = bur
                region.needsVisionFallback = False
                return True
        except Exception as exc:
            print(f"[VisionFallback] Skipped for {region.id}: {exc}")
        return False

    def _resolve_glossary_and_config(
        self, project: ProjectData, config: TranslatorConfig
    ) -> tuple[list[GlossaryEntry], TranslatorConfig]:
        """Merge linked Series Glossary + chapter glossary and resolve keepNamesInEnglish."""
        series = glossary_store.get_series(project.seriesGlossaryId)
        merged = merge_glossaries(series.entries if series else [], project.glossary)
        keep_names = bool(
            project.keepNamesInEnglish
            or config.keepNamesInEnglish
            or (series.keepNamesInEnglish if series else False)
        )
        eff_config = config.model_copy(
            update={
                "keepNamesInEnglish": keep_names,
                "sourceLanguage": project.sourceLanguage,
                "targetLanguage": project.targetLanguage,
            }
        )
        return merged, eff_config

    @staticmethod
    def _should_attach_page_image(
        regions: list[TextRegion],
        mode: str = "auto",
        source_lang: str = "en",
    ) -> bool:
        """
        Decide whether to attach a 768px page image for multimodal visual context:
          - 'off':    never attach (fastest text-only mode)
          - 'always': always attach 768px numbered page image
          - 'auto':   always attach for Burmese source (vision-primary OCR), or when
                      any bubble has vision fallback flag, low OCR confidence (<0.85),
                      empty text, or very short ambiguous text (<=2 chars & conf <0.95)
        """
        if mode == "off":
            return False
        if mode == "always":
            return True
        if source_lang == "my":
            return True
        for r in regions:
            if r.deleted:
                continue
            txt = (r.englishText or "").strip()
            if (
                r.needsVisionFallback
                or r.ocrConfidence < 0.85
                or not txt
                or (len(txt) <= 2 and r.ocrConfidence < 0.95)
            ):
                return True
        return False

    def _build_page_context_jpeg(
        self,
        project_id: str,
        page: PageRecord,
        numbered_regions: Optional[list[TextRegion]] = None,
        start_index: int = 1,
        max_dim: int = 768,
    ) -> Optional[bytes]:
        """
        Encode a crisp, lightweight <=768px JPEG of the original manga page with numbered
        #1, #2, ... markers (~45% fewer vision tokens than 1024px while keeping English lettering
        and facial expressions sharp for Gemini / OpenAI / Claude / agy CLI).
        """
        try:
            orig_path = project_store.resolve_asset_path(project_id, page.originalFile)
            img = cv2.imread(str(orig_path), cv2.IMREAD_COLOR)
            if img is None:
                return None
            h, w = img.shape[:2]
            max_side = max(h, w)
            scale = float(max_dim) / float(max_side) if max_side > max_dim else 1.0
            if scale < 1.0:
                img = cv2.resize(
                    img,
                    (max(1, int(round(w * scale))), max(1, int(round(h * scale)))),
                    interpolation=cv2.INTER_AREA,
                )

            if numbered_regions:
                sh, sw = img.shape[:2]
                for idx, reg in enumerate(numbered_regions, start=start_index):
                    x1 = max(0, min(sw - 1, int(round(reg.box.x * scale))))
                    y1 = max(0, min(sh - 1, int(round(reg.box.y * scale))))
                    x2 = max(x1 + 1, min(sw - 1, int(round((reg.box.x + reg.box.w) * scale))))
                    y2 = max(y1 + 1, min(sh - 1, int(round((reg.box.y + reg.box.h) * scale))))
                    cv2.rectangle(img, (x1, y1), (x2, y2), (0, 140, 255), 2)
                    label = f"#{idx}"
                    (tw, th), _ = cv2.getTextSize(label, cv2.FONT_HERSHEY_SIMPLEX, 0.48, 1)
                    by1 = max(0, y1 - th - 5)
                    bx2 = min(sw - 1, x1 + tw + 6)
                    cv2.rectangle(img, (x1, by1), (bx2, by1 + th + 5), (0, 140, 255), -1)
                    cv2.putText(
                        img,
                        label,
                        (x1 + 3, by1 + th + 2),
                        cv2.FONT_HERSHEY_SIMPLEX,
                        0.48,
                        (255, 255, 255),
                        1,
                        cv2.LINE_AA,
                    )

            ok, buf = cv2.imencode(".jpg", img, [int(cv2.IMWRITE_JPEG_QUALITY), 74])
            return buf.tobytes() if ok else None
        except Exception:
            return None

    def _build_chapter_context(
        self,
        project: ProjectData,
        current_page: PageRecord,
        rolling_summary: str = "",
        include_current_page_lines: bool = False,
        highlight_region_id: Optional[str] = None,
    ) -> str:
        """Assemble chapter title, preceding pages' dialogue, and (for single retranslate) full page context."""
        parts: list[str] = [f"Manga Chapter: {project.name}"]
        if rolling_summary.strip():
            parts.append(f"Previous scene summary: {rolling_summary.strip()}")

        # Pull preceding 1-2 pages' existing dialogue so single-page Translate still has story continuity
        prev_pages = [p for p in project.pages if p.index < current_page.index][-2:]
        prev_lines: list[str] = []
        for pp in prev_pages:
            lines = [
                f"  - {r.englishText}" + (f" => {r.burmeseText}" if r.burmeseText else "")
                for r in pp.regions
                if not r.deleted and r.englishText.strip()
            ]
            if lines:
                prev_lines.append(f"Previous page ({pp.filename}):\n" + "\n".join(lines[-8:]))
        if prev_lines:
            parts.append("\n".join(prev_lines))

        if include_current_page_lines:
            cur_lines: list[str] = []
            for idx, r in enumerate([rg for rg in current_page.regions if not rg.deleted], start=1):
                marker = "  <-- TARGET REGION TO RE-TRANSLATE" if r.id == highlight_region_id else ""
                cur_lines.append(
                    f"  #{idx} [{r.regionType}] {r.englishText}"
                    + (f" (current Burmese: {r.burmeseText})" if r.burmeseText and r.id != highlight_region_id else "")
                    + marker
                )
            if cur_lines:
                parts.append(
                    f"Full dialogue sequence on current page ({current_page.filename}) in reading order:\n"
                    + "\n".join(cur_lines)
                )

        return "\n\n".join(parts)

    async def _run_job(self, job: TranslationJob, req: TranslateJobRequest) -> None:
        try:
            self._set_force_cpu(req.translator.forceCpu)
            project = project_store.load_project(job.project_id)
            if req.pageIds:
                target_ids = set(req.pageIds)
                # When translating multiple pages, automatically honor `page.excluded` (cover/art pages)
                skip_excluded = len(req.pageIds) > 1
                target_pages = [
                    p
                    for p in project.pages
                    if p.id in target_ids and (not skip_excluded or not p.excluded)
                ]
            else:
                target_pages = [p for p in project.pages if not p.excluded]

            total = len(target_pages)

            if total == 0:
                job.status = "done"
                job.emit(
                    {
                        "type": "complete",
                        "message": "No non-excluded pages selected.",
                        "translatedPages": 0,
                    }
                )
                return

            translator = get_translator(req.translator.provider)
            is_cli = req.translator.provider.startswith("cli_")
            cli_unit = max(1, min(3, req.translator.batchPages)) if is_cli else 1
            max_workers = 4 if is_cli else 6
            parallel_workers = (
                max(1, min(max_workers, req.translator.parallelPages))
                if req.translator.requestDelaySec <= 0
                else 1
            )
            use_rolling_pool = parallel_workers > 1 and total > 1
            batch_size = cli_unit
            rolling_history: list[str] = []
            completed = 0
            failed_pages = 0

            async def _translate_page_group(
                group_pages: list[PageRecord],
                eff_glossary: list[GlossaryEntry],
                eff_config: TranslatorConfig,
            ) -> tuple[list[PageRecord], Optional[str], Optional[Exception]]:
                g_pairs = [
                    (pg, reg)
                    for pg in group_pages
                    for reg in pg.regions
                    if not reg.deleted and (reg.englishText.strip() or project.sourceLanguage == "my")
                ]
                if not g_pairs:
                    return group_pages, None, None
                try:
                    g_items = [
                        TranslationItem(
                            id=r.id,
                            english=(
                                r.englishText.strip()
                                or "[Read text directly from numbered box in page image]"
                            ),
                            region_type=r.regionType,
                        )
                        for _, r in g_pairs
                    ]
                    rolling_snapshot = "\n".join(rolling_history[-5:])
                    g_context = self._build_chapter_context(
                        project, group_pages[0], rolling_summary=rolling_snapshot
                    )
                    g_kwargs: dict[str, Any] = {
                        "items": g_items,
                        "config": eff_config,
                        "tone": project.tone,
                        "glossary": eff_glossary,
                        "context_summary": g_context,
                        "cancel_event": job.cancel_event,
                    }
                    if not is_cli:
                        g_kwargs["on_retry"] = (
                            lambda msg, pid=group_pages[0].id: job.emit(
                                {
                                    "type": "stage",
                                    "pageId": pid,
                                    "stage": "retry",
                                    "message": msg,
                                }
                            )
                        )
                        g_regs_only = [r for _, r in g_pairs]
                        if (
                            len(group_pages) == 1
                            and req.translator.provider
                            in ("gemini", "openai", "claude", "openrouter")
                            and self._should_attach_page_image(
                                g_regs_only,
                                eff_config.pageContextMode,
                                project.sourceLanguage,
                            )
                        ):
                            p_jpg = await asyncio.to_thread(
                                self._build_page_context_jpeg,
                                project.id,
                                group_pages[0],
                                g_regs_only,
                            )
                            if p_jpg:
                                g_kwargs["page_image_jpeg"] = p_jpg
                    elif req.translator.provider == "cli_agy":
                        staged_images: list[tuple[str, bytes]] = []
                        offset = 1
                        for p_idx, c_page in enumerate(group_pages, start=1):
                            c_regs = [reg for pg, reg in g_pairs if pg.id == c_page.id]
                            if not c_regs:
                                continue
                            if self._should_attach_page_image(
                                c_regs,
                                eff_config.pageContextMode,
                                project.sourceLanguage,
                            ):
                                p_jpg = await asyncio.to_thread(
                                    self._build_page_context_jpeg,
                                    project.id,
                                    c_page,
                                    c_regs,
                                    offset,
                                )
                                if p_jpg:
                                    staged_images.append((f"page_{p_idx}.jpg", p_jpg))
                            offset += len(c_regs)
                        if staged_images:
                            g_kwargs["page_images"] = staged_images

                    tr_list, summary_out = await translator.translate_batch(**g_kwargs)
                    by_id_p = {t.id: t.burmese for t in tr_list}
                    for _, r in g_pairs:
                        if r.id in by_id_p and by_id_p[r.id]:
                            r.burmeseText = by_id_p[r.id]
                    return group_pages, summary_out, None
                except asyncio.CancelledError:
                    raise
                except Exception as exc:
                    return group_pages, None, exc

            if use_rolling_pool:
                # Rolling producer-consumer pool: starts the next page/batch the instant ANY worker
                # finishes (no idle straggler wave barrier!) while vision stays queued ahead of LLMs.
                eff_glossary, eff_config = self._resolve_glossary_and_config(project, req.translator)
                vision_queue: asyncio.Queue[Optional[PageRecord]] = asyncio.Queue(
                    maxsize=max(4, parallel_workers * 2)
                )
                sem = asyncio.Semaphore(parallel_workers)
                worker_tasks: list[asyncio.Task[None]] = []

                async def _vision_producer() -> None:
                    nonlocal completed, failed_pages
                    try:
                        for p_idx, page in enumerate(target_pages):
                            if job.cancel_event.is_set():
                                raise asyncio.CancelledError()
                            page.status = "processing"
                            page.error = None
                            self._save_page_update(project.id, page)

                            should_run_vision = (not req.skipVision) and (
                                (not req.retranslateOnly)
                                or (not page.cleanedFile)
                                or (not page.regions)
                            )
                            if should_run_vision:
                                try:
                                    cleaned_rel, regs = await asyncio.to_thread(
                                        self._run_vision_for_page,
                                        project.id,
                                        page.id,
                                        page.filename,
                                        page.originalFile,
                                        project.readingDirection,
                                        copy.deepcopy(project.defaultStyle),
                                        job,
                                        req.translator.detectionScope,
                                        p_idx == 0,
                                        project.sourceLanguage,
                                    )
                                    page.cleanedFile = cleaned_rel
                                    page.regions = regs
                                    self._save_page_update(project.id, page)
                                except asyncio.CancelledError:
                                    raise
                                except Exception as v_exc:
                                    page.status = "error"
                                    page.error = str(v_exc)
                                    failed_pages += 1
                                    completed += 1
                                    self._save_page_update(project.id, page)
                                    job.emit(
                                        {
                                            "type": "page_error",
                                            "pageId": page.id,
                                            "filename": page.filename,
                                            "completed": completed,
                                            "total": total,
                                            "message": f"{page.filename} failed: {v_exc}",
                                        }
                                    )
                                    continue

                            for reg in page.regions:
                                if job.cancel_event.is_set():
                                    raise asyncio.CancelledError()
                                if reg.deleted:
                                    continue
                                await self._maybe_vision_fallback(project, page, reg, req.translator)

                            await vision_queue.put(page)
                    finally:
                        await vision_queue.put(None)

                async def _run_worker(group_pages: list[PageRecord]) -> None:
                    nonlocal completed, failed_pages, rolling_history
                    try:
                        page_names = ", ".join(p.filename for p in group_pages)
                        job.emit(
                            {
                                "type": "stage",
                                "pageId": group_pages[0].id,
                                "stage": "translate",
                                "message": f"Translating {page_names} ({parallel_workers}× rolling) via {req.translator.provider}...",
                            }
                        )
                        g_pages, summary_out, err = await _translate_page_group(
                            group_pages, eff_glossary, eff_config
                        )
                        if err is not None:
                            for c_page in g_pages:
                                c_page.status = "error"
                                c_page.error = str(err)
                                failed_pages += 1
                                completed += 1
                                self._save_page_update(project.id, c_page)
                                job.emit(
                                    {
                                        "type": "page_error",
                                        "pageId": c_page.id,
                                        "filename": c_page.filename,
                                        "completed": completed,
                                        "total": total,
                                        "message": f"{c_page.filename} failed: {err}",
                                    }
                                )
                        else:
                            if summary_out:
                                lbl = ", ".join(p.filename for p in g_pages)
                                rolling_history.append(f"[{lbl}] {summary_out.strip()}")
                                if len(rolling_history) > 5:
                                    rolling_history = rolling_history[-5:]
                            for c_page in g_pages:
                                c_page.status = "review"
                                completed += 1
                                self._save_page_update(project.id, c_page)
                                job.emit(
                                    {
                                        "type": "page_done",
                                        "pageId": c_page.id,
                                        "filename": c_page.filename,
                                        "completed": completed,
                                        "total": total,
                                        "regionCount": len(
                                            [r for r in c_page.regions if not r.deleted]
                                        ),
                                    }
                                )
                    finally:
                        sem.release()

                producer_task = asyncio.create_task(_vision_producer())
                try:
                    carry_page: Optional[PageRecord] = None
                    producer_done = False
                    while not (producer_done and carry_page is None):
                        if job.cancel_event.is_set():
                            raise asyncio.CancelledError()
                        if carry_page is not None:
                            first_page: Optional[PageRecord] = carry_page
                            carry_page = None
                        else:
                            first_page = await vision_queue.get()
                            if first_page is None:
                                producer_done = True
                                break

                        group_pages = [first_page]
                        if is_cli and cli_unit > 1:
                            while len(group_pages) < cli_unit and not producer_done:
                                nxt = await vision_queue.get()
                                if nxt is None:
                                    producer_done = True
                                    break
                                if can_append_to_cli_batch(
                                    group_pages,
                                    nxt,
                                    cli_unit,
                                    eff_config.pageContextMode,
                                    project.sourceLanguage,
                                ):
                                    group_pages.append(nxt)
                                else:
                                    carry_page = nxt
                                    break

                        await sem.acquire()
                        worker_tasks.append(asyncio.create_task(_run_worker(group_pages)))

                    if worker_tasks:
                        await asyncio.gather(*worker_tasks)
                    await producer_task
                finally:
                    if not producer_task.done():
                        producer_task.cancel()
                        try:
                            await producer_task
                        except (asyncio.CancelledError, Exception):
                            pass
                    for wt in worker_tasks:
                        if not wt.done():
                            wt.cancel()
                    if worker_tasks:
                        await asyncio.gather(*worker_tasks, return_exceptions=True)
            else:
                # Pipeline prefetch: while the current chunk waits on the LLM API over the network,
                # pre-run local vision + cleaning for the next chunk on a single background worker thread!
                prefetch_task: Optional[
                    asyncio.Task[
                        tuple[dict[str, tuple[str, list[TextRegion]]], dict[str, Exception]]
                    ]
                ] = None
                prefetch_start: int = -1

                async def _prefetch_chunk(
                    pages_to_prep: list[PageRecord],
                ) -> tuple[dict[str, tuple[str, list[TextRegion]]], dict[str, Exception]]:
                    results: dict[str, tuple[str, list[TextRegion]]] = {}
                    errors: dict[str, Exception] = {}
                    for np_page in pages_to_prep:
                        if job.cancel_event.is_set():
                            raise asyncio.CancelledError()
                        needs_v = (not req.skipVision) and (
                            (not req.retranslateOnly) or (not np_page.cleanedFile) or (not np_page.regions)
                        )
                        if not needs_v:
                            continue
                        try:
                            cleaned_rel, regs = await asyncio.to_thread(
                                self._run_vision_for_page,
                                project.id,
                                np_page.id,
                                np_page.filename,
                                np_page.originalFile,
                                project.readingDirection,
                                copy.deepcopy(project.defaultStyle),
                                job,
                                req.translator.detectionScope,
                                False,
                                project.sourceLanguage,
                            )
                            results[np_page.id] = (cleaned_rel, regs)
                        except asyncio.CancelledError:
                            raise
                        except Exception as pf_exc:
                            # Isolate single-page vision error so remaining pages in the chunk still succeed
                            errors[np_page.id] = pf_exc
                    return results, errors

                # Process sequentially (with optional RPM pacing delay and safe bubble-capped CLI batching)
                try:
                    eff_glossary, eff_config = self._resolve_glossary_and_config(
                        project, req.translator
                    )
                    prefetched_cache: dict[str, tuple[str, list[TextRegion]]] = {}
                    prefetched_err_cache: dict[str, Exception] = {}
                    start = 0
                    while start < total:
                        if job.cancel_event.is_set():
                            raise asyncio.CancelledError()

                        if start > 0 and req.translator.requestDelaySec > 0:
                            job.emit(
                                {
                                    "type": "stage",
                                    "pageId": target_pages[start].id,
                                    "stage": "pace",
                                    "message": f"Pacing API requests ({req.translator.requestDelaySec:.1f}s cooldown)...",
                                }
                            )
                            await sleep_cancellable(req.translator.requestDelaySec, job.cancel_event)

                        if prefetch_task is not None and prefetch_start == start:
                            active_prefetch = prefetch_task
                            prefetch_task = None
                            prefetch_start = -1
                            pf_map, pf_err = await active_prefetch
                            prefetched_cache.update(pf_map)
                            prefetched_err_cache.update(pf_err)

                        raw_chunk = target_pages[start : start + batch_size]
                        start += len(raw_chunk)

                        try:
                            ready_pages: list[PageRecord] = []
                            for page in raw_chunk:
                                if job.cancel_event.is_set():
                                    raise asyncio.CancelledError()
                                page.status = "processing"
                                page.error = None
                                self._save_page_update(project.id, page)

                                if page.id in prefetched_err_cache:
                                    v_exc = prefetched_err_cache.pop(page.id)
                                    page.status = "error"
                                    page.error = str(v_exc)
                                    failed_pages += 1
                                    completed += 1
                                    self._save_page_update(project.id, page)
                                    job.emit(
                                        {
                                            "type": "page_error",
                                            "pageId": page.id,
                                            "filename": page.filename,
                                            "completed": completed,
                                            "total": total,
                                            "message": f"{page.filename} failed: {v_exc}",
                                        }
                                    )
                                    if total == 1:
                                        raise v_exc
                                    continue

                                if page.id in prefetched_cache:
                                    page.cleanedFile, page.regions = prefetched_cache.pop(page.id)
                                    self._save_page_update(project.id, page)
                                    ready_pages.append(page)
                                else:
                                    should_run_vision = (not req.skipVision) and (
                                        (not req.retranslateOnly)
                                        or (not page.cleanedFile)
                                        or (not page.regions)
                                    )
                                    if should_run_vision:
                                        try:
                                            cleaned_rel, regs = await asyncio.to_thread(
                                                self._run_vision_for_page,
                                                project.id,
                                                page.id,
                                                page.filename,
                                                page.originalFile,
                                                project.readingDirection,
                                                copy.deepcopy(project.defaultStyle),
                                                job,
                                                req.translator.detectionScope,
                                                True,
                                                project.sourceLanguage,
                                            )
                                            page.cleanedFile = cleaned_rel
                                            page.regions = regs
                                            self._save_page_update(project.id, page)
                                        except asyncio.CancelledError:
                                            raise
                                        except Exception as v_exc:
                                            page.status = "error"
                                            page.error = str(v_exc)
                                            failed_pages += 1
                                            completed += 1
                                            self._save_page_update(project.id, page)
                                            job.emit(
                                                {
                                                    "type": "page_error",
                                                    "pageId": page.id,
                                                    "filename": page.filename,
                                                    "completed": completed,
                                                    "total": total,
                                                    "message": f"{page.filename} failed: {v_exc}",
                                                }
                                            )
                                            if total == 1:
                                                raise
                                            continue
                                    ready_pages.append(page)

                            if not ready_pages:
                                continue

                            # Optional Vision-LLM fallback for low-confidence crops
                            for page in ready_pages:
                                for reg in page.regions:
                                    if job.cancel_event.is_set():
                                        raise asyncio.CancelledError()
                                    if reg.deleted:
                                        continue
                                    await self._maybe_vision_fallback(
                                        project, page, reg, req.translator
                                    )

                            # Start background vision prefetch for the NEXT chunk right before awaiting LLM!
                            if (
                                start < total
                                and prefetch_task is None
                                and not req.skipVision
                                and not job.cancel_event.is_set()
                            ):
                                next_chunk = target_pages[start : start + batch_size]
                                prefetch_start = start
                                prefetch_task = asyncio.create_task(_prefetch_chunk(next_chunk))

                            # Partition ready_pages into bubble-capped CLI sub-batches (no-op for cloud/1-page)
                            sub_batches: list[list[PageRecord]] = []
                            for pg in ready_pages:
                                if (
                                    sub_batches
                                    and is_cli
                                    and cli_unit > 1
                                    and can_append_to_cli_batch(
                                        sub_batches[-1],
                                        pg,
                                        cli_unit,
                                        eff_config.pageContextMode,
                                        project.sourceLanguage,
                                    )
                                ):
                                    sub_batches[-1].append(pg)
                                else:
                                    sub_batches.append([pg])

                            for chunk_pages in sub_batches:
                                page_names = ", ".join(p.filename for p in chunk_pages)
                                b_count = sum(
                                    1
                                    for p in chunk_pages
                                    for r in p.regions
                                    if not r.deleted
                                    and (r.englishText.strip() or project.sourceLanguage == "my")
                                )
                                if b_count > 0:
                                    job.emit(
                                        {
                                            "type": "stage",
                                            "pageId": chunk_pages[0].id,
                                            "stage": "translate",
                                            "message": f"Translating {b_count} bubble(s) ({page_names}) via {req.translator.provider}...",
                                        }
                                    )
                                    g_pages, new_summary, err = await _translate_page_group(
                                        chunk_pages, eff_glossary, eff_config
                                    )
                                    if err is not None:
                                        raise err
                                    if new_summary:
                                        rolling_history.append(
                                            f"[{page_names}] {new_summary.strip()}"
                                        )
                                        if len(rolling_history) > 5:
                                            rolling_history = rolling_history[-5:]

                                for page in chunk_pages:
                                    page.status = "review"
                                    completed += 1
                                    self._save_page_update(project.id, page)
                                    job.emit(
                                        {
                                            "type": "page_done",
                                            "pageId": page.id,
                                            "filename": page.filename,
                                            "completed": completed,
                                            "total": total,
                                            "regionCount": len(
                                                [r for r in page.regions if not r.deleted]
                                            ),
                                        }
                                    )
                        except asyncio.CancelledError:
                            raise
                        except Exception as page_exc:
                            for page in raw_chunk:
                                if page.status in ("review", "error"):
                                    continue
                                page.status = "error"
                                page.error = str(page_exc)
                                failed_pages += 1
                                completed += 1
                                self._save_page_update(project.id, page)
                                job.emit(
                                    {
                                        "type": "page_error",
                                        "pageId": page.id,
                                        "filename": page.filename,
                                        "completed": completed,
                                        "total": total,
                                        "message": f"{page.filename} failed: {page_exc}",
                                    }
                                )
                            if total == 1:
                                raise
                finally:
                    if prefetch_task is not None and not prefetch_task.done():
                        prefetch_task.cancel()
                        try:
                            await prefetch_task
                        except (asyncio.CancelledError, Exception):
                            pass

            succeeded = total - failed_pages
            done_msg = (
                f"Translated {succeeded} page(s) ready for review."
                if failed_pages == 0
                else f"Finished: {succeeded} translated, {failed_pages} failed (click failed page to retry)."
            )
            job.status = "done"
            job.emit(
                {
                    "type": "complete",
                    "message": done_msg,
                    "translatedPages": succeeded,
                    "failedPages": failed_pages,
                }
            )
        except asyncio.CancelledError:
            job.status = "cancelled"
            try:
                with project_store.project_lock(job.project_id):
                    latest_proj = project_store.load_project(job.project_id)
                    dirty = False
                    for p in latest_proj.pages:
                        if p.status == "processing":
                            has_burmese = any(
                                r.burmeseText.strip() for r in p.regions if not r.deleted
                            )
                            p.status = "review" if has_burmese else "pending"
                            dirty = True
                    if dirty:
                        project_store.save_project(latest_proj)
            except Exception:
                pass
            if not job.cancelled_emitted:
                job.cancelled_emitted = True
                job.emit({"type": "cancelled", "message": "Translation cancelled by user."})
        except Exception as exc:
            job.status = "error"
            try:
                with project_store.project_lock(job.project_id):
                    project = project_store.load_project(job.project_id)
                    for p in project.pages:
                        if p.status == "processing":
                            p.status = "error"
                            p.error = str(exc)
                    project_store.save_project(project)
            except Exception:
                pass
            job.emit({"type": "error", "message": str(exc)})

    async def retranslate_region(
        self,
        project_id: str,
        page_id: str,
        region_id: str,
        config: TranslatorConfig,
        english_override: Optional[str] = None,
        use_vision_ocr: bool = False,
    ) -> TextRegion:
        project = project_store.load_project(project_id)
        page = next((p for p in project.pages if p.id == page_id), None)
        if not page:
            raise FileNotFoundError(f"Page not found: {page_id}")
        region = next((r for r in page.regions if r.id == region_id), None)
        if not region:
            raise FileNotFoundError(f"Region not found: {region_id}")

        if english_override is not None:
            region.englishText = english_override.strip()

        def _merge_region(latest: ProjectData) -> None:
            pg = next((p for p in latest.pages if p.id == page_id), None)
            if not pg:
                return
            rg = next((r for r in pg.regions if r.id == region_id), None)
            if not rg:
                return
            rg.englishText = region.englishText
            rg.burmeseText = region.burmeseText
            rg.ocrConfidence = region.ocrConfidence
            rg.needsVisionFallback = region.needsVisionFallback

        vision_ok = False
        if use_vision_ocr:
            v_config = config.model_copy(update={"visionFallback": "always"})
            vision_ok = await self._maybe_vision_fallback(project, page, region, v_config)
            if vision_ok:
                project_store.update_project(project_id, _merge_region)
                return region

        # If the box has no English OCR yet (e.g. freshly drawn Add Box), or Vision OCR
        # was requested on a CLI provider where cloud vision fallback is unavailable,
        # run local RapidOCR directly on the cropped box before translating.
        if not region.englishText.strip() or (use_vision_ocr and not vision_ok):
            orig_path = project_store.resolve_asset_path(project.id, page.originalFile)
            img_bgr = await asyncio.to_thread(cv2.imread, str(orig_path), cv2.IMREAD_COLOR)
            if img_bgr is not None and project.sourceLanguage != "my":
                h, w = img_bgr.shape[:2]
                x1 = max(0, int(round(region.box.x)))
                y1 = max(0, int(round(region.box.y)))
                x2 = min(w, int(round(region.box.x + region.box.w)))
                y2 = min(h, int(round(region.box.y + region.box.h)))
                if x2 > x1 and y2 > y1:
                    crop = img_bgr[y1:y2, x1:x2]
                    if abs(region.style.rotation or 0.0) > 45.0:
                        ocr_res, _ = await asyncio.to_thread(
                            self._ocr.recognize_rotated, crop, project.sourceLanguage
                        )
                    else:
                        ocr_res = await asyncio.to_thread(
                            self._ocr.recognize, crop, project.sourceLanguage
                        )
                    if ocr_res.text.strip():
                        region.englishText = ocr_res.text
                        region.ocrConfidence = ocr_res.confidence
                        region.needsVisionFallback = ocr_res.confidence < 0.72

        if not region.englishText.strip() and project.sourceLanguage != "my":
            raise ValueError("Region has no source text to translate.")

        translator = get_translator(config.provider)
        eff_glossary, eff_config = self._resolve_glossary_and_config(project, config)
        rich_context = self._build_chapter_context(
            project,
            page,
            include_current_page_lines=True,
            highlight_region_id=region.id,
        )
        kwargs: dict[str, Any] = {
            "items": [
                TranslationItem(
                    id=region.id,
                    english=(
                        region.englishText.strip()
                        or "[Read text directly from numbered box in page image]"
                    ),
                    region_type=region.regionType,
                )
            ],
            "config": eff_config,
            "tone": project.tone,
            "glossary": eff_glossary,
            "context_summary": rich_context,
        }
        if config.provider in ("gemini", "openai", "claude", "openrouter"):
            page_jpg = await asyncio.to_thread(
                self._build_page_context_jpeg, project.id, page, [region]
            )
            if page_jpg:
                kwargs["page_image_jpeg"] = page_jpg
        elif config.provider == "cli_agy":
            page_jpg = await asyncio.to_thread(
                self._build_page_context_jpeg, project.id, page, [region]
            )
            if page_jpg:
                kwargs["page_images"] = [("page_1.jpg", page_jpg)]

        translated, _ = await translator.translate_batch(**kwargs)
        if translated and translated[0].burmese:
            region.burmeseText = normalize_myanmar_unicode(translated[0].burmese)
        project_store.update_project(project_id, _merge_region)
        return region

    def _push_cleanup_snapshot(
        self, project_id: str, page_id: str, cleaned_path: Path, orig_bgr: np.ndarray
    ) -> int:
        key = (project_id, page_id)
        if cleaned_path.exists():
            prev_bytes = cleaned_path.read_bytes()
        else:
            ok, buf = cv2.imencode(".png", orig_bgr, FAST_PNG_PARAMS)
            prev_bytes = buf.tobytes() if ok else b""
        with self._cache_lock:
            undo_stack = self._cleanup_undo.setdefault(key, [])
            if prev_bytes:
                undo_stack.append(prev_bytes)
                if len(undo_stack) > 20:
                    del undo_stack[:-20]
            self._cleanup_undo.move_to_end(key)
            # Any new edit clears the redo branch
            self._cleanup_redo[key] = []
            while len(self._cleanup_undo) > self._max_undo_pages:
                evicted_key, _ = self._cleanup_undo.popitem(last=False)
                self._cleanup_redo.pop(evicted_key, None)
            return len(undo_stack)

    def get_cleanup_history_depth(self, project_id: str, page_id: str) -> tuple[int, int]:
        key = (project_id, page_id)
        with self._cache_lock:
            return len(self._cleanup_undo.get(key) or []), len(self._cleanup_redo.get(key) or [])

    def clean_manual_region(
        self,
        project_id: str,
        page_id: str,
        box: BoundingBox,
        mode: str = "auto",
        region_id: Optional[str] = None,
        restore_previous: bool = True,
    ) -> tuple[PageRecord, int, int]:
        """
        Clean (or re-clean after moving/resizing) a selected text region.
        When `restore_previous` is True for an existing region, restores original pixels
        from the old cleaned position first (bringing back any accidentally cleaned face/art)
        and then cleans strictly inside the newly adjusted box.
        """
        with project_store.project_lock(project_id):
            project = project_store.load_project(project_id)
            page = next((p for p in project.pages if p.id == page_id), None)
            if not page:
                raise FileNotFoundError(f"Page not found: {page_id}")

            pdir = project_store.ensure_dirs(project_id)
            orig_path = project_store.resolve_asset_path(project_id, page.originalFile)
            cleaned_rel = page.cleanedFile or f"cleaned/{page.id}.png"
            cleaned_path = project_store.resolve_asset_path(project_id, cleaned_rel)

            orig_bgr = cv2.imread(str(orig_path), cv2.IMREAD_COLOR)
            if orig_bgr is None:
                raise RuntimeError("Failed to load original page image")

            # Snapshot current cleaned layer for Undo/Redo BEFORE modifying pixels
            self._push_cleanup_snapshot(project_id, page_id, cleaned_path, orig_bgr)

            target_reg = next((r for r in page.regions if r.id == region_id), None) if region_id else None

            # Step 1: If re-cleaning an adjusted existing box, restore original art from old cleaned area first!
            if restore_previous and target_reg is not None and cleaned_path.exists():
                old_box = target_reg.cleanedBox or target_reg.box
                old_mask_path = (
                    project_store.resolve_asset_path(project_id, target_reg.maskFile)
                    if target_reg.maskFile
                    else None
                )
                restore_region_from_original(orig_path, cleaned_path, old_box, old_mask_path)

            base_bgr = (
                cv2.imread(str(cleaned_path), cv2.IMREAD_COLOR)
                if cleaned_path.exists()
                else orig_bgr.copy()
            )
            if base_bgr is None:
                base_bgr = orig_bgr.copy()

            # Step 2: Clean strictly inside the newly positioned/sized box
            h, w = base_bgr.shape[:2]
            x1 = max(0, int(round(box.x)))
            y1 = max(0, int(round(box.y)))
            x2 = min(w, int(round(box.x + box.w)))
            y2 = min(h, int(round(box.y + box.h)))
            crop = base_bgr[y1:y2, x1:x2]
            new_mask, _ = _estimate_ink_mask_in_crop(crop)

            cleaned = self._inpainter.inpaint_region(base_bgr, box, mask=new_mask, mode=mode)
            _write_png_atomic(cleaned_path, cleaned)
            self._store_cleaned_pixels(project_id, page_id, orig_bgr, orig_path, cleaned, cleaned_path)
            page.cleanedFile = cleaned_rel

            if target_reg is not None:
                target_reg.box = box.model_copy()
                target_reg.cleanedBox = box.model_copy()
                # Save updated padded mask so future adjustments/restores stay accurate
                mask_rel = target_reg.maskFile or f"masks/{target_reg.id}.png"
                mask_path = project_store.resolve_asset_path(project_id, mask_rel)
                mx1, my1 = max(0, x1 - 6), max(0, y1 - 6)
                mx2, my2 = min(w, x2 + 6), min(h, y2 + 6)
                padded_mask = np.zeros((max(1, my2 - my1), max(1, mx2 - mx1)), dtype=np.uint8)
                mh, mw = new_mask.shape[:2]
                paste_h = min(mh, max(0, y2 - y1))
                paste_w = min(mw, max(0, x2 - x1))
                if paste_h > 0 and paste_w > 0:
                    padded_mask[
                        y1 - my1 : y1 - my1 + paste_h,
                        x1 - mx1 : x1 - mx1 + paste_w,
                    ] = new_mask[:paste_h, :paste_w]
                _write_png_atomic(mask_path, padded_mask)
                target_reg.maskFile = mask_rel

                # Also run local OCR if englishText is empty (e.g., freshly drawn Add Box)
                if not target_reg.englishText.strip():
                    orig_crop = orig_bgr[y1:y2, x1:x2]
                    ocr_res = self._ocr.recognize(orig_crop)
                    target_reg.englishText = ocr_res.text
                    target_reg.ocrConfidence = ocr_res.confidence

            project_store.save_project(project)
            project_store.invalidate_previews(project_id, cleaned_rel)
            u_depth, r_depth = self.get_cleanup_history_depth(project_id, page_id)
            return page, u_depth, r_depth

    def restore_region_art_only(
        self,
        project_id: str,
        page_id: str,
        region_id: str,
    ) -> tuple[PageRecord, int, int]:
        """Restore original pixels under a region WITHOUT deleting the region or its Burmese text."""
        with project_store.project_lock(project_id):
            project = project_store.load_project(project_id)
            page = next((p for p in project.pages if p.id == page_id), None)
            if not page:
                raise FileNotFoundError(f"Page not found: {page_id}")
            region = next((r for r in page.regions if r.id == region_id), None)
            if not region:
                raise FileNotFoundError(f"Region not found: {region_id}")

            pdir = project_store.ensure_dirs(project_id)
            orig_path = project_store.resolve_asset_path(project_id, page.originalFile)
            orig_bgr = cv2.imread(str(orig_path), cv2.IMREAD_COLOR)
            if orig_bgr is None:
                raise RuntimeError("Failed to load original page image")

            if page.cleanedFile:
                cleaned_path = project_store.resolve_asset_path(project_id, page.cleanedFile)
                if cleaned_path.exists():
                    self._push_cleanup_snapshot(project_id, page_id, cleaned_path, orig_bgr)
                    old_box = region.cleanedBox or region.box
                    mask_path = (
                        project_store.resolve_asset_path(project_id, region.maskFile)
                        if region.maskFile
                        else None
                    )
                    restore_region_from_original(orig_path, cleaned_path, old_box, mask_path)
                    # Also restore inside current box if user moved it slightly
                    if region.cleanedBox is not None:
                        restore_region_from_original(orig_path, cleaned_path, region.box, None)
                    self._invalidate_pixel_cache(project_id, page_id)
                    project_store.invalidate_previews(project_id, page.cleanedFile)

            region.cleanedBox = None
            project_store.save_project(project)
            u_depth, r_depth = self.get_cleanup_history_depth(project_id, page_id)
            return page, u_depth, r_depth

    def restore_and_delete_region(
        self,
        project_id: str,
        page_id: str,
        region_id: str,
    ) -> ProjectData:
        """Restore original pixels under a deleted region, keeping pixel cache, undo stack, and previews in sync."""
        with project_store.project_lock(project_id):
            project = project_store.load_project(project_id)
            page = next((p for p in project.pages if p.id == page_id), None)
            if not page:
                raise FileNotFoundError(f"Page not found: {page_id}")
            region = next((r for r in page.regions if r.id == region_id), None)
            if not region:
                raise FileNotFoundError(f"Region not found: {region_id}")

            if page.cleanedFile:
                orig_path = project_store.resolve_asset_path(project_id, page.originalFile)
                cleaned_path = project_store.resolve_asset_path(project_id, page.cleanedFile)
                if cleaned_path.exists():
                    orig_bgr = cv2.imread(str(orig_path), cv2.IMREAD_COLOR)
                    if orig_bgr is not None:
                        self._push_cleanup_snapshot(project_id, page_id, cleaned_path, orig_bgr)
                    target_box = region.cleanedBox or region.box
                    mask_path = (
                        project_store.resolve_asset_path(project_id, region.maskFile)
                        if region.maskFile
                        else None
                    )
                    restore_region_from_original(orig_path, cleaned_path, target_box, mask_path)
                    self._invalidate_pixel_cache(project_id, page_id)
                    project_store.invalidate_previews(project_id, page.cleanedFile)

            region.deleted = True
            return project_store.save_project(project)

    def apply_manual_cleanup(
        self,
        project_id: str,
        page_id: str,
        shape: str = "brush",
        mode: str = "white",
        points: Optional[list[tuple[float, float]]] = None,
        radius: float = 20.0,
        box: Optional[BoundingBox] = None,
    ) -> tuple[PageRecord, int, int]:
        with project_store.project_lock(project_id):
            project = project_store.load_project(project_id)
            page = next((p for p in project.pages if p.id == page_id), None)
            if not page:
                raise FileNotFoundError(f"Page not found: {page_id}")

            pdir = project_store.ensure_dirs(project_id)
            orig_path = project_store.resolve_asset_path(project_id, page.originalFile)
            cleaned_rel = page.cleanedFile or f"cleaned/{page.id}.png"
            cleaned_path = project_store.resolve_asset_path(project_id, cleaned_rel)

            orig_bgr, base_bgr = self._load_page_pixels(project_id, page_id, orig_path, cleaned_path)

            self._push_cleanup_snapshot(project_id, page_id, cleaned_path, orig_bgr)

            updated_bgr = apply_manual_cleanup(
                orig_bgr=orig_bgr,
                cleaned_bgr=base_bgr,
                shape=shape,
                mode=mode,
                points=points,
                radius=radius,
                box=box,
                inpainter=self._inpainter,
            )
            _write_png_atomic(cleaned_path, updated_bgr)
            self._store_cleaned_pixels(
                project_id, page_id, orig_bgr, orig_path, updated_bgr, cleaned_path
            )
            page.cleanedFile = cleaned_rel
            project_store.save_project(project)
            project_store.invalidate_previews(project_id, cleaned_rel)
            u_depth, r_depth = self.get_cleanup_history_depth(project_id, page_id)
            return page, u_depth, r_depth

    def undo_manual_cleanup(self, project_id: str, page_id: str) -> tuple[PageRecord, int, int]:
        with project_store.project_lock(project_id):
            project = project_store.load_project(project_id)
            page = next((p for p in project.pages if p.id == page_id), None)
            if not page:
                raise FileNotFoundError(f"Page not found: {page_id}")

            key = (project_id, page_id)
            undo_stack = self._cleanup_undo.get(key) or []
            if not undo_stack:
                u_depth, r_depth = self.get_cleanup_history_depth(project_id, page_id)
                return page, u_depth, r_depth

            cleaned_rel = page.cleanedFile or f"cleaned/{page.id}.png"
            cleaned_path = project_store.resolve_asset_path(project_id, cleaned_rel)

            # Save current state onto Redo stack before restoring previous snapshot
            if cleaned_path.exists():
                redo_stack = self._cleanup_redo.setdefault(key, [])
                redo_stack.append(cleaned_path.read_bytes())
                if len(redo_stack) > 20:
                    del redo_stack[:-20]

            prev_bytes = undo_stack.pop()
            _write_png_atomic(cleaned_path, prev_bytes)
            self._invalidate_pixel_cache(project_id, page_id)
            page.cleanedFile = cleaned_rel
            project_store.save_project(project)
            project_store.invalidate_previews(project_id, cleaned_rel)
            u_depth, r_depth = self.get_cleanup_history_depth(project_id, page_id)
            return page, u_depth, r_depth

    def redo_manual_cleanup(self, project_id: str, page_id: str) -> tuple[PageRecord, int, int]:
        with project_store.project_lock(project_id):
            project = project_store.load_project(project_id)
            page = next((p for p in project.pages if p.id == page_id), None)
            if not page:
                raise FileNotFoundError(f"Page not found: {page_id}")

            key = (project_id, page_id)
            redo_stack = self._cleanup_redo.get(key) or []
            if not redo_stack:
                u_depth, r_depth = self.get_cleanup_history_depth(project_id, page_id)
                return page, u_depth, r_depth

            cleaned_rel = page.cleanedFile or f"cleaned/{page.id}.png"
            cleaned_path = project_store.resolve_asset_path(project_id, cleaned_rel)

            # Save current state back onto Undo stack before re-applying Redo snapshot
            if cleaned_path.exists():
                undo_stack = self._cleanup_undo.setdefault(key, [])
                undo_stack.append(cleaned_path.read_bytes())
                if len(undo_stack) > 20:
                    del undo_stack[:-20]

            next_bytes = redo_stack.pop()
            _write_png_atomic(cleaned_path, next_bytes)
            self._invalidate_pixel_cache(project_id, page_id)
            page.cleanedFile = cleaned_rel
            project_store.save_project(project)
            project_store.invalidate_previews(project_id, cleaned_rel)
            u_depth, r_depth = self.get_cleanup_history_depth(project_id, page_id)
            return page, u_depth, r_depth


orchestrator = PipelineOrchestrator()
