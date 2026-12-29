from __future__ import annotations

import os
from pathlib import Path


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
