from __future__ import annotations

import io
import json
import os
import re
import shutil
import tempfile
import uuid
import zipfile
from datetime import datetime, timezone
from pathlib import Path
from typing import Iterable, Optional
from PIL import Image

from core.config import PROJECTS_DIR
from core.schemas import PageRecord, ProjectData, ProjectSummary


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
                os.replace(tmp, thumb_path)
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

        src_mtime = src_path.stat().st_mtime
        if preview_path.exists() and preview_path.stat().st_mtime >= src_mtime:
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
                os.replace(tmp, preview_path)
            except OSError:
                if os.path.exists(tmp):
                    os.unlink(tmp)
                if preview_path.exists() and preview_path.stat().st_size > 100:
                    return preview_path
                raise
        return preview_path

    def invalidate_previews(self, project_id: str, rel_path: str) -> None:
        """Delete cached WebP previews for rel_path so rapid edits immediately refresh."""
        pdir = self.ensure_dirs(project_id)
        safe_key = re.sub(r"[^a-zA-Z0-9._\-]", "_", rel_path)
        prev_dir = pdir / "previews"
        if prev_dir.exists():
            for fp in prev_dir.glob(f"{safe_key}_*.webp"):
                fp.unlink(missing_ok=True)

    def warm_project_previews(self, project_id: str, max_dim: int = 1600) -> None:
        """Background warmer: pre-generate thumbnails & <=1600px previews so page clicks are instant."""
        try:
            project = self.load_project(project_id)
        except Exception:
            return
        for page in project.pages:
            try:
                self.get_or_create_thumbnail(project_id, page.id, max_width=280)
                if page.cleanedFile:
                    self.get_or_create_preview(project_id, page.cleanedFile, max_dim=max_dim)
                self.get_or_create_preview(project_id, page.originalFile, max_dim=max_dim)
            except Exception:
                continue

    def create_project(self, name: str, reading_direction: str = "rtl") -> ProjectData:
        pid = uuid.uuid4().hex[:12]
        self.ensure_dirs(pid)
        ts = now_iso()
        data = ProjectData(
            id=pid,
            name=name.strip() or "Untitled Chapter",
            createdAt=ts,
            updatedAt=ts,
            readingDirection="ltr" if reading_direction == "ltr" else "rtl",
        )
        self.save_project(data)
        return data

    def save_project(self, data: ProjectData) -> ProjectData:
        pdir = self.ensure_dirs(data.id)
        data.updatedAt = now_iso()
        target = pdir / "project.json"
        payload = data.model_dump_json(indent=2)
        fd, tmp_path = tempfile.mkstemp(dir=str(pdir), prefix="project_", suffix=".tmp")
        try:
            with os.fdopen(fd, "w", encoding="utf-8") as fp:
                fp.write(payload)
            os.replace(tmp_path, target)
        except Exception:
            if os.path.exists(tmp_path):
                os.unlink(tmp_path)
            raise
        return data

    def load_project(self, project_id: str) -> ProjectData:
        path = self.project_json_path(project_id)
        if not path.exists():
            raise FileNotFoundError(f"Project not found: {project_id}")
        raw = path.read_text(encoding="utf-8")
        return ProjectData.model_validate_json(raw)

    def list_projects(self) -> list[ProjectSummary]:
        summaries: list[ProjectSummary] = []
        if not self.root.exists():
            return summaries
        for child in self.root.iterdir():
            if not child.is_dir():
                continue
            pfile = child / "project.json"
            if not pfile.exists():
                continue
            try:
                data = ProjectData.model_validate_json(pfile.read_text(encoding="utf-8"))
                translated = sum(1 for p in data.pages if p.status in ("review", "done"))
                first = data.pages[0] if data.pages else None
                summaries.append(
                    ProjectSummary(
                        id=data.id,
                        name=data.name,
                        createdAt=data.createdAt,
                        updatedAt=data.updatedAt,
                        pageCount=len(data.pages),
                        translatedCount=translated,
                        coverPageId=first.id if first else None,
                        coverFile=first.originalFile if first else None,
                    )
                )
            except Exception:
                continue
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

        extracted_images: list[tuple[str, bytes]] = []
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
                        extracted_images.append((Path(m).name, zf.read(m)))
            elif ext in IMAGE_EXTENSIONS:
                extracted_images.append((Path(raw_name).name, content))

        extracted_images.sort(key=lambda item: natural_sort_key(item[0]))

        start_idx = len(project.pages)
        for offset, (filename, img_bytes) in enumerate(extracted_images):
            page_id = uuid.uuid4().hex[:10]
            with Image.open(io.BytesIO(img_bytes)) as im:
                im = im.convert("RGB")
                width, height = im.size
                ext = Path(filename).suffix.lower()
                if ext not in (".png", ".jpg", ".jpeg", ".webp"):
                    ext = ".png"
                stored_name = f"{page_id}{ext}"
                out_path = originals_dir / stored_name
                if ext == ".png":
                    im.save(out_path, format="PNG")
                elif ext == ".webp":
                    im.save(out_path, format="WEBP", quality=95)
                else:
                    im.save(out_path, format="JPEG", quality=95)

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
                    collected.append((child.name, child.read_bytes()))
            elif p.is_file():
                ext = p.suffix.lower()
                if ext in IMAGE_EXTENSIONS or ext in (".zip", ".cbz"):
                    collected.append((p.name, p.read_bytes()))
        return self.add_image_bytes(project_id, collected)

    def resolve_asset_path(self, project_id: str, rel_path: str) -> Path:
        pdir = self.project_dir(project_id).resolve()
        candidate = (pdir / rel_path).resolve()
        if not str(candidate).startswith(str(pdir)):
            raise ValueError("Invalid asset path traversal")
        return candidate

    def delete_page(self, project_id: str, page_id: str) -> ProjectData:
        project = self.load_project(project_id)
        remaining: list[PageRecord] = []
        for page in project.pages:
            if page.id == page_id:
                for rel in [page.originalFile, page.cleanedFile, f"thumbs/{page.id}.webp"]:
                    if rel:
                        fp = self.resolve_asset_path(project_id, rel)
                        if fp.exists():
                            fp.unlink(missing_ok=True)
                for reg in page.regions:
                    if reg.maskFile:
                        mp = self.resolve_asset_path(project_id, reg.maskFile)
                        if mp.exists():
                            mp.unlink(missing_ok=True)
                continue
            remaining.append(page)
        for idx, page in enumerate(remaining):
            page.index = idx
        project.pages = remaining
        return self.save_project(project)

    def reorder_pages(self, project_id: str, page_ids: list[str]) -> ProjectData:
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
