from __future__ import annotations

import zipfile
from pathlib import Path
from typing import Any

from core.schemas import ExportConfig
from exporter.common import prepare_encoded_image, sanitize_stem


def export_images_folder(
    pages: list[tuple[str, bytes]],
    out_dir: Path,
    config: ExportConfig,
    project_name: str,
) -> dict[str, Any]:
    folder_name = sanitize_stem(config.outputFilename or f"{project_name}_translated")
    target_dir = out_dir / folder_name
    target_dir.mkdir(parents=True, exist_ok=True)

    written: list[str] = []
    total_bytes = 0
    for idx, (_, raw) in enumerate(pages, start=1):
        data, ext, _, _ = prepare_encoded_image(
            raw,
            image_format=config.imageFormat,
            quality=config.quality,
            max_width=config.maxWidth,
        )
        fp = target_dir / f"{idx:03d}{ext}"
        fp.write_bytes(data)
        written.append(str(fp))
        total_bytes += len(data)

    return {
        "format": "images_folder",
        "outputPath": str(target_dir),
        "files": written,
        "pageCount": len(written),
        "totalBytes": total_bytes,
    }


def export_images_zip(
    pages: list[tuple[str, bytes]],
    out_dir: Path,
    config: ExportConfig,
    project_name: str,
) -> dict[str, Any]:
    stem = sanitize_stem(config.outputFilename or f"{project_name}_translated")
    if not stem.lower().endswith(".zip"):
        stem = f"{stem}.zip"
    zip_path = out_dir / stem

    # Images (PNG/JPG/WebP) are already compressed; ZIP_STORED avoids wasted CPU with negligible size difference
    with zipfile.ZipFile(zip_path, "w", compression=zipfile.ZIP_STORED) as zf:
        for idx, (_, raw) in enumerate(pages, start=1):
            data, ext, _, _ = prepare_encoded_image(
                raw,
                image_format=config.imageFormat,
                quality=config.quality,
                max_width=config.maxWidth,
            )
            zf.writestr(f"{idx:03d}{ext}", data)

    return {
        "format": "images_zip",
        "outputPath": str(zip_path),
        "files": [str(zip_path)],
        "pageCount": len(pages),
        "totalBytes": zip_path.stat().st_size,
    }
