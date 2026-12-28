from __future__ import annotations

import html
import uuid
import zipfile
from datetime import datetime, timezone
from pathlib import Path
from typing import Any

from core.languages import get_language_spec
from core.schemas import ExportConfig
from exporter.common import prepare_encoded_image, sanitize_stem


MEDIA_TYPES = {
    ".png": "image/png",
    ".jpg": "image/jpeg",
    ".webp": "image/webp",
}


def export_epub(
    pages: list[tuple[str, bytes]],
    out_dir: Path,
    config: ExportConfig,
    project_name: str,
) -> dict[str, Any]:
    """Build a valid EPUB 3.0 Fixed-Layout (pre-paginated) manga/comic package."""
    spec = get_language_spec(config.targetLanguage, default="my")
    title = (config.title or project_name or "Manga Chapter").strip()
    stem = sanitize_stem(config.outputFilename or f"{title}_{spec.export_suffix}")
    if not stem.lower().endswith(".epub"):
        stem = f"{stem}.epub"
    epub_path = out_dir / stem

    book_id = f"urn:uuid:{uuid.uuid4()}"
    modified = datetime.now(timezone.utc).strftime("%Y-%m-%dT%H:%M:%SZ")
    progression = "rtl" if config.readingDirection == "rtl" else "ltr"
    escaped_title = html.escape(title)

    encoded_pages: list[tuple[int, int, int, bytes, str, str]] = []
    for idx, (_, raw) in enumerate(pages, start=1):
        data, ext, w, h = prepare_encoded_image(
            raw,
            image_format=config.imageFormat,
            quality=config.quality,
            max_width=config.maxWidth,
        )
        mime = MEDIA_TYPES.get(ext, "image/png")
        encoded_pages.append((idx, w, h, data, ext, mime))

    container_xml = (
        '<?xml version="1.0" encoding="UTF-8"?>\n'
        '<container version="1.0" xmlns="urn:oasis:names:tc:opendocument:xmlns:container">\n'
        '  <rootfiles>\n'
        '    <rootfile full-path="OEBPS/content.opf" media-type="application/oebps-package+xml"/>\n'
        '  </rootfiles>\n'
        '</container>\n'
    )

    style_css = (
        "html, body { margin: 0; padding: 0; width: 100%; height: 100%; background: #000; overflow: hidden; }\n"
        "img { display: block; width: 100%; height: 100%; object-fit: contain; }\n"
    )

    manifest_items = [
        '    <item id="nav" href="nav.xhtml" media-type="application/xhtml+xml" properties="nav"/>',
        '    <item id="css" href="style.css" media-type="text/css"/>',
    ]
    spine_items: list[str] = []
    nav_links: list[str] = []

    for idx, w, h, _, ext, mime in encoded_pages:
        img_id = f"img_{idx:03d}"
        page_id = f"page_{idx:03d}"
        img_href = f"images/{idx:03d}{ext}"
        page_href = f"pages/{idx:03d}.xhtml"
        cover_prop = ' properties="cover-image"' if idx == 1 else ""
        manifest_items.append(
            f'    <item id="{img_id}" href="{img_href}" media-type="{mime}"{cover_prop}/>'
        )
        manifest_items.append(
            f'    <item id="{page_id}" href="{page_href}" media-type="application/xhtml+xml"/>'
        )
        spine_items.append(f'    <itemref idref="{page_id}"/>')
        nav_links.append(f'      <li><a href="{page_href}">Page {idx}</a></li>')

    content_opf = (
        '<?xml version="1.0" encoding="UTF-8"?>\n'
        '<package xmlns="http://www.idpf.org/2007/opf" version="3.0" unique-identifier="bookid"\n'
        '         prefix="rendition: http://www.idpf.org/vocab/rendition/#">\n'
        '  <metadata xmlns:dc="http://purl.org/dc/elements/1.1/">\n'
        f'    <dc:identifier id="bookid">{book_id}</dc:identifier>\n'
        f'    <dc:title>{escaped_title}</dc:title>\n'
        f'    <dc:language>{spec.iso639_1}</dc:language>\n'
        '    <dc:creator>Mango Studio</dc:creator>\n'
        f'    <meta property="dcterms:modified">{modified}</meta>\n'
        '    <meta property="rendition:layout">pre-paginated</meta>\n'
        '    <meta property="rendition:orientation">auto</meta>\n'
        '    <meta property="rendition:spread">auto</meta>\n'
        '  </metadata>\n'
        '  <manifest>\n'
        + "\n".join(manifest_items)
        + "\n  </manifest>\n"
        f'  <spine page-progression-direction="{progression}">\n'
        + "\n".join(spine_items)
        + "\n  </spine>\n"
        '</package>\n'
    )

    nav_xhtml = (
        '<?xml version="1.0" encoding="UTF-8"?>\n'
        '<!DOCTYPE html>\n'
        f'<html xmlns="http://www.w3.org/1999/xhtml" xmlns:epub="http://www.idpf.org/2007/ops" lang="{spec.iso639_1}">\n'
        '  <head><meta charset="utf-8"/><title>Contents</title></head>\n'
        '  <body>\n'
        '    <nav epub:type="toc" id="toc">\n'
        f'      <h1>{escaped_title}</h1>\n'
        '      <ol>\n'
        + "\n".join(nav_links)
        + "\n      </ol>\n"
        '    </nav>\n'
        '  </body>\n'
        '</html>\n'
    )

    with zipfile.ZipFile(epub_path, "w") as zf:
        # EPUB 3 spec requires `mimetype` as the very first uncompressed entry
        zf.writestr("mimetype", "application/epub+zip", compress_type=zipfile.ZIP_STORED)
        zf.writestr("META-INF/container.xml", container_xml, compress_type=zipfile.ZIP_DEFLATED)
        zf.writestr("OEBPS/content.opf", content_opf, compress_type=zipfile.ZIP_DEFLATED)
        zf.writestr("OEBPS/nav.xhtml", nav_xhtml, compress_type=zipfile.ZIP_DEFLATED)
        zf.writestr("OEBPS/style.css", style_css, compress_type=zipfile.ZIP_DEFLATED)

        for idx, w, h, data, ext, _ in encoded_pages:
            zf.writestr(f"OEBPS/images/{idx:03d}{ext}", data, compress_type=zipfile.ZIP_STORED)
            page_xhtml = (
                '<?xml version="1.0" encoding="UTF-8"?>\n'
                '<!DOCTYPE html>\n'
                '<html xmlns="http://www.w3.org/1999/xhtml" lang="my">\n'
                '  <head>\n'
                '    <meta charset="utf-8"/>\n'
                f'    <meta name="viewport" content="width={w}, height={h}"/>\n'
                f'    <title>Page {idx}</title>\n'
                '    <link rel="stylesheet" type="text/css" href="../style.css"/>\n'
                '  </head>\n'
                '  <body>\n'
                f'    <img src="../images/{idx:03d}{ext}" alt="Page {idx}"/>\n'
                '  </body>\n'
                '</html>\n'
            )
            zf.writestr(
                f"OEBPS/pages/{idx:03d}.xhtml",
                page_xhtml,
                compress_type=zipfile.ZIP_DEFLATED,
            )

    return {
        "format": "epub",
        "outputPath": str(epub_path),
        "files": [str(epub_path)],
        "pageCount": len(pages),
        "totalBytes": epub_path.stat().st_size,
    }
