# MangaBurma Studio

**English → Burmese (Myanmar Unicode) Manga Translator & Typesetting Desktop Studio** built with **Tauri v2 (React 19 + TypeScript + Rust)** and a bundled local **Python FastAPI + ONNX Runtime** vision, cleaning, and export engine.

## Download (Windows & macOS)
Grab a ready-to-run build from the [Releases](../../releases) page — no Python or Node.js installation required:
- **Windows Installer:** `MangaBurma.Studio_0.2.4_x64-setup.exe`
- **Windows Portable (No Install):** `MangaBurma-Studio-v0.2.4-windows-x64-portable.zip` (unzip & run)
- **macOS (Apple Silicon):** `MangaBurma.Studio_0.2.4_aarch64.dmg`

> Once installed (`v0.2.0+`), future releases download, verify via signed manifest, install, and restart automatically with the **1-click in-app auto-updater**.

## Highlights (v0.2.4)
- **Local-First & Multi-Chapter Batch Queue:** Upload manga images, folders, or ZIP/CBZ chapters with automatic local workspace saving (`project.json`, `originals/`, `cleaned/`, `masks/`), chapter search & `All`/`Untranslated` filtering, and a **Multi-Chapter Batch Queue** supporting drag-and-drop ZIP/CBZ queuing, reorder (`↑`/`↓`), cover-page skipping, retry failed chapters, overall progress bar, and optional **Auto-Export** on completion.
- **Signed 1-Click In-App Auto-Updater:** Checks GitHub Releases automatically on Home and in the Editor, and downloads, verifies, installs, and restarts in one click.
- **Hybrid Local Vision + Cloud APIs + Local CLI Agents:**
  - **Local ONNX Pipeline:** High-recall English-tuned RapidOCR (`en_PP-OCRv3`, `1280px` detector limit & `0.42` threshold to catch tiny bubbles like `"IT..."`), vertical margin & two-column double-bubble splitting, automatic full bubble-interior expansion, dark/inverted speech bubble auto-styling, 3-mode Text Detection Scope (`Dialogue Only`, `Dialogue + Margins`, `All + SFX & Signs`), cover/page exclusion, 1–3× parallel page workers (configurable in the dedicated **Pipeline** settings tab), and DirectML GPU acceleration on Windows.
  - **Rolling Chapter Context:** Maintains a 5-page rolling scene & pronoun summary across `Translate All` so Burmese pronouns (`ငါ/မင်း`, `ကျွန်တော်/ခင်ဗျား`) and speaker register stay consistent chapter-wide.
  - **Cloud API Providers (BYOK):** Google Gemini, OpenAI, Anthropic Claude, OpenRouter, and Custom OpenAI-Compatible (Ollama / LM Studio) with native OS Keychain / Windows Credential Manager storage, API key show/hide toggle, and smart `429`/5xx/safety-fallback retries.
  - **Local CLI Agents (No API Key):** Reuse locally signed-in **Antigravity CLI (`agy`)**, **Codex CLI (`codex`)**, or **Claude Code (`claude`)** with visual context, automatic local crop OCR fallback for manually drawn boxes, model selection, and reasoning effort controls.
- **Burmese (Myanmar Unicode) Typesetting & Proofreading Studio:**
  - Bundled offline Myanmar fonts (`Noto Sans Myanmar`, `Padauk`, `Noto Serif Myanmar`), **dynamic per-line Myanmar glyph clearance & two-pass stroke-then-fill rendering** (prevents `ြ`/`ရ`/`ီ`/`ု`/`ူ`/`ှ` vertical collisions and outline slicing), 1-click Burmese Style Presets (`Dialogue`, `Shout`, `Narration`, `Whisper`, `Dark Bubble`, `SFX Halo`) with active preset highlighting, buffered `x/y/w/h` inputs, and 1-click **Split / Merge Boxes**.
  - Syllable-aware, **oval speech-bubble Burmese line wrapping** + 4-level **Bubble Fill (`Compact` / `Default` / `Large` / `Max Fill`)** auto-fit sizing (with live `Auto · XXpx` badge and fill-only Page/Chapter apply) with 1:1 WYSIWYG preview-to-export parity.
  - **Keep Character Names in English** toggle, **Shared Series Glossaries**, chapter-wide **Find & Replace (`Ctrl+H`)** with live chapter match count & `Prev`/`Next` cross-page stepping (`Enter`/`Shift+Enter`), compact click-to-edit OCR cards, QA issue flagging (`Issues Only` / `Next Issue`, auto-pinning selected clean bubbles & highlighting error boxes on canvas), and two-way canvas ↔ inspector scroll sync.
- **Desktop Studio Ergonomics, Manual Clean Up & Accessibility:**
  - Responsive toolbar (`1024px+`), collapsible sidebars + drag-resizable Inspector (`280–520px`, persisted), **Zen Canvas (`Ctrl + \`)**, 8-handle box resizing (`N/S/E/W` + corners) with window-tracked drags & `Esc` cancel, and zoom-friendly Split Compare handle.
  - Precision **Clean Up Brush & Rect** tool (`White`, `Match BG`, `Inpaint`, `Restore` / hold `Alt`) with dual-ring high-contrast brush cursor, **Re-Clean Box** (`R`), **Restore Art**, and 20-step coalesced Undo/Redo.
  - High-contrast **Dark Inkroom** & **Light Paper** themes (WCAG AA), stacked hover-pausable toasts, inline two-step confirmations before destructive deletes, modal focus trapping, smooth two-finger pinch-to-zoom, persistent zoom across pages, floating `?` Keyboard Shortcuts cheat sheet, and layout-independent shortcuts (English & Myanmar Unicode keyboards).
- **1-Click Export Presets & 5 Formats (Parallel Rendering + Saved Settings):**
  - **Presets:** `Telegram / Social` (1600px WebP ZIP), `Reader CBZ` (1800px JPG + `ComicInfo.xml`), `Full 4K Archive` (lossless PNG ZIP), `Webtoon Strip` (1200px auto-sliced JPG) — last-used preset, resolution, and folder are remembered automatically, with translated/skipped page counts, untranslated warning banner, progress bar, and pinned `Export Complete` banner.
  - **Formats:** PNG / JPG / WebP (page, folder, ZIP), CBZ (`ComicInfo.xml` with `LanguageISO=my`), margin-free PDF, Fixed-Layout EPUB 3, and Long Vertical Webtoon Strip.

## Keyboard Shortcuts
- **Navigation:** `PageDown`/`PageUp`, `Alt + ←/→`, or `←/→` (when no box selected)
- **Proofreading:** `Enter` (edit selected bubble / step next in Find & Replace), `Tab`/`Shift+Tab` (step bubbles), `Esc` (cancel drag/stroke, exit input, or deselect), `Ctrl + Enter` (mark reviewed & next page), `Ctrl + H` (Find & Replace with `Enter`/`Shift+Enter` match stepping)
- **View & Zoom:** `1`/`2`/`3`/`4` (Translated / Original / Cleaned / Split), `Hold O` or `0` (peek Original), `H` (hide/show box outlines), `F` or `Ctrl + 0` (Fit to screen), `Ctrl + \` (Toggle Zen Canvas), `+`/`-` or 2-finger pinch (Zoom), `Space + Drag` (Pan)
- **Tools & Actions:** `V` (Select), `A` (Add Box), `B` (Clean Up), `[`/`]` (brush size), `Hold Alt` (temporary Restore brush), `R` (Re-Clean Box), `Arrows`/`Shift+Arrows` (nudge selected box), `Ctrl + ]`/`[` (selected bubble font size ±2px), `Ctrl + Z`/`Ctrl + Y` (Undo/Redo), `Ctrl + T` (Translate page), `Ctrl + E` (Export), `?` (Shortcuts popup), `Delete` (delete box & restore art)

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
cargo test --manifest-path src-tauri/Cargo.toml
```
