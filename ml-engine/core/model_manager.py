from __future__ import annotations

import asyncio
import hashlib
import os
from dataclasses import dataclass, field
from pathlib import Path
from typing import Any, Optional
import httpx

from core.config import MODELS_DIR, atomic_replace


@dataclass
class ModelSpec:
    id: str
    name: str
    filename: str
    description: str
    size_mb: float
    url: str
    builtin: bool = False
    sha256: Optional[str] = None


MODEL_SPECS: dict[str, ModelSpec] = {
    "rapidocr_en": ModelSpec(
        id="rapidocr_en",
        name="RapidOCR (ONNX Base Engine)",
        filename="builtin",
        description="Fast local ONNX PaddleOCR text detector & Chinese/English baseline recognizer (bundled).",
        size_mb=15.0,
        url="",
        builtin=True,
    ),
    "rapidocr_en_rec": ModelSpec(
        id="rapidocr_en_rec",
        name="English Comic OCR Model (PP-OCRv3 EN)",
        filename="en_PP-OCRv3_rec_infer.onnx",
        description="Dedicated English recognition model for crisp word spacing and zero CJK glitches on English manga.",
        size_mb=8.6,
        url="https://huggingface.co/SWHL/RapidOCR/resolve/main/PP-OCRv3/en_PP-OCRv3_rec_infer.onnx",
    ),
    "rapidocr_ja_rec": ModelSpec(
        id="rapidocr_ja_rec",
        name="Japanese Comic OCR Model (PP-OCRv3 JA)",
        filename="japan_PP-OCRv3_rec_infer.onnx",
        description="Dedicated Japanese recognition model (Hiragana, Katakana & Kanji) for raw Japanese manga.",
        size_mb=11.2,
        url="https://huggingface.co/SWHL/RapidOCR/resolve/main/PP-OCRv3/japan_PP-OCRv3_rec_infer.onnx",
    ),
    "comic_text_detector": ModelSpec(
        id="comic_text_detector",
        name="Comic Text Detector (ONNX)",
        filename="comictextdetector.pt.onnx",
        description="Neural speech-bubble bounding box and pixel-accurate text mask detector.",
        size_mb=95.0,
        url="https://github.com/zyddnys/manga-image-translator/releases/download/beta-0.3/comictextdetector.pt.onnx",
    ),
    "lama_inpainter": ModelSpec(
        id="lama_inpainter",
        name="LaMa Inpainter (ONNX)",
        filename="lama_fp32.onnx",
        description="Neural inpainting model for cleaning text over gradients, screentones, and art.",
        size_mb=198.0,
        url="https://huggingface.co/Carve/LaMa-ONNX/resolve/main/lama_fp32.onnx",
    ),
}


@dataclass
class DownloadState:
    status: str = "idle"  # idle | downloading | verifying | done | error | cancelled
    downloaded_bytes: int = 0
    total_bytes: int = 0
    progress: float = 0.0
    error: Optional[str] = None
    cancel_event: asyncio.Event = field(default_factory=asyncio.Event)


class ModelManager:
    def __init__(self, models_dir: Path = MODELS_DIR) -> None:
        self.models_dir = models_dir
        self.models_dir.mkdir(parents=True, exist_ok=True)
        self._states: dict[str, DownloadState] = {}
        self._tasks: dict[str, asyncio.Task[None]] = {}

    def get_model_path(self, model_id: str) -> Optional[Path]:
        spec = MODEL_SPECS.get(model_id)
        if not spec or spec.builtin:
            return None
        path = self.models_dir / spec.filename
        return path if path.exists() and path.stat().st_size > 1024 * 1024 else None

    def is_installed(self, model_id: str) -> bool:
        spec = MODEL_SPECS.get(model_id)
        if not spec:
            return False
        if spec.builtin:
            return True
        return self.get_model_path(model_id) is not None

    def list_status(self) -> list[dict[str, Any]]:
        result = []
        for spec in MODEL_SPECS.values():
            path = None if spec.builtin else (self.models_dir / spec.filename)
            installed = self.is_installed(spec.id)
            file_bytes = path.stat().st_size if (path and path.exists()) else 0
            state = self._states.get(spec.id)
            result.append(
                {
                    "id": spec.id,
                    "name": spec.name,
                    "description": spec.description,
                    "sizeMb": spec.size_mb,
                    "installed": installed,
                    "builtin": spec.builtin,
                    "fileBytes": file_bytes,
                    "path": str(path) if path else "bundled",
                    "downloadStatus": state.status if state else ("done" if installed else "idle"),
                    "progress": state.progress if state else (1.0 if installed else 0.0),
                    "downloadedBytes": state.downloaded_bytes if state else file_bytes,
                    "totalBytes": state.total_bytes if state else int(spec.size_mb * 1024 * 1024),
                    "error": state.error if state else None,
                }
            )
        return result

    async def start_download(self, model_id: str) -> dict[str, Any]:
        spec = MODEL_SPECS.get(model_id)
        if not spec:
            raise ValueError(f"Unknown model id: {model_id}")
        if spec.builtin or self.is_installed(model_id):
            return {"id": model_id, "status": "done"}
        existing = self._tasks.get(model_id)
        if existing and not existing.done():
            return {"id": model_id, "status": "downloading"}

        state = DownloadState(status="downloading")
        self._states[model_id] = state
        task = asyncio.create_task(self._download_worker(spec, state))
        self._tasks[model_id] = task
        return {"id": model_id, "status": "downloading"}

    def cancel_download(self, model_id: str) -> bool:
        state = self._states.get(model_id)
        task = self._tasks.get(model_id)
        cancelled = False
        if state and state.status == "downloading":
            state.cancel_event.set()
            state.status = "cancelled"
            cancelled = True
        if task and not task.done():
            task.cancel()
            cancelled = True
        return cancelled

    async def delete_model(self, model_id: str) -> bool:
        spec = MODEL_SPECS.get(model_id)
        if not spec or spec.builtin:
            return False
        self.cancel_download(model_id)
        task = self._tasks.pop(model_id, None)
        if task and not task.done():
            task.cancel()
            try:
                await asyncio.wait_for(task, timeout=3.0)
            except (asyncio.CancelledError, Exception):
                pass
        target = self.models_dir / spec.filename
        if target.exists():
            target.unlink(missing_ok=True)
        part = self.models_dir / f"{spec.filename}.part"
        if part.exists():
            part.unlink(missing_ok=True)
        self._states.pop(model_id, None)
        return True

    async def _download_worker(self, spec: ModelSpec, state: DownloadState) -> None:
        target = self.models_dir / spec.filename
        part = self.models_dir / f"{spec.filename}.part"
        hasher = hashlib.sha256()
        try:
            timeout = httpx.Timeout(connect=30.0, read=60.0, write=30.0, pool=30.0)
            async with httpx.AsyncClient(follow_redirects=True, timeout=timeout) as client:
                async with client.stream("GET", spec.url) as resp:
                    resp.raise_for_status()
                    total = int(resp.headers.get("content-length", "0") or "0")
                    state.total_bytes = total or int(spec.size_mb * 1024 * 1024)
                    with open(part, "wb") as fp:
                        async for chunk in resp.aiter_bytes(chunk_size=256 * 1024):
                            if state.cancel_event.is_set():
                                raise asyncio.CancelledError("Cancelled by user")
                            fp.write(chunk)
                            hasher.update(chunk)
                            state.downloaded_bytes += len(chunk)
                            if state.total_bytes > 0:
                                state.progress = min(0.99, state.downloaded_bytes / state.total_bytes)

            state.status = "verifying"
            digest = hasher.hexdigest()
            if spec.sha256 and digest.lower() != spec.sha256.lower():
                raise ValueError(f"Checksum mismatch for {spec.filename}: got {digest}")

            atomic_replace(part, target)
            state.progress = 1.0
            state.status = "done"
        except asyncio.CancelledError:
            if part.exists():
                part.unlink(missing_ok=True)
            state.status = "cancelled"
        except Exception as exc:
            if part.exists():
                part.unlink(missing_ok=True)
            state.status = "error"
            state.error = str(exc)


model_manager = ModelManager()
