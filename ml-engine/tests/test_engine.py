from __future__ import annotations

import io
import json
import sys
import zipfile
from pathlib import Path
import cv2
import numpy as np
from PIL import Image, ImageDraw
import pytest
from fastapi.testclient import TestClient

sys.path.insert(0, str(Path(__file__).resolve().parent.parent))

from core.interfaces import DetectedRegion, TranslatedItem, TranslationItem
from core.projects import ProjectStore, natural_sort_key
from core.schemas import BoundingBox, ExportConfig, PageRecord, TranslatorConfig
from exporter.cbz import export_cbz
from exporter.epub import export_epub
from exporter.images_zip import export_images_folder, export_images_zip
from exporter.pdf import export_pdf
from exporter.vertical_strip import export_vertical_strip
from llm.base import (
    clamp_effort,
    find_foreign_script_leaks,
    find_translation_quality_issues,
    normalize_myanmar_unicode,
    parse_translation_response,
)
from llm.retry import RetryableAPIError, parse_retry_after_seconds, run_with_retries
from main import app
from pipeline.detector import (
    ComicTextDetectorONNX,
    _split_multicolumn_group,
    deduplicate_detections,
    resolve_adjacent_overlaps,
    sort_reading_order,
)
from pipeline.inpainter import HybridInpainter, apply_manual_cleanup, restore_region_from_original
from pipeline.ocr import RapidOCREngine


def make_synthetic_manga_page(width: int = 800, height: int = 1100) -> bytes:
    """Create a realistic black-and-white manga test page with two crisp speech bubbles."""
    im = Image.new("RGB", (width, height), (215, 215, 215))
    draw = ImageDraw.Draw(im)
    # Panel border
    draw.rectangle([30, 30, width - 30, height - 30], outline=(20, 20, 20), width=5)

    # Top-right speech bubble (RTL #1)
    draw.ellipse([430, 80, 740, 270], fill=(255, 255, 255), outline=(15, 15, 15), width=4)
    # Bottom-left speech bubble (RTL #2)
    draw.ellipse([70, 520, 390, 720], fill=(255, 255, 255), outline=(15, 15, 15), width=4)

    # Render crisp English uppercase manga lettering with OpenCV for guaranteed readability
    arr = cv2.cvtColor(np.array(im), cv2.COLOR_RGB2BGR)
    cv2.putText(arr, "HELLO", (510, 160), cv2.FONT_HERSHEY_SIMPLEX, 1.35, (15, 15, 15), 3, cv2.LINE_AA)
    cv2.putText(arr, "FRIEND!", (495, 215), cv2.FONT_HERSHEY_SIMPLEX, 1.35, (15, 15, 15), 3, cv2.LINE_AA)

    cv2.putText(arr, "ARE YOU", (130, 605), cv2.FONT_HERSHEY_SIMPLEX, 1.25, (15, 15, 15), 3, cv2.LINE_AA)
    cv2.putText(arr, "READY?", (145, 660), cv2.FONT_HERSHEY_SIMPLEX, 1.25, (15, 15, 15), 3, cv2.LINE_AA)

    ok, buf = cv2.imencode(".png", arr)
    assert ok
    return buf.tobytes()


def test_natural_sorting():
    names = ["page_10.png", "page_2.png", "page_1.png", "page_20.png"]
    assert sorted(names, key=natural_sort_key) == [
        "page_1.png",
        "page_2.png",
        "page_10.png",
        "page_20.png",
    ]


def test_myanmar_response_parsing_and_cli_envelopes():
    # Direct JSON
    direct = json.dumps(
        {
            "translations": [{"id": "r1", "burmese": "မင်္ဂလာပါ သူငယ်ချင်း!"}],
            "summary": "Greeting scene",
        },
        ensure_ascii=False,
    )
    items, summary = parse_translation_response(direct, ["r1"])
    assert items[0].burmese == normalize_myanmar_unicode("မင်္ဂလာပါ သူငယ်ချင်း!")
    assert summary == "Greeting scene"

    # Claude CLI structured_output envelope
    claude_env = json.dumps(
        {
            "type": "result",
            "structured_output": {
                "translations": [{"id": "r1", "burmese": "အဆင်သင့်ဖြစ်ပြီလား?"}],
                "summary": "Battle starts",
            },
        },
        ensure_ascii=False,
    )
    items2, summary2 = parse_translation_response(claude_env, ["r1"])
    assert items2[0].burmese == "အဆင်သင့်ဖြစ်ပြီလား?"
    assert summary2 == "Battle starts"

    # Effort clamping across providers
    assert clamp_effort("max", ["low", "medium", "high", "xhigh"]) == "xhigh"
    assert clamp_effort("off", ["low", "medium", "high"]) == "low"
    assert clamp_effort("default", ["low", "medium", "high"]) is None


def test_vision_ocr_clean_and_restore(tmp_path: Path):
    page_bytes = make_synthetic_manga_page()
    orig_path = tmp_path / "orig.png"
    clean_path = tmp_path / "clean.png"
    orig_path.write_bytes(page_bytes)

    img_bgr = cv2.imread(str(orig_path), cv2.IMREAD_COLOR)
    assert img_bgr is not None

    ocr = RapidOCREngine()
    detector = ComicTextDetectorONNX(force_cpu=True)
    detected = detector.detect(img_bgr, ocr_engine=ocr)
    assert len(detected) >= 2

    ordered = sort_reading_order(detected, img_bgr.shape[1], img_bgr.shape[0], direction="rtl")
    # Top-right bubble should come before bottom-left bubble in RTL manga order
    assert ordered[0].box.x > ordered[-1].box.x

    first_box = ordered[0].box
    crop = img_bgr[
        int(first_box.y) : int(first_box.y + first_box.h),
        int(first_box.x) : int(first_box.x + first_box.w),
    ]
    ocr_res = ocr.recognize(crop)
    assert "HELLO" in ocr_res.text.upper()

    inpainter = HybridInpainter(force_cpu=True)
    cleaned = inpainter.inpaint_region(img_bgr, first_box, mask=ordered[0].mask, mode="auto")
    cv2.imwrite(str(clean_path), cleaned)

    # Dark text ink inside the white bubble should be cleanly removed (mean brightness rises)
    orig_roi = img_bgr[
        int(first_box.y) : int(first_box.y + first_box.h),
        int(first_box.x) : int(first_box.x + first_box.w),
    ]
    clean_roi = cleaned[
        int(first_box.y) : int(first_box.y + first_box.h),
        int(first_box.x) : int(first_box.x + first_box.w),
    ]
    assert float(clean_roi.mean()) > float(orig_roi.mean()) + 5.0

    # Restoring the region must put original pixels right back
    restore_region_from_original(orig_path, clean_path, first_box)
    restored = cv2.imread(str(clean_path), cv2.IMREAD_COLOR)
    restored_roi = restored[
        int(first_box.y) : int(first_box.y + first_box.h),
        int(first_box.x) : int(first_box.x + first_box.w),
    ]
    assert np.array_equal(restored_roi, orig_roi)


def test_all_five_exporters(tmp_path: Path):
    p1 = make_synthetic_manga_page(600, 900)
    p2 = make_synthetic_manga_page(600, 900)
    pages = [("001.png", p1), ("002.png", p2)]

    # 1a. Images folder
    r_folder = export_images_folder(
        pages, tmp_path, ExportConfig(format="images_folder", imageFormat="webp"), "Chapter 1"
    )
    assert r_folder["pageCount"] == 2
    assert all(Path(f).exists() for f in r_folder["files"])

    # 1b. Images ZIP
    r_zip = export_images_zip(
        pages, tmp_path, ExportConfig(format="images_zip", imageFormat="jpg"), "Chapter 1"
    )
    with zipfile.ZipFile(r_zip["outputPath"]) as zf:
        assert sorted(zf.namelist()) == ["001.jpg", "002.jpg"]

    # 2. CBZ + ComicInfo.xml
    r_cbz = export_cbz(
        pages,
        tmp_path,
        ExportConfig(format="cbz", imageFormat="png", includeComicInfo=True, readingDirection="rtl"),
        "Chapter 1",
    )
    with zipfile.ZipFile(r_cbz["outputPath"]) as zf:
        assert "ComicInfo.xml" in zf.namelist()
        xml_txt = zf.read("ComicInfo.xml").decode("utf-8")
        assert "<LanguageISO>my</LanguageISO>" in xml_txt
        assert "YesAndRightToLeft" in xml_txt

    # 3. PDF
    r_pdf = export_pdf(pages, tmp_path, ExportConfig(format="pdf", imageFormat="png"), "Chapter 1")
    pdf_bytes = Path(r_pdf["outputPath"]).read_bytes()
    assert pdf_bytes.startswith(b"%PDF")

    # 4. EPUB 3 Fixed-Layout
    r_epub = export_epub(
        pages, tmp_path, ExportConfig(format="epub", imageFormat="png", readingDirection="rtl"), "Chapter 1"
    )
    with zipfile.ZipFile(r_epub["outputPath"]) as zf:
        infos = zf.infolist()
        assert infos[0].filename == "mimetype"
        assert infos[0].compress_type == zipfile.ZIP_STORED
        opf = zf.read("OEBPS/content.opf").decode("utf-8")
        assert "pre-paginated" in opf
        assert 'page-progression-direction="rtl"' in opf

    # 5a. Long Vertical Strip (single)
    r_strip = export_vertical_strip(
        pages,
        tmp_path,
        ExportConfig(format="vertical_strip", imageFormat="png", stripGapPx=20),
        "Chapter 1",
    )
    with Image.open(r_strip["outputPath"]) as stitched:
        assert stitched.size == (600, 1820)

    # 5b. Long Vertical Strip (auto-sliced)
    r_sliced = export_vertical_strip(
        pages,
        tmp_path,
        ExportConfig(
            format="vertical_strip",
            imageFormat="png",
            outputFilename="chapter_slices",
            stripAutoSliceHeight=1000,
        ),
        "Chapter 1",
    )
    assert r_sliced["sliceCount"] == 2
    assert len(r_sliced["files"]) == 2


def test_project_store_zip_import_and_api(tmp_path: Path):
    store = ProjectStore(tmp_path / "projects")
    proj = store.create_project("Test Chapter", reading_direction="rtl")

    buf = io.BytesIO()
    with zipfile.ZipFile(buf, "w") as zf:
        zf.writestr("page_10.png", make_synthetic_manga_page(400, 600))
        zf.writestr("page_2.png", make_synthetic_manga_page(400, 600))
    updated = store.add_image_bytes(proj.id, [("chapter.cbz", buf.getvalue())])
    assert [p.filename for p in updated.pages] == ["page_2.png", "page_10.png"]

    client = TestClient(app)
    res = client.get("/api/health")
    assert res.status_code == 200
    body = res.json()
    assert body["ok"] is True
    assert "runtime" in body
    assert "localClis" in body
    assert "cli_codex" in body["localClis"]
    assert "cli_claude" in body["localClis"]
    assert "cli_agy" in body["localClis"]

    # Reorder & delete page checks
    reordered = store.reorder_pages(proj.id, [updated.pages[1].id, updated.pages[0].id])
    assert [p.filename for p in reordered.pages] == ["page_10.png", "page_2.png"]
    after_del = store.delete_page(proj.id, reordered.pages[0].id)
    assert len(after_del.pages) == 1
    assert after_del.pages[0].filename == "page_2.png"

    # Thumbnail & preview downscaling verification
    thumb_path = store.get_or_create_thumbnail(proj.id, after_del.pages[0].id, max_width=240)
    assert thumb_path.exists()
    with Image.open(thumb_path) as th:
        assert th.width == 240
    prev_path = store.get_or_create_preview(proj.id, after_del.pages[0].originalFile, max_dim=300)
    with Image.open(prev_path) as pv:
        assert max(pv.width, pv.height) == 300

    # Provider catalog includes model presets & reasoning levels for cloud + local CLIs
    prov_res = client.get("/api/providers")
    assert prov_res.status_code == 200
    prov_ids = {p["id"] for p in prov_res.json()["providers"]}
    assert {"gemini", "openai", "claude", "openrouter", "custom", "cli_codex", "cli_claude", "cli_agy"} <= prov_ids
    for p in prov_res.json()["providers"]:
        assert p["supportsReasoning"] is True
        assert len(p["reasoningLevels"]) >= 4


def test_live_sidecar_handshake_and_token_auth():
    import os
    import socket
    import subprocess
    import time
    import urllib.error
    import urllib.request

    sock = socket.socket()
    sock.bind(("127.0.0.1", 0))
    port = sock.getsockname()[1]
    sock.close()

    token = "session-secret-token"
    env = os.environ.copy()
    env["MANGO_TOKEN"] = token
    ml_dir = str(Path(__file__).resolve().parent.parent)

    proc = subprocess.Popen(
        [
            sys.executable,
            "-m",
            "uvicorn",
            "main:app",
            "--host",
            "127.0.0.1",
            "--port",
            str(port),
            "--log-level",
            "error",
        ],
        cwd=ml_dir,
        env=env,
    )
    try:
        url = f"http://127.0.0.1:{port}/api/health"
        # Wait until bound
        deadline = time.time() + 12.0
        unauth_status = None
        while time.time() < deadline:
            try:
                urllib.request.urlopen(url, timeout=2)
                break
            except urllib.error.HTTPError as err:
                unauth_status = err.code
                break
            except Exception:
                time.sleep(0.2)

        assert unauth_status == 401

        req = urllib.request.Request(url, headers={"X-Local-Token": token})
        with urllib.request.urlopen(req, timeout=5) as resp:
            assert resp.status == 200
            payload = json.loads(resp.read().decode("utf-8"))
            assert payload["ok"] is True
            assert "DmlExecutionProvider" in payload["runtime"]["availableProviders"] or "CPUExecutionProvider" in payload["runtime"]["availableProviders"]
    finally:
        proc.terminate()
        try:
            proc.wait(timeout=5)
        except Exception:
            proc.kill()


def test_retry_after_parsing_and_backoff():
    import asyncio
    import httpx

    # 1. HTTP Retry-After header
    r_hdr = httpx.Response(429, headers={"Retry-After": "12"}, text="rate limited")
    assert parse_retry_after_seconds(r_hdr) == 12.0

    # 2. Gemini JSON retryDelay string
    r_json = httpx.Response(
        429,
        text='{"error":{"code":429,"details":[{"@type":"RetryInfo","retryDelay":"14s"}]}}',
    )
    assert parse_retry_after_seconds(r_json) == 14.0

    # 3. Prose retry hint in seconds and ms
    r_prose = httpx.Response(429, text="Quota exceeded. Please retry in 8.5s.")
    assert parse_retry_after_seconds(r_prose) == 8.5

    r_ms = httpx.Response(429, text="Please retry after 2500 ms.")
    assert parse_retry_after_seconds(r_ms) == 2.5

    # 4. run_with_retries retries 429 and calls on_retry, then succeeds
    notices: list[str] = []
    calls = {"n": 0}

    async def _run_success():
        async def _op(attempt: int) -> str:
            calls["n"] += 1
            if attempt < 3:
                raise RetryableAPIError(429, "Too many requests", retry_after_sec=0.01)
            return "ok"

        return await run_with_retries(
            _op,
            max_retries=4,
            base_delay=0.01,
            max_delay=0.05,
            provider_label="Gemini",
            on_retry=notices.append,
        )

    assert asyncio.run(_run_success()) == "ok"
    assert calls["n"] == 3
    assert len(notices) == 2
    assert "429" in notices[0]

    # 5. Respects cancel_event immediately during retry backoff
    async def _run_cancelled():
        cancel = asyncio.Event()

        async def _op(_attempt: int) -> str:
            cancel.set()
            raise RetryableAPIError(503, "Service unavailable", retry_after_sec=30.0)

        await run_with_retries(
            _op,
            max_retries=3,
            base_delay=10.0,
            provider_label="Gemini",
            cancel_event=cancel,
        )

    with pytest.raises(asyncio.CancelledError):
        asyncio.run(_run_cancelled())


def test_detection_scopes_and_page_exclusion(tmp_path: Path):
    # Verify all three detectionScope modes execute cleanly on a synthetic page
    page_bytes = make_synthetic_manga_page()
    orig_path = tmp_path / "scope_page.png"
    orig_path.write_bytes(page_bytes)
    img_bgr = cv2.imread(str(orig_path), cv2.IMREAD_COLOR)
    assert img_bgr is not None

    ocr = RapidOCREngine()
    detector = ComicTextDetectorONNX(force_cpu=True)

    res_bubbles = detector.detect(img_bgr, ocr_engine=ocr, scope="bubbles_only")
    res_margins = detector.detect(img_bgr, ocr_engine=ocr, scope="bubbles_and_margins")
    res_all = detector.detect(img_bgr, ocr_engine=ocr, scope="all_including_sfx")

    assert len(res_bubbles) >= 2
    assert len(res_margins) >= 2
    assert len(res_all) >= 2

    # Verify TranslatorConfig defaults for retry & scope fields
    cfg = TranslatorConfig()
    assert cfg.detectionScope == "bubbles_and_margins"
    assert cfg.maxRetries == 4
    assert cfg.requestDelaySec == 0.0

    # Verify PageRecord.excluded backward compatibility and round-trip persistence
    legacy_page = PageRecord.model_validate(
        {
            "id": "p1",
            "index": 0,
            "filename": "01.jpg",
            "width": 800,
            "height": 1100,
            "originalFile": "originals/01.jpg",
        }
    )
    assert legacy_page.excluded is False

    store = ProjectStore(tmp_path / "projects_excl")
    proj = store.create_project("Cover Skip Chapter")
    proj = store.add_image_bytes(
        proj.id,
        [("01.png", page_bytes), ("02.png", page_bytes)],
    )
    assert proj.pages[0].excluded is False
    proj.pages[0].excluded = True
    store.save_project(proj)

    reloaded = store.load_project(proj.id)
    assert reloaded.pages[0].excluded is True
    assert reloaded.pages[1].excluded is False


def test_overlap_deduplication_and_script_leak_detector():
    # 1. Duplicate/contained bubble + floating boxes must merge into one
    m1 = np.full((213, 484), 255, dtype=np.uint8)
    m2 = np.full((265, 282), 255, dtype=np.uint8)
    dup_regions = [
        DetectedRegion(box=BoundingBox(x=294, y=330, w=484, h=213), mask=m1, confidence=0.88, region_type="bubble"),
        DetectedRegion(box=BoundingBox(x=313, y=342, w=282, h=265), mask=m2, confidence=0.81, region_type="floating"),
    ]
    merged = deduplicate_detections(dup_regions, 4456, 6400)
    assert len(merged) == 1
    assert merged[0].region_type == "bubble"

    # 2. Separate adjacent figure-8 bubbles with minor overlap must be trimmed so they never collide
    b1 = DetectedRegion(
        box=BoundingBox(x=512, y=489, w=566, h=497),
        mask=np.full((497, 566), 255, dtype=np.uint8),
        confidence=0.9,
        region_type="bubble",
    )
    b2 = DetectedRegion(
        box=BoundingBox(x=841, y=328, w=626, h=525),
        mask=np.full((525, 626), 255, dtype=np.uint8),
        confidence=0.9,
        region_type="bubble",
    )
    trimmed = resolve_adjacent_overlaps([b1, b2], 4456, 6400)
    assert len(trimmed) == 2
    ox = min(trimmed[0].box.x + trimmed[0].box.w, trimmed[1].box.x + trimmed[1].box.w) - max(
        trimmed[0].box.x, trimmed[1].box.x
    )
    assert ox <= 0.0

    # 3. Foreign-script leak & lazy Translator Note truncation detection
    assert find_foreign_script_leaks("ဒီလူဟာ သူ့ရဲ့အသွင်အပြင်ကို ပြောင်းထားပေမဲ့") == []
    assert find_foreign_script_leaks("FBI အေးဂျင့် အန်ဒရီ ကာမယ်") == []
    assert len(find_foreign_script_leaks("သူ በእርግጠົა ဖြစ်နိုင်ပါ့မလား!?")) >= 1
    assert "吊" in find_foreign_script_leaks("အလောင်း 吊 လုပ်ထားတယ်")
    assert "ძ" in find_foreign_script_leaks("အძမ်းဖြဲပြီး")
    assert len(find_foreign_script_leaks("မစ်ဆึฮิโกะ")) >= 1

    items = [
        TranslationItem(
            id="r1",
            english='TN: MOE MOE CAN BE LITERALLY TRANSLATED AS "LOVELY" AS IT IS A TERM USED FOR HAVING IMAGINARY CRUSH ON CHARACTERS OR GAMES.',
            region_type="floating",
        ),
        TranslationItem(id="r2", english="COULD THAT REALLY BE HIM!?", region_type="bubble"),
    ]
    translated = [
        TranslatedItem(id="r1", burmese="မှတ်ချက် - မိုးမိုးဆိုသည်မှာ..."),
        TranslatedItem(id="r2", burmese="သူ በእርግጠົა ဖြစ်နိုင်ပါ့မလား!?"),
    ]
    issues = find_translation_quality_issues(items, translated)
    assert {rid for rid, _ in issues} == {"r1", "r2"}


def test_multicolumn_double_bubble_splitter():
    # Synthetic two-column speech bubble on a white balloon with no black divider line
    page = np.full((1200, 900, 3), 255, dtype=np.uint8)
    # Right column (read #1 in RTL): x=540..760
    right_texts = ["THAT THE VICTIMS", "IN THIS CASE ALL", "HAD NAMES THAT", "RESEMBLED THEM."]
    # Left column (read #2 in RTL): x=350..505
    left_texts = ["THERE IS", "NO WAY", "THEY WOULD", "DO THAT..."]
    for idx, txt in enumerate(right_texts):
        cv2.putText(page, txt, (545, 220 + idx * 42), cv2.FONT_HERSHEY_SIMPLEX, 0.72, (15, 15, 15), 2, cv2.LINE_AA)
    for idx, txt in enumerate(left_texts):
        cv2.putText(page, txt, (355, 260 + idx * 42), cv2.FONT_HERSHEY_SIMPLEX, 0.72, (15, 15, 15), 2, cv2.LINE_AA)

    gray = cv2.cvtColor(page, cv2.COLOR_BGR2GRAY)
    combined_lines = [
        (540, 200, 760, 225, 0.96, "THAT THE VICTIMS"),
        (542, 242, 755, 267, 0.96, "IN THIS CASE ALL"),
        (540, 284, 750, 309, 0.96, "HAD NAMES THAT"),
        (542, 326, 752, 351, 0.96, "RESEMBLED THEM."),
        (350, 240, 505, 265, 0.96, "THERE IS"),
        (352, 282, 500, 307, 0.96, "NO WAY"),
        (350, 324, 515, 349, 0.96, "THEY WOULD"),
        (352, 366, 510, 391, 0.96, "DO THAT..."),
    ]
    split = _split_multicolumn_group(combined_lines, gray)
    assert len(split) == 2
    col_sizes = sorted(len(c) for c in split)
    assert col_sizes == [4, 4]

    # Single-column normal bubble must NOT be split
    single_col = combined_lines[:4]
    assert len(_split_multicolumn_group(single_col, gray)) == 1


def test_manual_cleanup_brush_rect_and_restore():
    # White page with a dark English word in the middle
    orig = np.full((300, 300, 3), 255, dtype=np.uint8)
    cv2.putText(orig, "HELLO", (60, 160), cv2.FONT_HERSHEY_SIMPLEX, 1.4, (10, 10, 10), 4, cv2.LINE_AA)
    assert float(orig[120:170, 60:220].mean()) < 240.0

    # 1. Tiny brush dab (radius=6px) in pure white mode covers dark ink
    brushed = apply_manual_cleanup(
        orig_bgr=orig,
        cleaned_bgr=orig,
        shape="brush",
        mode="white",
        points=[(75.0, 145.0), (140.0, 145.0), (210.0, 145.0)],
        radius=26.0,
    )
    assert float(brushed[125:165, 65:215].mean()) > 250.0

    # 2. Restore brush brings exact original dark letters right back
    restored = apply_manual_cleanup(
        orig_bgr=orig,
        cleaned_bgr=brushed,
        shape="brush",
        mode="restore",
        points=[(75.0, 145.0), (210.0, 145.0)],
        radius=30.0,
    )
    assert float(restored[125:165, 65:215].mean()) < 240.0

    # 3. Rect wipe in sample mode fills off-white/gray background cleanly without seams
    gray_panel = np.full((240, 240, 3), 185, dtype=np.uint8)
    cv2.rectangle(gray_panel, (90, 90), (140, 140), (15, 15, 15), -1)
    sampled = apply_manual_cleanup(
        orig_bgr=gray_panel,
        cleaned_bgr=gray_panel,
        shape="rect",
        mode="sample",
        box=BoundingBox(x=88, y=88, w=54, h=54),
    )
    assert abs(float(sampled[100:130, 100:130].mean()) - 185.0) < 3.0

    # 4. Rect wipe in inpaint mode cleans dark ink smoothly
    inpainted = apply_manual_cleanup(
        orig_bgr=gray_panel,
        cleaned_bgr=gray_panel,
        shape="rect",
        mode="inpaint",
        box=BoundingBox(x=88, y=88, w=54, h=54),
    )
    assert abs(float(inpainted[100:130, 100:130].mean()) - 185.0) < 5.0


def test_reclean_moved_box_restores_face_and_undo_redo(tmp_path: Path, monkeypatch):
    from core import projects as projects_mod
    from core.schemas import TextRegion
    from pipeline import orchestrator as orch_mod

    temp_store = ProjectStore(tmp_path / "projects_reclean")
    monkeypatch.setattr(projects_mod, "project_store", temp_store)
    monkeypatch.setattr(orch_mod, "project_store", temp_store)

    # Create a white page with a dark "character face" circle on the left (x=80..120)
    # and English text on the right (x=150..270)
    img = np.full((300, 340, 3), 255, dtype=np.uint8)
    cv2.circle(img, (100, 150), 22, (20, 20, 20), -1)  # face artwork
    cv2.putText(img, "HI!", (165, 165), cv2.FONT_HERSHEY_SIMPLEX, 1.4, (15, 15, 15), 4, cv2.LINE_AA)
    ok, buf = cv2.imencode(".png", img)
    assert ok

    proj = temp_store.create_project("Face Restore Test")
    proj = temp_store.add_image_bytes(proj.id, [("01.png", buf.tobytes())])
    page = proj.pages[0]

    # Simulate an overly wide auto-cleaned region that accidentally erased the face (x=70..270)
    wide_box = BoundingBox(x=70, y=110, w=200, h=80)
    reg = TextRegion(
        id="r1",
        order=1,
        box=wide_box,
        cleanedBox=wide_box.model_copy(),
        englishText="HI!",
        burmeseText="ဟေး!",
    )
    page.regions = [reg]
    temp_store.save_project(proj)

    orch = orch_mod.PipelineOrchestrator()
    # Initial wide clean (accidentally wipes the face at x=100, y=150)
    page, u1, r1 = orch.clean_manual_region(proj.id, page.id, wide_box, mode="fill", region_id="r1", restore_previous=False)
    cleaned_path = temp_store.resolve_asset_path(proj.id, page.cleanedFile)
    after_wide = cv2.imread(str(cleaned_path), cv2.IMREAD_COLOR)
    assert float(after_wide[140:160, 90:110].mean()) > 240.0  # face was accidentally erased
    assert u1 == 1 and r1 == 0

    # User shifts/shrinks box to x=155..270 (off the face!) and clicks Re-Clean Box
    adjusted_box = BoundingBox(x=155, y=110, w=115, h=80)
    page, u2, r2 = orch.clean_manual_region(proj.id, page.id, adjusted_box, mode="fill", region_id="r1", restore_previous=True)
    after_adjust = cv2.imread(str(cleaned_path), cv2.IMREAD_COLOR)
    assert float(after_adjust[140:160, 90:110].mean()) < 40.0  # face is 100% restored!
    assert float(after_adjust[130:170, 165:245].mean()) > 245.0  # text stays cleanly erased!
    assert u2 == 2 and r2 == 0

    # Undo brings back the previous state; Redo re-applies the restored face!
    page, u3, r3 = orch.undo_manual_cleanup(proj.id, page.id)
    after_undo = cv2.imread(str(cleaned_path), cv2.IMREAD_COLOR)
    assert float(after_undo[140:160, 90:110].mean()) > 240.0
    assert u3 == 1 and r3 == 1

    page, u4, r4 = orch.redo_manual_cleanup(proj.id, page.id)
    after_redo = cv2.imread(str(cleaned_path), cv2.IMREAD_COLOR)
    assert float(after_redo[140:160, 90:110].mean()) < 40.0
    assert u4 == 2 and r4 == 0

    # Restore Art Only restores original text pixels WITHOUT deleting the region or Burmese text
    page, u5, r5 = orch.restore_region_art_only(proj.id, page.id, "r1")
    assert page.regions[0].deleted is False
    assert page.regions[0].burmeseText == "ဟေး!"
    after_art_restore = cv2.imread(str(cleaned_path), cv2.IMREAD_COLOR)
    assert float(after_art_restore[130:170, 165:245].mean()) < 245.0
    assert u5 == 3 and r5 == 0


def test_series_glossary_store_merge_and_keep_names_prompt(tmp_path: Path):
    from core.glossaries import SeriesGlossaryStore, merge_glossaries
    from core.schemas import GlossaryEntry
    from llm.base import build_manga_system_prompt

    gs = SeriesGlossaryStore(tmp_path / "series_glossaries.json")
    conan = gs.create_series(
        "Detective Conan",
        entries=[
            GlossaryEntry(source="Inspector", target="စစ်ဆေးရေးမှူး", note=""),
            GlossaryEntry(source="Akai", target="အာကိုင်", note=""),
        ],
        keep_names_in_english=True,
    )
    assert len(gs.list_series()) == 1
    assert gs.get_series(conan.id).keepNamesInEnglish is True

    # Chapter override replaces matching series term case-insensitively while preserving others
    merged = merge_glossaries(
        conan.entries,
        [
            GlossaryEntry(source="akai", target="Akai-san", note=""),
            GlossaryEntry(source="Rum", target="Rum", note=""),
        ],
    )
    by_src = {e.source.lower(): e.target for e in merged}
    assert by_src == {"inspector": "စစ်ဆေးရေးမှူး", "akai": "Akai-san", "rum": "Rum"}

    prompt_keep = build_manga_system_prompt(glossary=merged, keep_names_in_english=True)
    assert "KEEP PROPER NAMES IN ENGLISH" in prompt_keep
    assert "Do NOT transliterate character or place names" in prompt_keep

    prompt_normal = build_manga_system_prompt(glossary=merged, keep_names_in_english=False)
    assert "KEEP PROPER NAMES IN ENGLISH" not in prompt_normal

    assert gs.delete_series(conan.id) is True
    assert gs.list_series() == []


def test_bubble_interior_expansion_and_dark_bubble_cleanup():
    from pipeline.orchestrator import expand_box_to_bubble_interior

    # 1. White oval speech bubble (black border) with a tight OCR box inside
    canvas = np.full((500, 500, 3), 220, dtype=np.uint8)
    cv2.ellipse(canvas, (250, 250), (140, 110), 0, 0, 360, (255, 255, 255), -1)
    cv2.ellipse(canvas, (250, 250), (140, 110), 0, 0, 360, (15, 15, 15), 5)

    tight = BoundingBox(x=200, y=215, w=100, h=70)
    expanded = expand_box_to_bubble_interior(canvas, tight, [])
    assert expanded.w > tight.w + 20
    assert expanded.h > tight.h + 10
    # Must stay strictly inside the black oval wall (110..390)
    assert expanded.x >= 112 and expanded.x + expanded.w <= 388

    # 2. Must NOT collide with an adjacent neighbor box
    neighbor = BoundingBox(x=315, y=210, w=60, h=80)
    expanded_safe = expand_box_to_bubble_interior(canvas, tight, [neighbor])
    assert expanded_safe.x + expanded_safe.w <= neighbor.x + 2

    # 3. Open uniform white background (no bubble border) must NOT expand wildly
    open_bg = np.full((500, 500, 3), 255, dtype=np.uint8)
    not_expanded = expand_box_to_bubble_interior(open_bg, tight, [])
    assert not_expanded.w == tight.w and not_expanded.h == tight.h

    # 4. Dark/inverted speech bubble with white text cleans back to deep black (< 55 luma)
    dark_img = np.full((260, 260, 3), 255, dtype=np.uint8)
    cv2.ellipse(dark_img, (130, 130), (105, 85), 0, 0, 360, (18, 18, 18), -1)
    cv2.putText(dark_img, "WAIT!", (78, 142), cv2.FONT_HERSHEY_SIMPLEX, 1.1, (245, 245, 245), 3, cv2.LINE_AA)
    inp = HybridInpainter(force_cpu=True)
    dark_box = BoundingBox(x=68, y=102, w=124, h=56)
    cleaned_dark = inp.inpaint_region(dark_img, dark_box, mode="auto")
    cleaned_med = float(np.median(cv2.cvtColor(cleaned_dark[105:155, 72:188], cv2.COLOR_BGR2GRAY)))
    assert cleaned_med < 55.0


@pytest.mark.asyncio
async def test_parallel_cloud_translation_wave(tmp_path: Path, monkeypatch):
    import asyncio
    from core import projects as projects_mod
    from core.interfaces import TranslatedItem
    from core.schemas import TextRegion, TranslateJobRequest, TranslatorConfig
    from pipeline import orchestrator as orch_mod

    temp_store = ProjectStore(tmp_path / "projects_parallel")
    monkeypatch.setattr(projects_mod, "project_store", temp_store)
    monkeypatch.setattr(orch_mod, "project_store", temp_store)

    img = np.full((240, 240, 3), 255, dtype=np.uint8)
    ok, buf = cv2.imencode(".png", img)
    assert ok

    proj = temp_store.create_project("Parallel Cloud Test")
    proj = temp_store.add_image_bytes(
        proj.id,
        [("01.png", buf.tobytes()), ("02.png", buf.tobytes())],
    )
    for idx, pg in enumerate(proj.pages, start=1):
        pg.cleanedFile = pg.originalFile
        pg.regions = [
            TextRegion(
                id=f"{pg.id}_r1",
                order=1,
                box=BoundingBox(x=20, y=20, w=120, h=60),
                englishText=f"HELLO PAGE {idx}",
            )
        ]
    temp_store.save_project(proj)

    calls: list[str] = []

    class FakeCloudTranslator:
        async def translate_batch(self, items, **kwargs):
            calls.append(items[0].id)
            await asyncio.sleep(0.05)
            return (
                [TranslatedItem(id=it.id, burmese=f"မင်္ဂလာပါ {it.english}") for it in items],
                f"Translated {items[0].id}",
            )

    monkeypatch.setattr(orch_mod, "get_translator", lambda _prov: FakeCloudTranslator())

    orch = orch_mod.PipelineOrchestrator()
    req = TranslateJobRequest(
        pageIds=[p.id for p in proj.pages],
        translator=TranslatorConfig(provider="gemini", parallelPages=2, requestDelaySec=0),
        skipVision=True,
    )
    job = orch.start_job(proj.id, req)
    await orch._tasks[job.id]

    assert job.status == "done"
    assert len(calls) == 2
    saved = temp_store.load_project(proj.id)
    assert all(p.status == "review" for p in saved.pages)
    assert saved.pages[0].regions[0].burmeseText.startswith("မင်္ဂလာပါ")
    assert saved.pages[1].regions[0].burmeseText.startswith("မင်္ဂလာပါ")


@pytest.mark.asyncio
async def test_zero_reencode_import_and_parallel_cli_and_ram_brush_cache(tmp_path: Path, monkeypatch):
    import asyncio
    from core import projects as projects_mod
    from core.interfaces import TranslatedItem
    from core.schemas import TextRegion, TranslateJobRequest, TranslatorConfig
    from pipeline import orchestrator as orch_mod

    temp_store = ProjectStore(tmp_path / "projects_v014")
    monkeypatch.setattr(projects_mod, "project_store", temp_store)
    monkeypatch.setattr(orch_mod, "project_store", temp_store)

    # 1. Zero-reencode chapter import preserves exact original PNG bytes verbatim!
    img = np.full((260, 260, 3), 255, dtype=np.uint8)
    cv2.putText(img, "TEST", (40, 140), cv2.FONT_HERSHEY_SIMPLEX, 1.3, (10, 10, 10), 3, cv2.LINE_AA)
    ok, buf = cv2.imencode(".png", img)
    assert ok
    orig_bytes = buf.tobytes()

    proj = temp_store.create_project("v014 Perf Test")
    proj = temp_store.add_image_bytes(
        proj.id,
        [("01.png", orig_bytes), ("02.png", orig_bytes), ("03.png", orig_bytes)],
    )
    stored_p1 = temp_store.resolve_asset_path(proj.id, proj.pages[0].originalFile).read_bytes()
    assert stored_p1 == orig_bytes

    # 2. Parallel 3x local CLI wave (cli_agy) runs all 3 isolated workers concurrently & honors pageContextMode='off'
    for idx, pg in enumerate(proj.pages, start=1):
        pg.cleanedFile = pg.originalFile
        pg.regions = [
            TextRegion(
                id=f"{pg.id}_r1",
                order=1,
                box=BoundingBox(x=20, y=20, w=120, h=60),
                englishText=f"LINE {idx}",
                ocrConfidence=0.98,
            )
        ]
    temp_store.save_project(proj)

    seen_images: list[int] = []

    class FakeAgyCLI:
        async def translate_batch(self, items, page_images=None, **kwargs):
            seen_images.append(len(page_images or []))
            await asyncio.sleep(0.04)
            return (
                [TranslatedItem(id=it.id, burmese=f"မြန်မာ {it.english}") for it in items],
                f"CLI summary {items[0].id}",
            )

    monkeypatch.setattr(orch_mod, "get_translator", lambda _prov: FakeAgyCLI())
    orch = orch_mod.PipelineOrchestrator()
    req = TranslateJobRequest(
        pageIds=[p.id for p in proj.pages],
        translator=TranslatorConfig(
            provider="cli_agy",
            batchPages=1,
            parallelPages=3,
            pageContextMode="off",
            requestDelaySec=0,
        ),
        skipVision=True,
    )
    job = orch.start_job(proj.id, req)
    await orch._tasks[job.id]
    assert job.status == "done"
    assert seen_images == [0, 0, 0]
    saved = temp_store.load_project(proj.id)
    assert all(p.status == "review" for p in saved.pages)

    # 3. In-RAM brush cache serves consecutive brush dabs cleanly & invalidates on Undo
    p1 = saved.pages[0]
    orch.apply_manual_cleanup(
        proj.id, p1.id, shape="brush", mode="white", points=[(60.0, 125.0)], radius=24.0
    )
    assert (proj.id, p1.id) in orch._pixel_cache
    orch.apply_manual_cleanup(
        proj.id, p1.id, shape="brush", mode="white", points=[(120.0, 125.0)], radius=24.0
    )
    assert (proj.id, p1.id) in orch._pixel_cache
    orch.undo_manual_cleanup(proj.id, p1.id)
    assert (proj.id, p1.id) not in orch._pixel_cache


@pytest.mark.asyncio
async def test_retranslate_empty_manual_box_runs_local_ocr_for_cli(tmp_path: Path, monkeypatch):
    from unittest.mock import AsyncMock, patch
    from core import projects as projects_mod
    from core.interfaces import OCRResult, TranslatedItem
    from core.schemas import TextRegion, TranslatorConfig
    from pipeline import orchestrator as orch_mod

    temp_store = ProjectStore(tmp_path / "projects_manual_ocr")
    monkeypatch.setattr(projects_mod, "project_store", temp_store)
    monkeypatch.setattr(orch_mod, "project_store", temp_store)

    proj = temp_store.create_project("Manual OCR Fallback Test", "rtl")
    img = np.full((240, 240, 3), 255, dtype=np.uint8)
    cv2.putText(img, "IT...", (60, 120), cv2.FONT_HERSHEY_SIMPLEX, 1.4, (0, 0, 0), 3)
    ok, buf = cv2.imencode(".png", img)
    assert ok
    proj = temp_store.add_image_bytes(proj.id, [("01.png", buf.tobytes())])
    page = proj.pages[0]

    region = TextRegion(
        id=f"{page.id}_r1",
        order=1,
        box=BoundingBox(x=40, y=70, w=140, h=80),
        englishText="",
        burmeseText="",
        ocrConfidence=1.0,
        regionType="manual",
    )
    page.regions.append(region)
    temp_store.save_project(proj)

    orch = orch_mod.PipelineOrchestrator()

    fake_translator = type("FakeCliTranslator", (), {})()
    fake_translator.translate_batch = AsyncMock(
        return_value=([TranslatedItem(id=region.id, burmese="ဒါက...")], "")
    )

    with (
        patch.object(orch._ocr, "recognize", return_value=OCRResult(text="IT...", confidence=0.95)),
        patch.object(orch_mod, "get_translator", return_value=fake_translator),
    ):
        updated = await orch.retranslate_region(
            project_id=proj.id,
            page_id=page.id,
            region_id=region.id,
            config=TranslatorConfig(provider="cli_agy", model="gemini-4-hydrogen-low"),
            use_vision_ocr=True,
        )

    assert updated.englishText == "IT..."
    assert updated.ocrConfidence == 0.95
    assert updated.burmeseText == "ဒါက..."
    assert fake_translator.translate_batch.await_count == 1


def test_default_fit_mode_persistence_and_legacy_fallback(tmp_path: Path):
    from core.schemas import TextStyle

    # Legacy TextStyle without fitMode defaults to "balanced"
    legacy_style = TextStyle.model_validate({"fontFamily": "Noto Sans Myanmar", "fontSize": 20})
    assert legacy_style.fitMode == "balanced"

    store = ProjectStore(tmp_path / "projects_fitmode")
    proj = store.create_project("Max Fill Chapter", default_fit_mode="max")
    assert proj.defaultStyle.fitMode == "max"

    reloaded = store.load_project(proj.id)
    assert reloaded.defaultStyle.fitMode == "max"


def test_multilanguage_prompts_parsers_exports_and_project_defaults(tmp_path: Path):
    from exporter.cbz import build_comic_info_xml
    from llm.base import (
        build_manga_system_prompt,
        build_translation_user_prompt,
        find_translation_quality_issues,
        parse_translation_response,
    )
    from pipeline.ocr import clean_ocr_text

    # 1. OCR spacing helper preserves CJK tightness and English spaces
    assert clean_ocr_text(["本当 に", "大丈夫？"], source_lang="ja") == "本当に大丈夫？"
    assert clean_ocr_text(["WAIT A", "SECOND!"], source_lang="en") == "WAIT A SECOND!"

    # 2. Both-way dynamic system/user prompts
    ja_en = build_manga_system_prompt(source_lang="ja", target_lang="en")
    assert "Japanese-to-English" in ja_en
    my_en = build_manga_system_prompt(source_lang="my", target_lang="en")
    assert "Burmese-to-English" in my_en
    en_zhs = build_manga_system_prompt(source_lang="en", target_lang="zh-Hans")
    assert "Simplified Chinese" in en_zhs
    en_zht = build_manga_system_prompt(source_lang="en", target_lang="zh-Hant")
    assert "Traditional Chinese" in en_zht

    items = [TranslationItem(id="r1", english="お前は誰だ？", region_type="bubble")]
    user_prompt = build_translation_user_prompt(items, source_lang="ja", target_lang="en")
    assert '"translated"' in user_prompt
    assert '"source_language": "Japanese"' in user_prompt

    # 3. Parser accepts BOTH new "translated" field and legacy "burmese" field
    new_parsed, _ = parse_translation_response(
        '{"translations":[{"id":"r1","translated":"Who are you?"}],"summary":"Intro"}',
        ["r1"],
        target_lang="en",
    )
    assert new_parsed[0].burmese == "Who are you?"
    legacy_parsed, _ = parse_translation_response(
        '{"translations":[{"id":"r1","burmese":"မင်းဘယ်သူလဲ?"}],"summary":"Intro"}',
        ["r1"],
        target_lang="my",
    )
    assert legacy_parsed[0].burmese == "မင်းဘယ်သူလဲ?"

    # 4. Target-aware foreign script leak detection
    assert find_translation_quality_issues(
        [TranslationItem(id="r1", english="Who are you?", region_type="bubble")],
        [TranslatedItem(id="r1", burmese="你是谁？")],
        source_lang="en",
        target_lang="zh-Hans",
    ) == []
    assert len(find_translation_quality_issues(
        [TranslationItem(id="r1", english="Who are you?", region_type="bubble")],
        [TranslatedItem(id="r1", burmese="你是の谁？")],
        source_lang="en",
        target_lang="zh-Hans",
    )) == 1
    assert find_translation_quality_issues(
        [TranslationItem(id="r1", english="Who are you?", region_type="bubble")],
        [TranslatedItem(id="r1", burmese="お前は誰だ？")],
        source_lang="en",
        target_lang="ja",
    ) == []

    # 5. Project defaults & ComicInfo LanguageISO match target language
    store = ProjectStore(tmp_path / "projects_i18n")
    proj = store.create_project("Raw JP", source_language="ja", target_language="en")
    assert proj.sourceLanguage == "ja"
    assert proj.targetLanguage == "en"
    assert proj.defaultStyle.fontFamily == "Space Grotesk"

    xml_en = build_comic_info_xml("Raw JP", 5, "rtl", target_language="en").decode("utf-8")
    assert "<LanguageISO>en</LanguageISO>" in xml_en
    assert "<Translator>Mango Studio</Translator>" in xml_en
    xml_ja = build_comic_info_xml("Chapter", 5, "rtl", target_language="ja").decode("utf-8")
    assert "<LanguageISO>ja</LanguageISO>" in xml_ja
    xml_zh = build_comic_info_xml("Chapter", 5, "rtl", target_language="zh-Hans").decode("utf-8")
    assert "<LanguageISO>zh</LanguageISO>" in xml_zh


def test_atomic_replace_retries_winerror5_and_concurrent_project_io(tmp_path: Path):
    import os
    from concurrent.futures import ThreadPoolExecutor
    from unittest.mock import patch
    from core.config import atomic_replace

    src = tmp_path / "src.tmp"
    dst = tmp_path / "dst.json"
    src.write_text('{"ok": true}', encoding="utf-8")
    dst.write_text('{"ok": false}', encoding="utf-8")

    real_replace = os.replace
    attempts = {"n": 0}

    def flaky_replace(a, b):
        attempts["n"] += 1
        if attempts["n"] <= 3:
            raise PermissionError(5, "Access is denied")
        return real_replace(a, b)

    with patch("core.config.os.replace", side_effect=flaky_replace):
        atomic_replace(src, dst, attempts=6, base_delay=0.001)

    assert attempts["n"] == 4
    assert dst.read_text(encoding="utf-8") == '{"ok": true}'

    # Concurrent read/write stress test on ProjectStore
    store = ProjectStore(tmp_path / "projects_concurrent")
    proj = store.create_project("Concurrent Chapter")

    def worker(idx: int) -> None:
        if idx % 2 == 0:
            p = store.load_project(proj.id)
            p.name = f"Concurrent Chapter {idx}"
            store.save_project(p)
        else:
            loaded = store.load_project(proj.id)
            assert loaded.id == proj.id

    with ThreadPoolExecutor(max_workers=4) as pool:
        list(pool.map(worker, range(40)))

    final = store.load_project(proj.id)
    assert final.id == proj.id


def test_detector_polarity_bridged_split_oversize_rescue_and_noise_filter():
    from pipeline.detector import (
        _cluster_text_lines,
        _is_noise_line,
        _rescue_oversize_group,
        _split_bridged_double_bubble,
    )

    # 1. Conservative noise filter drops stray symbols/dots while keeping real short words & reactions
    noisy = [
        (10, 10, 35, 35, 0.99, "0"),
        (10, 10, 65, 45, 0.80, "0 0"),
        (10, 10, 35, 35, 0.90, "O"),
        (10, 10, 35, 35, 0.65, ")"),
        (10, 10, 35, 35, 0.65, "("),
        (10, 10, 45, 25, 0.70, "///"),
        (10, 10, 35, 35, 0.92, "U"),
        (10, 10, 35, 35, 0.56, "S"),
        (10, 10, 55, 40, 0.63, "1 -"),
    ]
    for x1, y1, x2, y2, conf, txt in noisy:
        assert _is_noise_line(x1, y1, x2, y2, conf, txt, "en") is True, f"Expected noise: {txt!r}"

    kept = [
        (10, 10, 75, 45, 0.95, "IT..."),
        (10, 10, 60, 45, 0.99, "No"),
        (10, 10, 75, 45, 0.99, "Yes"),
        (10, 10, 70, 45, 0.98, "Eh?"),
        (10, 10, 80, 45, 0.99, "Huh"),
        (10, 10, 75, 45, 0.83, "So."),
        (10, 10, 60, 45, 0.99, "Oh"),
        (10, 10, 85, 45, 0.99, "Ah!!"),
        (10, 10, 45, 45, 0.95, ":("),
        (10, 10, 55, 45, 0.80, "!!"),
        (10, 10, 55, 35, 0.99, "5/5"),
        (10, 10, 30, 40, 0.95, "I"),
    ]
    for x1, y1, x2, y2, conf, txt in kept:
        assert _is_noise_line(x1, y1, x2, y2, conf, txt, "en") is False, f"Expected keep: {txt!r}"

    # 2. Polarity separation: white-on-black banner must NOT merge with adjacent black-on-white bubble
    pol_img = np.full((400, 700, 3), 255, dtype=np.uint8)
    cv2.rectangle(pol_img, (280, 120), (620, 220), (15, 15, 15), -1)
    cv2.putText(pol_img, "BANNER", (320, 185), cv2.FONT_HERSHEY_SIMPLEX, 1.3, (245, 245, 245), 3, cv2.LINE_AA)
    cv2.putText(pol_img, "hello", (150, 185), cv2.FONT_HERSHEY_SIMPLEX, 1.0, (15, 15, 15), 2, cv2.LINE_AA)
    pol_gray = cv2.cvtColor(pol_img, cv2.COLOR_BGR2GRAY)
    pol_lines = [
        (140, 150, 275, 195, 0.99, "hello"),
        (295, 140, 600, 200, 0.99, "BANNER"),
    ]
    pol_groups = _cluster_text_lines(pol_lines, pol_gray, 700, 400)
    assert len(pol_groups) == 2

    # 3. Bridged figure-8 double bubble splitter
    fig8_clean = np.full((400, 640, 3), 255, dtype=np.uint8)
    cv2.putText(fig8_clean, "NO WAY I", (310, 110), cv2.FONT_HERSHEY_SIMPLEX, 0.72, (15, 15, 15), 2, cv2.LINE_AA)
    cv2.putText(fig8_clean, "DIDNT EXPECT", (305, 148), cv2.FONT_HERSHEY_SIMPLEX, 0.72, (15, 15, 15), 2, cv2.LINE_AA)
    cv2.putText(fig8_clean, "OUT OF THE", (60, 186), cv2.FONT_HERSHEY_SIMPLEX, 0.72, (15, 15, 15), 2, cv2.LINE_AA)
    cv2.putText(fig8_clean, "YOU TO CHOOSE", (305, 186), cv2.FONT_HERSHEY_SIMPLEX, 0.72, (15, 15, 15), 2, cv2.LINE_AA)
    cv2.putText(fig8_clean, "DOZENS WHO", (60, 224), cv2.FONT_HERSHEY_SIMPLEX, 0.72, (15, 15, 15), 2, cv2.LINE_AA)
    cv2.putText(fig8_clean, "REINCARNATED", (55, 262), cv2.FONT_HERSHEY_SIMPLEX, 0.72, (15, 15, 15), 2, cv2.LINE_AA)
    fig8_gray = cv2.cvtColor(fig8_clean, cv2.COLOR_BGR2GRAY)
    bridged_lines = [
        (308, 86, 440, 116, 0.99, "NO WAY I"),
        (303, 124, 490, 154, 0.99, "DIDNT EXPECT"),
        (58, 162, 505, 192, 0.98, "OUT OF THE YOU TO CHOOSE"),
        (58, 200, 235, 230, 0.99, "DOZENS WHO"),
        (53, 238, 255, 268, 0.99, "REINCARNATED"),
    ]
    ocr = RapidOCREngine()
    split_fig8 = _split_bridged_double_bubble(bridged_lines, fig8_clean, fig8_gray, ocr_engine=ocr, source_lang="en")
    assert len(split_fig8) == 2
    assert sorted(len(g) for g in split_fig8) == [3, 3]

    # Single-column normal bubble must NOT be split
    single_col = [
        (80, 100, 260, 130, 0.99, "HELLO THERE"),
        (85, 140, 255, 170, 0.99, "MY FRIEND"),
        (75, 180, 265, 210, 0.99, "HOW ARE YOU"),
        (90, 220, 250, 250, 0.99, "DOING TODAY"),
        (110, 260, 230, 290, 0.99, "MY PAL"),
    ]
    assert len(_split_bridged_double_bubble(single_col, fig8_clean, fig8_gray, ocr_engine=ocr, source_lang="en")) == 1

    # 4. Oversize cluster rescue splits wide mega-clusters instead of dropping them
    wide_group = [
        (100, 1400, 300, 1440, 0.99, "I need to claim"),
        (100, 1450, 300, 1490, 0.99, "the skills"),
        (430, 1480, 780, 1540, 0.99, "Reincarnator Benefits"),
        (860, 1440, 1000, 1490, 0.99, "I'm going"),
        (860, 1500, 1000, 1550, 0.99, "to die"),
    ]
    rescued = _rescue_oversize_group(wide_group, orig_w=1284, orig_h=1826, max_w_ratio=0.55, max_h_ratio=0.45)
    assert len(rescued) == 2
    assert sum(len(rg) for rg in rescued) == len(wide_group)
    for rg in rescued:
        bw = max(it[2] for it in rg) - min(it[0] for it in rg)
        assert bw <= 1284 * 0.55

    # 5. Fast rec-only single-line OCR reads a crisp cropped line accurately
    line_crop = np.full((60, 280, 3), 255, dtype=np.uint8)
    cv2.putText(line_crop, "OUT OF THE", (18, 42), cv2.FONT_HERSHEY_SIMPLEX, 1.0, (15, 15, 15), 2, cv2.LINE_AA)
    rec_res = ocr.recognize_line(line_crop, source_lang="en")
    assert "OUT OF THE" in rec_res.text.upper()
    assert rec_res.confidence > 0.7


def test_resolve_adjacent_overlaps_preserves_crisp_ocr_and_strip_filter():
    from pipeline.detector import _is_plausible_recovered_strip_text

    # 1. Trimming slightly overlapping high-confidence boxes preserves needs_crop_ocr=False
    r1 = DetectedRegion(
        box=BoundingBox(x=100, y=100, w=120, h=80),
        mask=np.full((80, 120), 255, dtype=np.uint8),
        confidence=0.99,
        region_type="bubble",
        ocr_text="Hello",
        needs_crop_ocr=False,
    )
    r2 = DetectedRegion(
        box=BoundingBox(x=205, y=105, w=120, h=80),
        mask=np.full((80, 120), 255, dtype=np.uint8),
        confidence=0.98,
        region_type="bubble",
        ocr_text="World",
        needs_crop_ocr=False,
    )
    trimmed = resolve_adjacent_overlaps([r1, r2], 800, 1100)
    assert len(trimmed) == 2
    assert trimmed[0].needs_crop_ocr is False
    assert trimmed[1].needs_crop_ocr is False

    # Empty text or low confidence still triggers crop OCR after overlap trim
    r_empty = DetectedRegion(
        box=BoundingBox(x=100, y=300, w=120, h=80),
        mask=np.full((80, 120), 255, dtype=np.uint8),
        confidence=0.99,
        region_type="bubble",
        ocr_text="",
        needs_crop_ocr=False,
    )
    r_low = DetectedRegion(
        box=BoundingBox(x=205, y=305, w=120, h=80),
        mask=np.full((80, 120), 255, dtype=np.uint8),
        confidence=0.60,
        region_type="bubble",
        ocr_text="maybe",
        needs_crop_ocr=False,
    )
    trimmed_low = resolve_adjacent_overlaps([r_empty, r_low], 800, 1100)
    assert trimmed_low[0].needs_crop_ocr is True
    assert trimmed_low[1].needs_crop_ocr is True

    # 2. Recovered strip plausibility filter and duplicate prefix/suffix guard
    assert _is_plausible_recovered_strip_text("My", 0.99, "immediate goals are these.") is True
    assert _is_plausible_recovered_strip_text("COULD", 0.95, "THAT BE HIM?") is True
    assert _is_plausible_recovered_strip_text("!!", 0.85, "WAIT") is True
    assert _is_plausible_recovered_strip_text("I", 0.90, "think so") is True

    assert _is_plausible_recovered_strip_text("My", 0.50, "immediate goals") is False
    assert _is_plausible_recovered_strip_text("U", 0.95, "something") is False
    assert _is_plausible_recovered_strip_text("That's", 0.90, "That's why I'll give you...") is False
    assert _is_plausible_recovered_strip_text("again.", 0.90, "never make that mistake again.") is False


@pytest.mark.asyncio
async def test_speed_optimizations_smart_auto_bubble_cap_rolling_pool_and_rotated_early_exit(
    tmp_path: Path, monkeypatch
):
    import asyncio
    import time
    from unittest.mock import patch
    from core import projects as projects_mod
    from core.interfaces import OCRResult, TranslatedItem
    from core.schemas import TextRegion, TranslateJobRequest, TranslatorConfig
    from pipeline import orchestrator as orch_mod

    # 1. Smart "auto" page-image attachment skips clean high-conf floating/bubble regions
    clean_regs = [
        TextRegion(
            id="r1",
            order=1,
            box=BoundingBox(x=0, y=0, w=100, h=60),
            englishText="Hello there",
            ocrConfidence=0.95,
            regionType="floating",
        ),
        TextRegion(
            id="r2",
            order=2,
            box=BoundingBox(x=0, y=80, w=100, h=60),
            englishText="Alright",
            ocrConfidence=0.98,
            regionType="bubble",
        ),
    ]
    assert orch_mod.PipelineOrchestrator._should_attach_page_image(clean_regs, "auto", "en") is False
    assert orch_mod.PipelineOrchestrator._should_attach_page_image(clean_regs, "always", "en") is True
    assert orch_mod.PipelineOrchestrator._should_attach_page_image(clean_regs, "auto", "my") is True
    low_conf_regs = [
        clean_regs[0].model_copy(update={"ocrConfidence": 0.80}),
    ]
    assert orch_mod.PipelineOrchestrator._should_attach_page_image(low_conf_regs, "auto", "en") is True
    empty_regs = [clean_regs[0].model_copy(update={"englishText": ""})]
    assert orch_mod.PipelineOrchestrator._should_attach_page_image(empty_regs, "auto", "en") is True
    flag_regs = [clean_regs[0].model_copy(update={"needsVisionFallback": True})]
    assert orch_mod.PipelineOrchestrator._should_attach_page_image(flag_regs, "auto", "en") is True

    # 2. Bubble-capped CLI batching packs light clean pages, splits dense or image-rescue pages
    def _make_page(pid: str, n: int, conf: float = 0.99) -> PageRecord:
        return PageRecord(
            id=pid,
            index=0,
            filename=f"{pid}.png",
            width=800,
            height=1100,
            originalFile=f"originals/{pid}.png",
            cleanedFile=f"cleaned/{pid}.png",
            regions=[
                TextRegion(
                    id=f"{pid}_r{i}",
                    order=i + 1,
                    box=BoundingBox(x=10, y=10, w=80, h=40),
                    englishText="Sample text",
                    ocrConfidence=conf,
                )
                for i in range(n)
            ],
        )

    p10 = _make_page("p10", 10)
    p12 = _make_page("p12", 12)
    p19 = _make_page("p19", 19)
    p18 = _make_page("p18", 18)
    p_low = _make_page("plow", 4, conf=0.70)

    assert orch_mod.can_append_to_cli_batch([p10], p12, 2, "auto", "en") is True
    assert orch_mod.can_append_to_cli_batch([p19], p18, 2, "auto", "en") is False
    assert orch_mod.can_append_to_cli_batch([p10], p_low, 2, "auto", "en") is False
    assert orch_mod.can_append_to_cli_batch([p_low], p10, 2, "auto", "en") is False

    # 3. Rolling Semaphore pool starts Page 3 BEFORE slow Page 1 finishes (no fixed wave barrier!)
    temp_store = ProjectStore(tmp_path / "projects_rolling")
    monkeypatch.setattr(projects_mod, "project_store", temp_store)
    monkeypatch.setattr(orch_mod, "project_store", temp_store)

    img = np.full((200, 200, 3), 255, dtype=np.uint8)
    ok, buf = cv2.imencode(".png", img)
    assert ok
    proj = temp_store.create_project("Rolling Pool Test")
    proj = temp_store.add_image_bytes(
        proj.id,
        [(f"0{i}.png", buf.tobytes()) for i in range(1, 5)],
    )
    for i, pg in enumerate(proj.pages, start=1):
        pg.cleanedFile = pg.originalFile
        pg.regions = [
            TextRegion(
                id=f"{pg.id}_r1",
                order=1,
                box=BoundingBox(x=10, y=10, w=80, h=40),
                englishText=f"LINE {i}",
                ocrConfidence=0.99,
            )
        ]
    temp_store.save_project(proj)

    events_ts: dict[str, float] = {}

    class StaggeredTranslator:
        async def translate_batch(self, items, **kwargs):
            label = items[0].english
            events_ts[f"start_{label}"] = time.perf_counter()
            delay = 0.22 if label == "LINE 1" else 0.03
            await asyncio.sleep(delay)
            events_ts[f"end_{label}"] = time.perf_counter()
            return [TranslatedItem(id=it.id, burmese=f"မြန်မာ {it.english}") for it in items], ""

    monkeypatch.setattr(orch_mod, "get_translator", lambda _p: StaggeredTranslator())
    orch = orch_mod.PipelineOrchestrator()
    req = TranslateJobRequest(
        pageIds=[p.id for p in proj.pages],
        translator=TranslatorConfig(
            provider="gemini",
            parallelPages=2,
            pageContextMode="auto",
            requestDelaySec=0,
        ),
        skipVision=True,
    )
    job = orch.start_job(proj.id, req)
    await orch._tasks[job.id]

    assert job.status == "done"
    assert events_ts["start_LINE 3"] < events_ts["end_LINE 1"], (
        "Rolling pool should start Page 3 as soon as Page 2 finishes without waiting for slow Page 1"
    )
    saved = temp_store.load_project(proj.id)
    assert all(p.status == "review" for p in saved.pages)

    # 4. RapidOCREngine.recognize_rotated early-exits after 1 call when first orientation is crisp
    ocr = RapidOCREngine()
    strip = np.full((180, 40, 3), 255, dtype=np.uint8)
    with patch.object(ocr, "recognize", return_value=OCRResult(text="HELLO FRIEND", confidence=0.95)) as m_rec:
        res, rot = ocr.recognize_rotated(strip, source_lang="en")
        assert rot == 90.0
        assert res.text == "HELLO FRIEND"
        assert m_rec.call_count == 1

    with patch.object(ocr, "recognize", return_value=OCRResult(text="", confidence=0.40)) as m_rec2:
        ocr.recognize_rotated(strip, source_lang="en")
        assert m_rec2.call_count == 2







