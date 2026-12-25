from __future__ import annotations

import io
from pathlib import Path
from typing import Optional
from PIL import Image


def load_and_prepare_image(
    raw_bytes: bytes,
    max_width: Optional[int] = None,
) -> Image.Image:
    im = Image.open(io.BytesIO(raw_bytes))
    if im.mode not in ("RGB", "RGBA"):
        im = im.convert("RGB")
    if max_width and max_width > 0 and im.width > max_width:
        ratio = max_width / float(im.width)
        new_h = max(1, int(round(im.height * ratio)))
        im = im.resize((max_width, new_h), Image.Resampling.LANCZOS)
    return im


def encode_image(im: Image.Image, image_format: str = "png", quality: int = 92) -> tuple[bytes, str]:
    fmt = image_format.lower()
    buf = io.BytesIO()
    if fmt in ("jpg", "jpeg"):
        rgb = im.convert("RGB")
        rgb.save(buf, format="JPEG", quality=max(50, min(100, quality)), optimize=True)
        return buf.getvalue(), ".jpg"
    if fmt == "webp":
        rgb = im.convert("RGB")
        rgb.save(buf, format="WEBP", quality=max(50, min(100, quality)), method=4)
        return buf.getvalue(), ".webp"
    im.convert("RGB").save(buf, format="PNG", optimize=True)
    return buf.getvalue(), ".png"


def prepare_encoded_image(
    raw_bytes: bytes,
    image_format: str = "png",
    quality: int = 92,
    max_width: Optional[int] = None,
) -> tuple[bytes, str, int, int]:
    """Return (bytes, ext, width, height), passing through already-encoded images without double lossy re-encoding."""
    target_fmt = (image_format or "png").lower()
    expected_pil_fmt = {
        "jpg": ("JPEG", ".jpg"),
        "jpeg": ("JPEG", ".jpg"),
        "webp": ("WEBP", ".webp"),
        "png": ("PNG", ".png"),
    }.get(target_fmt, ("PNG", ".png"))

    im = Image.open(io.BytesIO(raw_bytes))
    within_width = not (max_width and max_width > 0 and im.width > max_width)
    if (
        within_width
        and (im.format or "").upper() == expected_pil_fmt[0]
        and im.mode in ("RGB", "L")
    ):
        return raw_bytes, expected_pil_fmt[1], im.width, im.height

    prepared = load_and_prepare_image(raw_bytes, max_width=max_width)
    data, ext = encode_image(prepared, target_fmt, quality)
    return data, ext, prepared.width, prepared.height


def sanitize_stem(name: str, fallback: str = "manga_export") -> str:
    safe = "".join(c if c.isalnum() or c in " -_." else "_" for c in (name or "")).strip(" .")
    return safe or fallback


def ensure_output_dir(output_dir: Optional[str], default_dir: Path) -> Path:
    target = Path(output_dir) if (output_dir and output_dir.strip()) else default_dir
    target.mkdir(parents=True, exist_ok=True)
    return target
