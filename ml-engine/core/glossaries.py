from __future__ import annotations

import json
import os
import tempfile
import threading
import uuid
from datetime import datetime, timezone
from pathlib import Path
from typing import Optional

from core.config import DATA_DIR, atomic_replace
from core.schemas import GlossaryEntry, SeriesGlossary


def _now_iso() -> str:
    return datetime.now(timezone.utc).isoformat()


class SeriesGlossaryStore:
    """
    Persistent local store for reusable Series Glossaries (e.g., 'Detective Conan')
    shared across multiple chapters under %LOCALAPPDATA%/com.mango.studio/series_glossaries.json.
    """

    def __init__(self, path: Optional[Path] = None) -> None:
        self._path = path or (DATA_DIR / "series_glossaries.json")
        self._lock = threading.RLock()

    def _load_all(self) -> list[SeriesGlossary]:
        with self._lock:
            if not self._path.exists():
                return []
            try:
                raw = json.loads(self._path.read_text(encoding="utf-8"))
                if not isinstance(raw, list):
                    return []
                return [SeriesGlossary.model_validate(item) for item in raw]
            except Exception:
                return []

    def _save_all(self, items: list[SeriesGlossary]) -> None:
        with self._lock:
            self._path.parent.mkdir(parents=True, exist_ok=True)
            payload = json.dumps([it.model_dump() for it in items], ensure_ascii=False, indent=2)
            fd, tmp = tempfile.mkstemp(dir=str(self._path.parent), suffix=".json")
            os.close(fd)
            try:
                Path(tmp).write_text(payload, encoding="utf-8")
                atomic_replace(tmp, self._path)
            except Exception:
                if os.path.exists(tmp):
                    os.unlink(tmp)
                raise

    def list_series(self) -> list[SeriesGlossary]:
        items = self._load_all()
        items.sort(key=lambda s: s.updatedAt or "", reverse=True)
        return items

    def get_series(self, series_id: Optional[str]) -> Optional[SeriesGlossary]:
        if not series_id:
            return None
        for item in self._load_all():
            if item.id == series_id:
                return item
        return None

    def create_series(
        self,
        name: str,
        entries: Optional[list[GlossaryEntry]] = None,
        keep_names_in_english: bool = False,
    ) -> SeriesGlossary:
        items = self._load_all()
        rec = SeriesGlossary(
            id=uuid.uuid4().hex[:10],
            name=name.strip() or "Untitled Series",
            keepNamesInEnglish=keep_names_in_english,
            entries=entries or [],
            updatedAt=_now_iso(),
        )
        items.append(rec)
        self._save_all(items)
        return rec

    def upsert_series(self, series: SeriesGlossary) -> SeriesGlossary:
        items = self._load_all()
        series.name = series.name.strip() or "Untitled Series"
        series.updatedAt = _now_iso()
        replaced = False
        for i, existing in enumerate(items):
            if existing.id == series.id:
                items[i] = series
                replaced = True
                break
        if not replaced:
            items.append(series)
        self._save_all(items)
        return series

    def delete_series(self, series_id: str) -> bool:
        items = self._load_all()
        kept = [it for it in items if it.id != series_id]
        if len(kept) == len(items):
            return False
        self._save_all(kept)
        return True


def merge_glossaries(
    series_entries: list[GlossaryEntry],
    chapter_entries: list[GlossaryEntry],
) -> list[GlossaryEntry]:
    """Merge shared Series Glossary entries with chapter-specific overrides (chapter wins)."""
    by_key: dict[str, GlossaryEntry] = {}
    order: list[str] = []
    for entry in [*series_entries, *chapter_entries]:
        src = entry.source.strip()
        tgt = entry.target.strip()
        if not src or not tgt:
            continue
        key = src.lower()
        if key not in by_key:
            order.append(key)
        by_key[key] = GlossaryEntry(source=src, target=tgt, note=entry.note)
    return [by_key[k] for k in order]


glossary_store = SeriesGlossaryStore()
