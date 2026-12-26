from __future__ import annotations

from pathlib import Path
from typing import Any
from PIL import Image

from core.schemas import ExportConfig
from exporter.common import encode_image, load_and_prepare_image, sanitize_stem


def _parse_hex_rgb(hex_color: str) -> tuple[int, int, int]:
    cleaned = (hex_color or "#FFFFFF").strip().lstrip("#")
    if len(cleaned) == 3:
        cleaned = "".join(c * 2 for c in cleaned)
    if len(cleaned) != 6:
        return (255, 255, 255)
    try:
        return (int(cleaned[0:2], 16), int(cleaned[2:4], 16), int(cleaned[4:6], 16))
    except ValueError:
        return (255, 255, 255)


def export_vertical_strip(
    pages: list[tuple[str, bytes]],
    out_dir: Path,
    config: ExportConfig,
    project_name: str,
) -> dict[str, Any]:
    """Stitch chapter pages vertically into a Webtoon-style strip with optional smart auto-slicing."""
    loaded = [load_and_prepare_image(raw, max_width=config.maxWidth).convert("RGB") for _, raw in pages]
    if not loaded:
        raise ValueError("No pages to stitch")

    if config.stripWidthMode == "narrowest":
        target_w = min(im.width for im in loaded)
    elif config.stripWidthMode == "custom":
        target_w = max(320, min(4000, config.stripCustomWidth or 1000))
    else:
        target_w = max(im.width for im in loaded)

    normalized: list[Image.Image] = []
    for im in loaded:
        if im.width != target_w:
            new_h = max(1, int(round(im.height * (target_w / float(im.width)))))
            normalized.append(im.resize((target_w, new_h), Image.Resampling.LANCZOS))
        else:
            normalized.append(im)

    gap = max(0, int(config.stripGapPx))
    gap_rgb = _parse_hex_rgb(config.stripGapColor)

    # Safe maximum height per file (WebP hard limit is 16383px; JPEG/PNG safe ceiling 30000px)
    fmt_max_h = 16000 if config.imageFormat == "webp" else 30000
    requested_slice = int(config.stripAutoSliceHeight or 0)
    slice_limit = min(requested_slice, fmt_max_h) if requested_slice > 0 else fmt_max_h

    total_height = sum(im.height for im in normalized) + gap * max(0, len(normalized) - 1)
    stem = sanitize_stem(config.outputFilename or f"{project_name}_webtoon")

    # Single stitched image if within limit
    if total_height <= slice_limit:
        canvas = Image.new("RGB", (target_w, total_height), gap_rgb)
        y = 0
        for im in normalized:
            canvas.paste(im, (0, y))
            y += im.height + gap
        data, ext = encode_image(canvas, config.imageFormat, config.quality)
        out_path = out_dir / f"{stem}{ext}"
        out_path.write_bytes(data)
        return {
            "format": "vertical_strip",
            "outputPath": str(out_path),
            "files": [str(out_path)],
            "pageCount": len(pages),
            "sliceCount": 1,
            "totalBytes": len(data),
        }

    # Auto-slice into sequential strip images inside a folder
    target_dir = out_dir / stem
    target_dir.mkdir(parents=True, exist_ok=True)

    written: list[str] = []
    total_bytes = 0
    slice_idx = 1

    # Stitch in manageable vertical chunks directly without allocating one giant bitmap
    current_chunk: list[Image.Image] = []
    current_h = 0

    def flush_chunk() -> None:
        nonlocal slice_idx, total_bytes, current_chunk, current_h
        if not current_chunk:
            return
        chunk_h = sum(im.height for im in current_chunk) + gap * max(0, len(current_chunk) - 1)
        canvas = Image.new("RGB", (target_w, chunk_h), gap_rgb)
        y = 0
        for im in current_chunk:
            canvas.paste(im, (0, y))
            y += im.height + gap

        # Always slice when chunk height exceeds slice_limit (including format hard limits like 16,383px WebP)
        if chunk_h > slice_limit:
            top = 0
            while top < chunk_h:
                bottom = min(chunk_h, top + slice_limit)
                sub = canvas.crop((0, top, target_w, bottom))
                data, ext = encode_image(sub, config.imageFormat, config.quality)
                fp = target_dir / f"strip_{slice_idx:03d}{ext}"
                fp.write_bytes(data)
                written.append(str(fp))
                total_bytes += len(data)
                slice_idx += 1
                top = bottom
        else:
            data, ext = encode_image(canvas, config.imageFormat, config.quality)
            fp = target_dir / f"strip_{slice_idx:03d}{ext}"
            fp.write_bytes(data)
            written.append(str(fp))
            total_bytes += len(data)
            slice_idx += 1

        current_chunk = []
        current_h = 0

    for im in normalized:
        next_h = current_h + (gap if current_chunk else 0) + im.height
        if current_chunk and next_h > slice_limit:
            flush_chunk()
        current_chunk.append(im)
        current_h = current_h + (gap if len(current_chunk) > 1 else 0) + im.height
    flush_chunk()

    return {
        "format": "vertical_strip",
        "outputPath": str(target_dir),
        "files": written,
        "pageCount": len(pages),
        "sliceCount": len(written),
        "totalBytes": total_bytes,
    }
