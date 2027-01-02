from __future__ import annotations

import os
import time
from pathlib import Path
from typing import Optional


def atomic_replace(
    src: str | Path,
    dst: str | Path,
    attempts: int = 12,
    base_delay: float = 0.025,
) -> None:
    """Replace dst with src, retrying briefly on transient Windows file locks (WinError 5/32)."""
    last_exc: Optional[OSError] = None
    for i in range(max(1, attempts)):
        try:
            os.replace(src, dst)
            return
        except OSError as exc:
            winerr = getattr(exc, "winerror", None)
            if not isinstance(exc, PermissionError) and winerr not in (5, 32):
                raise
            last_exc = exc
            if i < attempts - 1:
                time.sleep(min(0.25, base_delay * (i + 1)))
    if last_exc is not None:
        raise last_exc


def get_data_dir() -> Path:
    env_dir = (
        os.environ.get("MANGO_DATA_DIR", "").strip()
        or os.environ.get("MANGABURMA_DATA_DIR", "").strip()
    )
    if env_dir:
        path = Path(env_dir)
    else:
        path = Path(__file__).resolve().parent.parent.parent / ".local_data"
    path.mkdir(parents=True, exist_ok=True)
    return path


DATA_DIR = get_data_dir()
PROJECTS_DIR = DATA_DIR / "projects"
MODELS_DIR = DATA_DIR / "models"
EXPORTS_DIR = DATA_DIR / "exports"

for _d in (PROJECTS_DIR, MODELS_DIR, EXPORTS_DIR):
    _d.mkdir(parents=True, exist_ok=True)

LOCAL_TOKEN = (
    os.environ.get("MANGO_TOKEN", "").strip()
    or os.environ.get("MANGABURMA_TOKEN", "").strip()
)
