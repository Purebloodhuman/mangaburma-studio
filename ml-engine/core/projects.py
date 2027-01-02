from __future__ import annotations

import io
import json
import os
import re
import shutil
import tempfile
import threading
import uuid
import zipfile
from concurrent.futures import ThreadPoolExecutor
from datetime import datetime, timezone
from pathlib import Path
from typing import Callable, Iterable, Optional
import numpy as np
from PIL import Image, ImageOps

from core.config import PROJECTS_DIR, atomic_replace
from core.languages import LanguageCode, get_language_spec
from core.schemas import AutoFitMode, PageRecord, ProjectData, ProjectSummary


IMAGE_EXTENSIONS = {".png", ".jpg", ".jpeg", ".webp", ".bmp"}


def now_iso() -> str:
    return datetime.now(timezone.utc).isoformat()


def natural_sort_key(text: str) -> list[object]:
    parts = re.split(r"(\d+)", text.lower())
    return [int(p) if p.isdigit() else p for p in parts]


def safe_filename(name: str) -> str:
    stem = Path(name).name
    cleaned = re.sub(r"[^a-zA-Z0-9._\- ]+", "_", stem).strip()
    return cleaned or f"page_{uuid.uuid4().hex[:8]}.png"


class ProjectStore:
    def __init__(self, root: Path = PROJECTS_DIR) -> None:
        self.root = root
        self.root.mkdir(parents=True, exist_ok=True)
        # mtime-keyed cache of ProjectSummary so Home screen doesn't re-parse every project.json
        self._summary_cache: dict[str, tuple[float, ProjectSummary]] = {}
        self._locks_guard = threading.Lock()
        self._project_locks: dict[str, threading.RLock] = {}

    def project_lock(self, project_id: str) -> threading.RLock:
        with self._locks_guard:
            lock = self._project_locks.get(project_id)
            if lock is None:
                lock = threading.RLock()
                self._project_locks[project_id] = lock
            return lock

    def project_dir(self, project_id: str) -> Path:
        safe_id = re.sub(r"[^a-zA-Z0-9_\-]", "", project_id)
        if not safe_id:
            raise ValueError("Invalid project id")
        return self.root / safe_id

    def project_json_path(self, project_id: str) -> Path:
        return self.project_dir(project_id) / "project.json"

    def ensure_dirs(self, project_id: str) -> Path:
        pdir = self.project_dir(project_id)
        for sub in ("originals", "cleaned", "masks", "thumbs", "previews"):
            (pdir / sub).mkdir(parents=True, exist_ok=True)
        return pdir

    def get_or_create_thumbnail(
        self, project_id: str, page_id: str, max_width: int = 280
    ) -> Path:
        """Generate once and cache a tiny ~15KB WebP thumbnail for silky sidebar scrolling."""
        if not re.fullmatch(r"[a-zA-Z0-9_\-]+", page_id):
            raise ValueError(f"Invalid page_id: {page_id}")
        pdir = self.ensure_dirs(project_id)
        thumb_path = pdir / "thumbs" / f"{page_id}.webp"
        if thumb_path.exists() and thumb_path.stat().st_size > 100:
            return thumb_path

        project = self.load_project(project_id)
        page = next((p for p in project.pages if p.id == page_id), None)
        if not page:
            raise FileNotFoundError(f"Page not found: {page_id}")
        orig_path = self.resolve_asset_path(project_id, page.originalFile)
        if not orig_path.exists():
            raise FileNotFoundError(f"Original image missing: {page.originalFile}")

        with Image.open(orig_path) as im:
            im = im.convert("RGB")
            if im.width > max_width:
                ratio = max_width / float(im.width)
                im = im.resize(
                    (max_width, max(1, int(round(im.height * ratio)))),
                    Image.Resampling.LANCZOS,
                )
            fd, tmp = tempfile.mkstemp(dir=str(thumb_path.parent), suffix=".webp")
            os.close(fd)
            try:
                im.save(tmp, format="WEBP", quality=80, method=3)
                atomic_replace(tmp, thumb_path)
            except OSError:
                if os.path.exists(tmp):
                    os.unlink(tmp)
                if thumb_path.exists() and thumb_path.stat().st_size > 100:
                    return thumb_path
                raise
        return thumb_path

    def get_or_create_preview(
        self, project_id: str, rel_path: str, max_dim: int = 1600
    ) -> Path:
        """Return a cached <=max_dim WebP preview invalidated automatically by source mtime."""
        src_path = self.resolve_asset_path(project_id, rel_path)
        if not src_path.exists() or not src_path.is_file():
            raise FileNotFoundError(f"Asset not found: {rel_path}")

        pdir = self.ensure_dirs(project_id)
        safe_key = re.sub(r"[^a-zA-Z0-9._\-]", "_", rel_path)
        preview_path = pdir / "previews" / f"{safe_key}_{max_dim}.webp"

        src_mtime_ns = src_path.stat().st_mtime_ns
        if preview_path.exists() and preview_path.stat().st_mtime_ns > src_mtime_ns:
            return preview_path

        with Image.open(src_path) as im:
            w, h = im.size
            if max(w, h) <= max_dim:
                return src_path
            scale = max_dim / float(max(w, h))
            # BILINEAR + WebP method=0 is ~4x faster on 4K scans while staying razor-sharp for editing
            resized = im.convert("RGB").resize(
                (max(1, int(round(w * scale))), max(1, int(round(h * scale)))),
                Image.Resampling.BILINEAR,
            )
            fd, tmp = tempfile.mkstemp(dir=str(preview_path.parent), suffix=".webp")
            os.close(fd)
            try:
                resized.save(tmp, format="WEBP", quality=85, method=0)
                atomic_replace(tmp, preview_path)
            except OSError:
                if os.path.exists(tmp):
                    try:
                        os.unlink(tmp)
                    except OSError:
                        pass
                if (
                    preview_path.exists()
                    and preview_path.stat().st_size > 100
                    and preview_path.stat().st_mtime_ns > src_mtime_ns
                ):
                    return preview_path
                return src_path
        return preview_path

    def invalidate_previews(self, project_id: str, rel_path: str) -> None:
        """Delete cached WebP previews for rel_path so rapid edits immediately refresh."""
        pdir = self.ensure_dirs(project_id)
        safe_key = re.sub(r"[^a-zA-Z0-9._\-]", "_", rel_path)
        prev_dir = pdir / "previews"
        if prev_dir.exists():
            for fp in prev_dir.glob(f"{safe_key}_*.webp"):
                try:
                    fp.unlink(missing_ok=True)
                except OSError:
                    pass

    def warm_project_previews(self, project_id: str, max_dim: int = 1600) -> None:
        """Background warmer: pre-generate thumbnails & <=1600px previews in parallel across 4 threads."""
        try:
            project = self.load_project(project_id)
        except Exception:
            return

        def _warm_one(page: PageRecord) -> None:
            try:
                self.get_or_create_thumbnail(project_id, page.id, max_width=280)
                if page.cleanedFile:
                    self.get_or_create_preview(project_id, page.cleanedFile, max_dim=max_dim)
                self.get_or_create_preview(project_id, page.originalFile, max_dim=max_dim)
            except Exception:
                pass

        with ThreadPoolExecutor(max_workers=4) as pool:
            list(pool.map(_warm_one, project.pages))

    def create_project(
        self,
        name: str,
        reading_direction: str = "rtl",
        default_fit_mode: AutoFitMode = "balanced",
        source_language: LanguageCode = "en",
        target_language: LanguageCode = "my",
    ) -> ProjectData:
        pid = uuid.uuid4().hex[:12]
        self.ensure_dirs(pid)
        ts = now_iso()
        src_spec = get_language_spec(source_language, default="en")
        tgt_spec = get_language_spec(target_language, default="my")
        data = ProjectData(
            id=pid,
            name=name.strip() or "Untitled Chapter",
            createdAt=ts,
            updatedAt=ts,
            readingDirection="ltr" if reading_direction == "ltr" else "rtl",
            sourceLanguage=src_spec.code,
            targetLanguage=tgt_spec.code,
        )
        data.defaultStyle.fitMode = default_fit_mode
        data.defaultStyle.fontFamily = tgt_spec.default_font
        data.defaultStyle.lineHeight = tgt_spec.default_line_height
        self.save_project(data)
        return data

    def save_project(self, data: ProjectData) -> ProjectData:
        with self.project_lock(data.id):
            pdir = self.ensure_dirs(data.id)
            data.updatedAt = now_iso()
            target = pdir / "project.json"
            payload = data.model_dump_json(indent=2)
            fd, tmp_path = tempfile.mkstemp(dir=str(pdir), prefix="project_", suffix=".tmp")
            try:
                with os.fdopen(fd, "w", encoding="utf-8") as fp:
                    fp.write(payload)
                atomic_replace(tmp_path, target)
            except Exception:
                if os.path.exists(tmp_path):
                    try:
                        os.unlink(tmp_path)
                    except OSError:
                        pass
                raise
            return data

    def update_project(
        self, project_id: str, mutator: Callable[[ProjectData], None]
    ) -> ProjectData:
        with self.project_lock(project_id):
            project = self.load_project(project_id)
            mutator(project)
            return self.save_project(project)

    def load_project(self, project_id: str) -> ProjectData:
        with self.project_lock(project_id):
            path = self.project_json_path(project_id)
            if not path.exists():
                raise FileNotFoundError(f"Project not found: {project_id}")
            raw = path.read_text(encoding="utf-8")
            return ProjectData.model_validate_json(raw)

    def list_projects(self) -> list[ProjectSummary]:
        summaries: list[ProjectSummary] = []
        if not self.root.exists():
            return summaries
        seen_ids: set[str] = set()
        for child in self.root.iterdir():
            if not child.is_dir():
                continue
            pfile = child / "project.json"
            if not pfile.exists():
                continue
            try:
                mtime = pfile.stat().st_mtime
                cached = self._summary_cache.get(child.name)
                if cached and cached[0] == mtime:
                    summaries.append(cached[1])
                    seen_ids.add(child.name)
                    continue
                with self.project_lock(child.name):
                    data = ProjectData.model_validate_json(pfile.read_text(encoding="utf-8"))
                translated = sum(1 for p in data.pages if p.status in ("review", "done"))
                first = data.pages[0] if data.pages else None
                summary = ProjectSummary(
                    id=data.id,
                    name=data.name,
                    createdAt=data.createdAt,
                    updatedAt=data.updatedAt,
                    pageCount=len(data.pages),
                    translatedCount=translated,
                    coverPageId=first.id if first else None,
                    coverFile=first.originalFile if first else None,
                    sourceLanguage=data.sourceLanguage,
                    targetLanguage=data.targetLanguage,
                )
                self._summary_cache[child.name] = (mtime, summary)
                seen_ids.add(child.name)
                summaries.append(summary)
            except Exception:
                continue
        # Drop deleted projects from summary cache
        for stale in list(self._summary_cache.keys()):
            if stale not in seen_ids:
                self._summary_cache.pop(stale, None)
        summaries.sort(key=lambda s: s.updatedAt, reverse=True)
        return summaries

    def delete_project(self, project_id: str) -> None:
        pdir = self.project_dir(project_id)
        if pdir.exists():
            shutil.rmtree(pdir)

    def add_image_bytes(
        self,
        project_id: str,
        files: Iterable[tuple[str, bytes]],
    ) -> ProjectData:
        project = self.load_project(project_id)
        pdir = self.ensure_dirs(project_id)
        originals_dir = pdir / "originals"

        extracted_images: list[tuple[str, str, bytes]] = []
        for raw_name, content in files:
            ext = Path(raw_name).suffix.lower()
            if ext in (".zip", ".cbz"):
                with zipfile.ZipFile(io.BytesIO(content)) as zf:
                    members = [
                        m
                        for m in zf.namelist()
                        if not m.endswith("/")
                        and "__MACOSX" not in m
                        and Path(m).suffix.lower() in IMAGE_EXTENSIONS
                    ]
                    members.sort(key=natural_sort_key)
                    for m in members:
                        extracted_images.append((f"{raw_name}/{m}", Path(m).name, zf.read(m)))
            elif ext in IMAGE_EXTENSIONS:
                extracted_images.append((raw_name.replace("\\", "/"), Path(raw_name).name, content))

        extracted_images.sort(key=lambda item: natural_sort_key(item[0]))

        start_idx = len(project.pages)
        for offset, (_sort_key, filename, img_bytes) in enumerate(extracted_images):
            page_id = uuid.uuid4().hex[:10]
            with Image.open(io.BytesIO(img_bytes)) as im:
                pil_fmt = (im.format or "").upper()
                orientation = 1
                try:
                    exif = im.getexif()
                    orientation = int(exif.get(274, 1)) if exif else 1
                except Exception:
                    orientation = 1

                # Fast zero-reencode path (~10x faster on 4K chapters!): write original valid
                # opaque PNG/JPEG/WebP bytes verbatim when no EXIF rotation, alpha compositing,
                # or 16-bit scaling is needed.
                ext_map = {"PNG": ".png", "JPEG": ".jpg", "WEBP": ".webp"}
                has_transparency = im.mode in ("RGBA", "LA") or (
                    im.mode == "P" and "transparency" in im.info
                )
                if (
                    pil_fmt in ext_map
                    and orientation in (0, 1)
                    and im.mode in ("RGB", "L", "P")
                    and not has_transparency
                ):
                    width, height = im.size
                    ext = ext_map[pil_fmt]
                    stored_name = f"{page_id}{ext}"
                    out_path = originals_dir / stored_name
                    out_path.write_bytes(img_bytes)
                else:
                    im_t = ImageOps.exif_transpose(im)
                    if im_t.mode in ("I;16", "I;16B", "I;16L", "I"):
                        arr = np.array(im_t)
                        arr8 = np.clip(arr >> 8, 0, 255).astype(np.uint8)
                        im_fixed = Image.fromarray(arr8, mode="L").convert("RGB")
                    elif im_t.mode in ("RGBA", "LA") or (
                        im_t.mode == "P" and "transparency" in im_t.info
                    ):
                        rgba = im_t.convert("RGBA")
                        bg = Image.new("RGB", rgba.size, (255, 255, 255))
                        bg.paste(rgba, mask=rgba.split()[3])
                        im_fixed = bg
                    else:
                        im_fixed = im_t.convert("RGB")
                    width, height = im_fixed.size
                    ext = Path(filename).suffix.lower()
                    if ext not in (".png", ".jpg", ".jpeg", ".webp"):
                        ext = ".png"
                    stored_name = f"{page_id}{ext}"
                    out_path = originals_dir / stored_name
                    if ext == ".png":
                        im_fixed.save(out_path, format="PNG", compress_level=1)
                    elif ext == ".webp":
                        im_fixed.save(out_path, format="WEBP", quality=95)
                    else:
                        im_fixed.save(out_path, format="JPEG", quality=95)

            project.pages.append(
                PageRecord(
                    id=page_id,
                    index=start_idx + offset,
                    filename=safe_filename(filename),
                    width=width,
                    height=height,
                    originalFile=f"originals/{stored_name}",
                )
            )

        return self.save_project(project)

    def add_local_paths(self, project_id: str, paths: list[str]) -> ProjectData:
        collected: list[tuple[str, bytes]] = []
        for raw_path in paths:
            p = Path(raw_path)
            if not p.exists():
                continue
            if p.is_dir():
                children = [
                    c
                    for c in p.rglob("*")
                    if c.is_file() and c.suffix.lower() in IMAGE_EXTENSIONS
                ]
                children.sort(key=lambda c: natural_sort_key(str(c.relative_to(p))))
                for child in children:
                    collected.append((f"{p.name}/{child.relative_to(p).as_posix()}", child.read_bytes()))
            elif p.is_file():
                ext = p.suffix.lower()
                if ext in IMAGE_EXTENSIONS or ext in (".zip", ".cbz"):
                    collected.append((p.name, p.read_bytes()))
        return self.add_image_bytes(project_id, collected)

    def resolve_asset_path(self, project_id: str, rel_path: str) -> Path:
        pdir = self.project_dir(project_id).resolve()
        candidate = (pdir / rel_path).resolve()
        if not candidate.is_relative_to(pdir):
            raise ValueError("Invalid asset path traversal")
        return candidate

    def delete_page(self, project_id: str, page_id: str) -> ProjectData:
        with self.project_lock(project_id):
            project = self.load_project(project_id)
            remaining: list[PageRecord] = []
            for page in project.pages:
                if page.id == page_id:
                    for rel in [page.originalFile, page.cleanedFile, f"thumbs/{page.id}.webp"]:
                        if rel:
                            fp = self.resolve_asset_path(project_id, rel)
                            if fp.exists():
                                try:
                                    fp.unlink(missing_ok=True)
                                except OSError:
                                    pass
                            self.invalidate_previews(project_id, rel)
                    for reg in page.regions:
                        if reg.maskFile:
                            mp = self.resolve_asset_path(project_id, reg.maskFile)
                            if mp.exists():
                                try:
                                    mp.unlink(missing_ok=True)
                                except OSError:
                                    pass
                    continue
                remaining.append(page)
            for idx, page in enumerate(remaining):
                page.index = idx
            project.pages = remaining
            return self.save_project(project)

    def reorder_pages(self, project_id: str, page_ids: list[str]) -> ProjectData:
        with self.project_lock(project_id):
            project = self.load_project(project_id)
            by_id = {p.id: p for p in project.pages}
            ordered: list[PageRecord] = []
            for pid in page_ids:
                if pid in by_id:
                    ordered.append(by_id.pop(pid))
            ordered.extend(by_id.values())
            for idx, page in enumerate(ordered):
                page.index = idx
            project.pages = ordered
            return self.save_project(project)


project_store = ProjectStore()
