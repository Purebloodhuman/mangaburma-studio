from __future__ import annotations

from pathlib import Path
from typing import Any
import img2pdf

from core.languages import get_language_spec
from core.schemas import ExportConfig
from exporter.common import prepare_encoded_image, sanitize_stem


def export_pdf(
    pages: list[tuple[str, bytes]],
    out_dir: Path,
    config: ExportConfig,
    project_name: str,
) -> dict[str, Any]:
    spec = get_language_spec(config.targetLanguage, default="my")
    title = (config.title or project_name or "Manga Chapter").strip()
    stem = sanitize_stem(config.outputFilename or f"{title}_{spec.export_suffix}")
    if not stem.lower().endswith(".pdf"):
        stem = f"{stem}.pdf"
    pdf_path = out_dir / stem

    # img2pdf embeds PNG/JPEG directly with exact per-page aspect ratio (zero margins)
    pdf_img_fmt = "jpg" if config.imageFormat in ("jpg", "webp") else "png"
    prepared: list[bytes] = []
    for _, raw in pages:
        data, _, _, _ = prepare_encoded_image(
            raw,
            image_format=pdf_img_fmt,
            quality=config.quality,
            max_width=config.maxWidth,
        )
        prepared.append(data)

    pdf_bytes = img2pdf.convert(prepared, title=title, producer="Mango Studio")
    pdf_path.write_bytes(pdf_bytes)

    return {
        "format": "pdf",
        "outputPath": str(pdf_path),
        "files": [str(pdf_path)],
        "pageCount": len(pages),
        "totalBytes": pdf_path.stat().st_size,
    }
