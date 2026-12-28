from __future__ import annotations

import xml.etree.ElementTree as ET
import zipfile
from pathlib import Path
from typing import Any

from core.languages import get_language_spec
from core.schemas import ExportConfig
from exporter.common import prepare_encoded_image, sanitize_stem


def build_comic_info_xml(
    title: str,
    page_count: int,
    reading_direction: str = "rtl",
    target_language: str = "my",
) -> bytes:
    spec = get_language_spec(target_language, default="my")
    root = ET.Element("ComicInfo")
    ET.SubElement(root, "Title").text = title
    ET.SubElement(root, "LanguageISO").text = spec.iso639_1
    ET.SubElement(root, "Manga").text = (
        "YesAndRightToLeft" if reading_direction == "rtl" else "No"
    )
    ET.SubElement(root, "PageCount").text = str(page_count)
    ET.SubElement(root, "Translator").text = "Mango Studio"
    return ET.tostring(root, encoding="utf-8", xml_declaration=True)


def export_cbz(
    pages: list[tuple[str, bytes]],
    out_dir: Path,
    config: ExportConfig,
    project_name: str,
) -> dict[str, Any]:
    spec = get_language_spec(config.targetLanguage, default="my")
    title = (config.title or project_name or "Manga Chapter").strip()
    stem = sanitize_stem(config.outputFilename or f"{title}_{spec.export_suffix}")
    if not stem.lower().endswith(".cbz"):
        stem = f"{stem}.cbz"
    cbz_path = out_dir / stem

    with zipfile.ZipFile(cbz_path, "w", compression=zipfile.ZIP_STORED) as zf:
        for idx, (_, raw) in enumerate(pages, start=1):
            data, ext, _, _ = prepare_encoded_image(
                raw,
                image_format=config.imageFormat,
                quality=config.quality,
                max_width=config.maxWidth,
            )
            zf.writestr(f"{idx:03d}{ext}", data)
        if config.includeComicInfo:
            xml_bytes = build_comic_info_xml(
                title=title,
                page_count=len(pages),
                reading_direction=config.readingDirection,
                target_language=config.targetLanguage,
            )
            zf.writestr("ComicInfo.xml", xml_bytes)

    return {
        "format": "cbz",
        "outputPath": str(cbz_path),
        "files": [str(cbz_path)],
        "pageCount": len(pages),
        "totalBytes": cbz_path.stat().st_size,
    }
