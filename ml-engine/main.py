from __future__ import annotations

import asyncio
from contextlib import asynccontextmanager
import json
import threading
from pathlib import Path
from typing import Optional
from fastapi import BackgroundTasks, FastAPI, File, Form, HTTPException, Request, UploadFile
from fastapi.middleware.cors import CORSMiddleware
from fastapi.responses import FileResponse, JSONResponse, StreamingResponse
from pydantic import BaseModel

from core.config import DATA_DIR, EXPORTS_DIR, LOCAL_TOKEN
from core.glossaries import glossary_store
from core.model_manager import model_manager
from core.projects import project_store
from core.schemas import (
    AutoFitMode,
    ExportConfig,
    LanguageCode,
    GlossaryEntry,
    ManualCleanRegionRequest,
    ManualCleanupRequest,
    ProjectData,
    ProviderTestRequest,
    RetranslateRegionRequest,
    SeriesGlossary,
    TranslateJobRequest,
)
from llm.registry import PROVIDER_CATALOG, detect_local_clis, discover_models, get_translator

_orchestrator_instance = None
_orchestrator_lock = threading.Lock()


def get_orchestrator():
    """Lazy-load OpenCV / RapidOCR / ONNX pipeline after Uvicorn binds so app boot is <1s."""
    global _orchestrator_instance
    if _orchestrator_instance is None:
        with _orchestrator_lock:
            if _orchestrator_instance is None:
                from pipeline.orchestrator import orchestrator as _orch

                _orchestrator_instance = _orch
    return _orchestrator_instance


def _background_warmup() -> None:
    try:
        orch = get_orchestrator()
        orch.warmup()
    except Exception:
        pass


@asynccontextmanager
async def _lifespan(_app: FastAPI):
    # Warm up OpenCV & RapidOCR quietly after the HTTP server is already accepting requests
    threading.Thread(target=_background_warmup, daemon=True, name="ml-warmup").start()
    yield


app = FastAPI(title="Mango Studio ML & Export Engine", version="0.3.2", lifespan=_lifespan)


@app.middleware("http")
async def verify_local_token(request: Request, call_next):
    if LOCAL_TOKEN and request.method != "OPTIONS":
        header_token = request.headers.get("X-Local-Token", "").strip()
        query_token = request.query_params.get("token", "").strip()
        if header_token != LOCAL_TOKEN and query_token != LOCAL_TOKEN:
            return JSONResponse(status_code=401, content={"detail": "Unauthorized local request"})
    return await call_next(request)


# Register CORSMiddleware AFTER http middleware (Starlette runs LIFO) so 401 responses include CORS headers
app.add_middleware(
    CORSMiddleware,
    allow_origins=["*"],
    allow_credentials=True,
    allow_methods=["*"],
    allow_headers=["*"],
)


# ---------------------------------------------------------------------------
# Health, Hardware & Providers
# ---------------------------------------------------------------------------


@app.get("/api/health")
async def health():
    from core.onnx_runtime import get_runtime_info

    return {
        "ok": True,
        "dataDir": str(DATA_DIR),
        "exportsDir": str(EXPORTS_DIR),
        "runtime": get_runtime_info(),
        "models": model_manager.list_status(),
        "localClis": detect_local_clis(),
    }


@app.get("/api/providers")
async def list_providers():
    return {
        "providers": PROVIDER_CATALOG,
        "localClis": detect_local_clis(),
    }


@app.post("/api/providers/test")
async def test_provider(req: ProviderTestRequest):
    translator = get_translator(req.translator.provider)
    return await translator.test_connection(req.translator)


@app.post("/api/providers/models")
async def list_provider_models(req: ProviderTestRequest):
    try:
        models = await discover_models(req.translator)
        return {"ok": True, "models": models}
    except Exception as exc:
        return {"ok": False, "models": [], "error": str(exc) or type(exc).__name__}


# ---------------------------------------------------------------------------
# ONNX Model Manager
# ---------------------------------------------------------------------------


@app.get("/api/models")
async def get_models():
    return {"models": model_manager.list_status()}


@app.post("/api/models/{model_id}/download")
async def download_model(model_id: str):
    try:
        return await model_manager.start_download(model_id)
    except ValueError as exc:
        raise HTTPException(status_code=404, detail=str(exc))


@app.post("/api/models/{model_id}/cancel")
async def cancel_model_download(model_id: str):
    return {"cancelled": model_manager.cancel_download(model_id)}


@app.delete("/api/models/{model_id}")
async def delete_model(model_id: str):
    return {"deleted": await model_manager.delete_model(model_id)}


# ---------------------------------------------------------------------------
# Local Projects & Page Management
# ---------------------------------------------------------------------------


class CreateProjectBody(BaseModel):
    name: str = "Untitled Chapter"
    readingDirection: str = "rtl"
    defaultFitMode: AutoFitMode = "balanced"
    sourceLanguage: LanguageCode = "en"
    targetLanguage: LanguageCode = "my"


class ImportPathsBody(BaseModel):
    paths: list[str]


class ReorderPagesBody(BaseModel):
    pageIds: list[str]


class CreateSeriesGlossaryBody(BaseModel):
    name: str
    keepNamesInEnglish: bool = False
    entries: list[GlossaryEntry] = []


# ---------------------------------------------------------------------------
# Shared Series Glossaries (Reusable Across Chapters)
# ---------------------------------------------------------------------------


@app.get("/api/glossaries")
async def list_series_glossaries():
    return {"series": [s.model_dump() for s in glossary_store.list_series()]}


@app.post("/api/glossaries")
async def create_series_glossary(body: CreateSeriesGlossaryBody):
    created = glossary_store.create_series(
        name=body.name,
        entries=body.entries,
        keep_names_in_english=body.keepNamesInEnglish,
    )
    return created.model_dump()


@app.put("/api/glossaries/{series_id}")
async def update_series_glossary(series_id: str, body: SeriesGlossary):
    if body.id != series_id:
        body.id = series_id
    saved = glossary_store.upsert_series(body)
    return saved.model_dump()


@app.delete("/api/glossaries/{series_id}")
async def delete_series_glossary(series_id: str):
    return {"deleted": glossary_store.delete_series(series_id)}


@app.get("/api/projects")
async def list_projects():
    return {"projects": [p.model_dump() for p in project_store.list_projects()]}


@app.post("/api/projects")
async def create_project(body: CreateProjectBody):
    proj = project_store.create_project(
        body.name,
        reading_direction=body.readingDirection,
        default_fit_mode=body.defaultFitMode,
        source_language=body.sourceLanguage,
        target_language=body.targetLanguage,
    )
    return proj.model_dump()


@app.get("/api/projects/{project_id}")
async def get_project(project_id: str, background_tasks: BackgroundTasks):
    try:
        proj = project_store.load_project(project_id)
        background_tasks.add_task(project_store.warm_project_previews, project_id, 1600)
        return proj.model_dump()
    except FileNotFoundError as exc:
        raise HTTPException(status_code=404, detail=str(exc))


@app.put("/api/projects/{project_id}")
async def update_project(project_id: str, data: ProjectData):
    if data.id != project_id:
        raise HTTPException(status_code=400, detail="Project ID mismatch")
    saved = project_store.save_project(data)
    return saved.model_dump()


@app.delete("/api/projects/{project_id}")
async def delete_project(project_id: str):
    if _orchestrator_instance is not None:
        _orchestrator_instance.clear_project_caches(project_id)
    project_store.delete_project(project_id)
    return {"deleted": True}


@app.post("/api/projects/{project_id}/pages/upload")
async def upload_pages(project_id: str, files: list[UploadFile] = File(...)):
    payload: list[tuple[str, bytes]] = []
    for f in files:
        content = await f.read()
        if content:
            payload.append((f.filename or "page.png", content))
    try:
        proj = project_store.add_image_bytes(project_id, payload)
        return proj.model_dump()
    except FileNotFoundError as exc:
        raise HTTPException(status_code=404, detail=str(exc))


@app.post("/api/projects/{project_id}/pages/import-paths")
async def import_local_paths(project_id: str, body: ImportPathsBody):
    try:
        proj = project_store.add_local_paths(project_id, body.paths)
        return proj.model_dump()
    except FileNotFoundError as exc:
        raise HTTPException(status_code=404, detail=str(exc))


@app.delete("/api/projects/{project_id}/pages/{page_id}")
async def delete_page(project_id: str, page_id: str):
    try:
        if _orchestrator_instance is not None:
            _orchestrator_instance.clear_page_caches(project_id, page_id)
        proj = project_store.delete_page(project_id, page_id)
        return proj.model_dump()
    except FileNotFoundError as exc:
        raise HTTPException(status_code=404, detail=str(exc))


@app.put("/api/projects/{project_id}/pages/reorder")
async def reorder_pages(project_id: str, body: ReorderPagesBody):
    try:
        proj = project_store.reorder_pages(project_id, body.pageIds)
        return proj.model_dump()
    except FileNotFoundError as exc:
        raise HTTPException(status_code=404, detail=str(exc))


@app.get("/api/projects/{project_id}/thumbs/{page_id}")
async def get_page_thumbnail(project_id: str, page_id: str, width: int = 280):
    try:
        clamped = max(80, min(640, width))
        thumb = await asyncio.to_thread(
            project_store.get_or_create_thumbnail, project_id, page_id, clamped
        )
    except FileNotFoundError as exc:
        raise HTTPException(status_code=404, detail=str(exc))
    except ValueError as exc:
        raise HTTPException(status_code=400, detail=str(exc))
    return FileResponse(
        thumb,
        media_type="image/webp",
        headers={"Cache-Control": "public, max-age=31536000, immutable"},
    )


@app.get("/api/projects/{project_id}/files/{rel_path:path}")
async def get_project_file(
    project_id: str,
    rel_path: str,
    max_dim: Optional[int] = None,
    v: Optional[str] = None,
):
    try:
        if max_dim and max_dim > 0:
            clamped = max(512, min(4096, max_dim))
            path = await asyncio.to_thread(
                project_store.get_or_create_preview, project_id, rel_path, clamped
            )
        else:
            path = project_store.resolve_asset_path(project_id, rel_path)
    except FileNotFoundError as exc:
        raise HTTPException(status_code=404, detail=str(exc))
    except ValueError as exc:
        raise HTTPException(status_code=400, detail=str(exc))
    if not path.exists() or not path.is_file():
        raise HTTPException(status_code=404, detail="Asset not found")
    # Immutable originals and versioned (?v=...) cleaned images can be cached aggressively by WebView2
    if rel_path.startswith("originals/"):
        cache_hdr = "public, max-age=31536000, immutable"
    elif v:
        cache_hdr = "public, max-age=3600"
    else:
        cache_hdr = "no-store"
    return FileResponse(path, headers={"Cache-Control": cache_hdr})


# ---------------------------------------------------------------------------
# Region Restoration, Manual Cleaning & Single-Bubble Re-Translation
# ---------------------------------------------------------------------------


@app.post("/api/projects/{project_id}/pages/{page_id}/restore-region/{region_id}")
async def restore_region_pixels(project_id: str, page_id: str, region_id: str):
    try:
        saved = await asyncio.to_thread(
            get_orchestrator().restore_and_delete_region,
            project_id,
            page_id,
            region_id,
        )
    except FileNotFoundError as exc:
        raise HTTPException(status_code=404, detail=str(exc))
    return saved.model_dump()


@app.post("/api/projects/{project_id}/pages/{page_id}/manual-cleanup")
async def manual_cleanup_page(
    project_id: str,
    page_id: str,
    body: ManualCleanupRequest,
):
    try:
        page, undo_depth, redo_depth = await asyncio.to_thread(
            get_orchestrator().apply_manual_cleanup,
            project_id,
            page_id,
            body.shape,
            body.mode,
            [(pt.x, pt.y) for pt in body.points],
            body.radius,
            body.box,
        )
        return {
            "page": page.model_dump(),
            "canUndoClean": undo_depth > 0,
            "undoDepth": undo_depth,
            "canRedoClean": redo_depth > 0,
            "redoDepth": redo_depth,
        }
    except FileNotFoundError as exc:
        raise HTTPException(status_code=404, detail=str(exc))
    except Exception as exc:
        raise HTTPException(status_code=500, detail=str(exc))


@app.post("/api/projects/{project_id}/pages/{page_id}/undo-cleanup")
async def undo_manual_cleanup_page(project_id: str, page_id: str):
    try:
        page, undo_depth, redo_depth = await asyncio.to_thread(
            get_orchestrator().undo_manual_cleanup,
            project_id,
            page_id,
        )
        return {
            "page": page.model_dump(),
            "canUndoClean": undo_depth > 0,
            "undoDepth": undo_depth,
            "canRedoClean": redo_depth > 0,
            "redoDepth": redo_depth,
        }
    except FileNotFoundError as exc:
        raise HTTPException(status_code=404, detail=str(exc))
    except Exception as exc:
        raise HTTPException(status_code=500, detail=str(exc))


@app.post("/api/projects/{project_id}/pages/{page_id}/redo-cleanup")
async def redo_manual_cleanup_page(project_id: str, page_id: str):
    try:
        page, undo_depth, redo_depth = await asyncio.to_thread(
            get_orchestrator().redo_manual_cleanup,
            project_id,
            page_id,
        )
        return {
            "page": page.model_dump(),
            "canUndoClean": undo_depth > 0,
            "undoDepth": undo_depth,
            "canRedoClean": redo_depth > 0,
            "redoDepth": redo_depth,
        }
    except FileNotFoundError as exc:
        raise HTTPException(status_code=404, detail=str(exc))
    except Exception as exc:
        raise HTTPException(status_code=500, detail=str(exc))


@app.get("/api/projects/{project_id}/pages/{page_id}/cleanup-history")
async def get_cleanup_history(project_id: str, page_id: str):
    undo_depth, redo_depth = get_orchestrator().get_cleanup_history_depth(project_id, page_id)
    return {
        "canUndoClean": undo_depth > 0,
        "undoDepth": undo_depth,
        "canRedoClean": redo_depth > 0,
        "redoDepth": redo_depth,
    }


@app.post("/api/projects/{project_id}/pages/{page_id}/restore-region-art/{region_id}")
async def restore_region_art_only(project_id: str, page_id: str, region_id: str):
    try:
        page, undo_depth, redo_depth = await asyncio.to_thread(
            get_orchestrator().restore_region_art_only,
            project_id,
            page_id,
            region_id,
        )
        return {
            "page": page.model_dump(),
            "canUndoClean": undo_depth > 0,
            "undoDepth": undo_depth,
            "canRedoClean": redo_depth > 0,
            "redoDepth": redo_depth,
        }
    except FileNotFoundError as exc:
        raise HTTPException(status_code=404, detail=str(exc))
    except Exception as exc:
        raise HTTPException(status_code=500, detail=str(exc))


@app.post("/api/projects/{project_id}/pages/{page_id}/clean-region")
async def clean_manual_region(
    project_id: str,
    page_id: str,
    body: ManualCleanRegionRequest,
):
    try:
        page, undo_depth, redo_depth = await asyncio.to_thread(
            get_orchestrator().clean_manual_region,
            project_id,
            page_id,
            body.box,
            body.mode,
            body.regionId,
            body.restorePrevious,
        )
        return {
            "page": page.model_dump(),
            "canUndoClean": undo_depth > 0,
            "undoDepth": undo_depth,
            "canRedoClean": redo_depth > 0,
            "redoDepth": redo_depth,
        }
    except FileNotFoundError as exc:
        raise HTTPException(status_code=404, detail=str(exc))
    except Exception as exc:
        raise HTTPException(status_code=500, detail=str(exc))


@app.post("/api/projects/{project_id}/pages/{page_id}/regions/{region_id}/retranslate")
async def retranslate_region(
    project_id: str,
    page_id: str,
    region_id: str,
    body: RetranslateRegionRequest,
):
    try:
        region = await get_orchestrator().retranslate_region(
            project_id=project_id,
            page_id=page_id,
            region_id=region_id,
            config=body.translator,
            english_override=body.englishText,
            use_vision_ocr=body.useVisionOcr,
        )
        return region.model_dump()
    except FileNotFoundError as exc:
        raise HTTPException(status_code=404, detail=str(exc))
    except Exception as exc:
        raise HTTPException(status_code=500, detail=str(exc))


# ---------------------------------------------------------------------------
# Translation Jobs (Async + SSE Progress Stream)
# ---------------------------------------------------------------------------


@app.post("/api/projects/{project_id}/translate")
async def start_translation_job(project_id: str, req: TranslateJobRequest):
    try:
        project_store.load_project(project_id)
    except FileNotFoundError as exc:
        raise HTTPException(status_code=404, detail=str(exc))
    job = get_orchestrator().start_job(project_id, req)
    return {"jobId": job.id}


@app.get("/api/jobs/{job_id}/events")
async def stream_job_events(job_id: str):
    return StreamingResponse(
        get_orchestrator().subscribe(job_id),
        media_type="text/event-stream",
        headers={
            "Cache-Control": "no-cache",
            "Connection": "keep-alive",
            "X-Accel-Buffering": "no",
        },
    )


@app.post("/api/jobs/{job_id}/cancel")
async def cancel_job(job_id: str):
    return {"cancelled": get_orchestrator().cancel_job(job_id)}


# ---------------------------------------------------------------------------
# Multi-Format Export (PNG/JPG/WebP/ZIP, CBZ, PDF, EPUB 3, Long Vertical Strip)
# ---------------------------------------------------------------------------


@app.post("/api/projects/{project_id}/export")
async def export_project(
    project_id: str,
    config_json: str = Form(...),
    pages: list[UploadFile] = File(...),
):
    from exporter.common import ensure_output_dir

    try:
        project = project_store.load_project(project_id)
    except FileNotFoundError as exc:
        raise HTTPException(status_code=404, detail=str(exc))

    try:
        config = ExportConfig.model_validate_json(config_json)
        if not config.targetLanguage:
            config.targetLanguage = project.targetLanguage
    except Exception as exc:
        raise HTTPException(status_code=400, detail=f"Invalid export config: {exc}")

    page_blobs: list[tuple[str, bytes]] = []
    for idx, f in enumerate(pages, start=1):
        raw = await f.read()
        if raw:
            page_blobs.append((f.filename or f"{idx:03d}.png", raw))
    if not page_blobs:
        raise HTTPException(status_code=400, detail="No rendered pages provided for export")

    out_dir = ensure_output_dir(config.outputDir, EXPORTS_DIR)

    if config.format == "images_folder":
        from exporter.images_zip import export_images_folder

        return await asyncio.to_thread(export_images_folder, page_blobs, out_dir, config, project.name)
    if config.format == "images_zip":
        from exporter.images_zip import export_images_zip

        return await asyncio.to_thread(export_images_zip, page_blobs, out_dir, config, project.name)
    if config.format == "cbz":
        from exporter.cbz import export_cbz

        return await asyncio.to_thread(export_cbz, page_blobs, out_dir, config, project.name)
    if config.format == "pdf":
        from exporter.pdf import export_pdf

        return await asyncio.to_thread(export_pdf, page_blobs, out_dir, config, project.name)
    if config.format == "epub":
        from exporter.epub import export_epub

        return await asyncio.to_thread(export_epub, page_blobs, out_dir, config, project.name)
    if config.format == "vertical_strip":
        from exporter.vertical_strip import export_vertical_strip

        return await asyncio.to_thread(export_vertical_strip, page_blobs, out_dir, config, project.name)

    raise HTTPException(status_code=400, detail=f"Unsupported export format: {config.format}")
