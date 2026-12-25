# MangaBurma Studio

**English → Burmese (Myanmar Unicode) Manga Translator & Typesetting Desktop Studio** built with **Tauri v2 (React 19 + TypeScript + Rust)** and a bundled local **Python FastAPI + ONNX Runtime** vision, cleaning, and export engine.

## Download (Windows)
Grab the standalone Windows installer (`MangaBurma Studio_0.1.0_x64-setup.exe`) from the [Releases](../../releases) page — no Python or Node.js installation required.

## Highlights (v0.1.0)
- **Local-First, Zero Login:** Upload manga images, folders, or ZIP/CBZ chapters with automatic local workspace saving (`project.json`, `originals/`, `cleaned/`, `masks/`).
- **Hybrid Local Vision + Cloud APIs + Local CLI Agents:**
  - **Local ONNX Pipeline:** English-tuned RapidOCR (`en_PP-OCRv3`), vertical margin & two-column double-bubble splitting, 3-mode Text Detection Scope (`Dialogue Only`, `Dialogue + Margins`, `All + SFX & Signs`), cover/page exclusion, and DirectML GPU acceleration on Windows.
  - **Cloud API Providers (BYOK):** Google Gemini, OpenAI, Anthropic Claude, OpenRouter, and Custom OpenAI-Compatible (Ollama / LM Studio) with native OS Keychain / Windows Credential Manager storage and smart `429`/5xx/safety-fallback retries.
  - **Local CLI Agents (No API Key):** Reuse locally signed-in **Antigravity CLI (`agy`)**, **Codex CLI (`codex`)**, or **Claude Code (`claude`)** with visual context, model selection, and reasoning effort controls.
- **Burmese (Myanmar Unicode) Typesetting & Proofreading Studio:**
  - Bundled offline Myanmar fonts (`Noto Sans Myanmar`, `Padauk`, `Noto Serif Myanmar`).
  - Syllable-aware, **oval speech-bubble Burmese line wrapping** + consistent page-wide dialogue sizing with 1:1 WYSIWYG preview-to-export parity.
  - **Keep Character Names in English** toggle, **Shared Series Glossaries**, chapter-wide **Find & Replace (`Ctrl+H`)**, QA issue flagging (`Issues Only` / `Next Issue`), and two-way canvas ↔ inspector scroll sync.
- **Manual Clean Up & Art Restoration:**
  - Precision **Clean Up Brush & Rect** tool (`White`, `Match BG`, `Inpaint`, `Restore` / hold `Alt`), **Re-Clean Box** (restores previously cleaned character faces when moving a box), **Restore Art**, and 20-step Undo/Redo.
  - Smooth two-finger touchpad pinch-to-zoom, persistent zoom across pages, and layout-independent keyboard shortcuts (works on both English and Myanmar Unicode keyboards).
- **1-Click Export Presets & 5 Formats (Parallel Rendering):**
  - **Presets:** `Telegram / Social` (1600px WebP ZIP), `Reader CBZ` (1800px JPG + `ComicInfo.xml`), `Full 4K Archive` (lossless PNG ZIP), `Webtoon Strip` (1200px auto-sliced JPG).
  - **Formats:** PNG / JPG / WebP (page, folder, ZIP), CBZ (`ComicInfo.xml` with `LanguageISO=my`), margin-free PDF, Fixed-Layout EPUB 3, and Long Vertical Webtoon Strip.

## Keyboard Shortcuts
- **Navigation:** `PageDown`/`PageUp`, `Alt + ←/→`, or `←/→` (when no box selected)
- **Proofreading:** `Enter` (edit selected bubble), `Tab`/`Shift+Tab` (step bubbles), `Esc` (exit/deselect), `Ctrl + Enter` (mark reviewed & next page), `Ctrl + H` (Find & Replace)
- **View & Zoom:** `1`/`2`/`3`/`4` (Translated / Original / Cleaned / Split), `Hold O` or `0` (peek Original), `H` (hide/show box outlines), `F` or `Ctrl + 0` (Fit to screen), `+`/`-` or 2-finger pinch (Zoom), `Space + Drag` (Pan)
- **Tools & Sizing:** `V` (Select), `A` (Add Box), `B` (Clean Up), `[`/`]` (brush size), `R` (Re-Clean Box), `Ctrl + ]`/`[` (selected bubble font size ±2px), `Delete` (delete box & restore art)

## Development & Building from Source

```bash
# Install frontend dependencies
npm install

# Run desktop app in development (with live HMR + uvicorn --reload)
npm run tauri dev

# Build standalone ML sidecar + Windows NSIS .exe installer
ml-engine\.venv\Scripts\python.exe ml-engine\build_sidecar.py
npm run tauri build
```

### Automated Tests
```bash
npm run test
npm run build
ml-engine\.venv\Scripts\pytest.exe ml-engine\tests -v
```

## Notes on Optional Neural ONNX Models
- Built-in **RapidOCR** and fast bubble cleaning work immediately out of the box.
- Open **Settings → ONNX Models** inside the app to download `comictextdetector.pt.onnx`, `en_PP-OCRv3_rec_infer.onnx`, and `lama_fp32.onnx` for enhanced neural bubble segmentation, English OCR, and textured screentone inpainting.
