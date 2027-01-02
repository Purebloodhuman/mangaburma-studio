# Mango Studio

**Multi-Language Both-Way Manga Translator & Typesetting Desktop Studio** built with **Tauri v2 (React 19 + TypeScript + Rust)** and a bundled local **Python FastAPI + ONNX Runtime** vision, cleaning, and export engine.

Translate **any-to-any (both ways)** across 5 languages with zero login:
**English (`EN`)** ⇄ **Burmese (`MY`)** ⇄ **Japanese (`JA`)** ⇄ **Chinese Simplified (`ZH-S`)** ⇄ **Chinese Traditional (`ZH-T`)**

## Download (Windows & macOS)
Grab a ready-to-run build from the [Releases](../../releases) page — no Python or Node.js installation required:
- **Windows Installer:** `Mango.Studio_0.3.2_x64-setup.exe`
- **Windows Portable (No Install):** `Mango-Studio-v0.3.2-windows-x64-portable.zip` (unzip & run)
- **macOS (Apple Silicon):** `Mango.Studio_0.3.2_aarch64.dmg`

> **Upgrading from legacy MangaBurma Studio (`v0.2.x`–`v0.3.0`)?** Download & run the `Mango.Studio` installer once — your existing chapters, glossaries, API keys, and settings migrate automatically on first launch (you can then uninstall the old MangaBurma Studio entry). All future Mango Studio releases update in 1 click inside the app, and releases stay hidden as drafts until all installers and `latest.json` finish building.

## Highlights (v0.3.2)
- **Faster Translation & Local Vision Pipeline:**
  - **Rolling Parallel Worker Pool & Smart CLI Batching:** Replaces fixed wave barriers with a rolling `Semaphore` queue (up to `4×` for local CLIs, `6×` for Cloud APIs), packs `2–3` clean pages per CLI call with a safe **26-bubble cap** (`Settings → Pipeline`), and trims redundant `auto` page-image attachments so clean pages stay fast text-only.
  - **2.4× Faster Local OCR & Cleaner Results:** Skips redundant full-bubble crop OCR after padding trims, uses fast rec-only strip OCR for recovered bubble edges, and adds early-exit for rotated vertical margin strips.
- **Upgraded Speech Bubble Detection:**
  - Prevents opposite-polarity banners and adjacent bubbles from merging, cleanly splits figure-8 touching double bubbles with fast half-line re-OCR, rescues oversize multi-bubble clusters instead of dropping them, and filters stray tiny noise symbols (`0`, `O`, `)`, `///`, single-letter fragments).
- **Windows File-Lock Resilience:**
  - Adds retrying `atomic_replace` (`WinError 5` / `WinError 32`) and locking across project/glossary/PNG/model saves so concurrent parallel workers never collide on Windows.
- **Both-Way Multi-Language Support (20 Language Pairs):**
  - Pick any **Source ⇄ Target** pair across **English**, **Burmese (Myanmar Unicode)**, **Japanese**, **Chinese (Simplified)**, and **Chinese (Traditional)** on Home, in the Editor toolbar, or as your global default in **Settings → Pipeline**.
  - **Built on an extensible language registry** designed so more languages (Korean, Thai, Spanish, etc.) can be added effortlessly in future releases.
- **Smart Multi-Script OCR & Vision Pipeline:**
  - **Local ONNX OCR:** Dedicated `en_PP-OCRv3` for English, bundled `ch_PP-OCRv4` for Chinese (Simplified & Traditional), downloadable **Japanese PP-OCRv3** model in Model Manager, and **automatic Vision OCR** for Burmese source pages (`MY → EN / JA / ZH`).
  - **Comic Text Detector & Cleaning:** Vertical margin & two-column double-bubble splitting, automatic full bubble-interior expansion, dark/inverted bubble auto-styling, 3-mode Text Detection Scope (`Dialogue Only`, `Dialogue + Margins`, `All + SFX & Signs`), cover/page exclusion, 1–3× parallel page workers, and DirectML GPU acceleration on Windows.
- **Language-Aware Translation, Context & Providers:**
  - **Tailored LLM Prompts:** Authentic localization rules for every target language (spoken/literary Burmese pronouns & particles, natural English comic dialogue, Japanese pronouns/敬語, strict Simplified vs Traditional Chinese script enforcement) + 5-page rolling chapter context.
  - **Cloud API Providers (BYOK):** Google Gemini, OpenAI, Anthropic Claude, OpenRouter, and Custom OpenAI-Compatible (Ollama / LM Studio) with OS Keychain / Windows Credential Manager storage, API key show/hide toggle, and smart `429`/5xx/safety-fallback retries.
  - **Local CLI Agents (No API Key):** Reuse locally signed-in **Antigravity CLI (`agy`)**, **Codex CLI (`codex`)**, or **Claude Code (`claude`)** with visual context, manual-box local OCR fallback, model selection, and reasoning effort controls.
- **Multi-Script Typesetting, Bubble Fill & Proofreading Studio:**
  - **4-Level Bubble Fill (`Compact` / `Default` / `Large` / `Max Fill`):** Independently scale each dialogue box up to the largest font size that fits (with live `Auto · XXpx` badge and fill-only Page/Chapter apply buttons) — keeping 1:1 preview-to-export parity.
  - **Language-Aware Wrapping & Fonts:** Syllable-safe Myanmar wrapping with dynamic glyph clearance & two-pass stroke-then-fill rendering (zero `ြ`/`ီ`/`ု`/`ူ`/`ှ` cut-offs), CJK kinsoku punctuation wrapping for Japanese & Chinese, balanced word wrapping for English, and per-language font pickers.
  - **Proofreading Tools:** **Keep Names Original** toggle, **Shared Series Glossaries**, chapter-wide **Find & Replace (`Ctrl+H`)** with live match count & `Prev`/`Next` stepping, language-aware QA script-leak detection (`Issues Only` / `Next Issue`), Quick Style Presets, buffered `x/y/w/h` inputs, and 1-click **Split / Merge Boxes**.
- **Local-First, Batch Queue & Signed Auto-Updater:**
  - Automatic local workspace saving (`project.json`, `originals/`, `cleaned/`, `masks/`), chapter search & `All`/`Untranslated` filtering, and a **Multi-Chapter Batch Queue** with drag-and-drop ZIP/CBZ queuing, reorder (`↑`/`↓`), cover skipping, retry failed chapters, and optional **Auto-Export**.
  - **Safe Windows Auto-Updates:** NSIS pre-install/pre-uninstall hooks, Win32 Job Object (`KILL_ON_JOB_CLOSE`), and graceful sidecar shutdown ensure background processes never lock `.dll` files during updates or uninstalls.
- **Desktop Studio Ergonomics & Accessibility:**
  - Responsive toolbar (`1024px+`), collapsible sidebars + drag-resizable Inspector (`280–520px`, persisted), **Zen Canvas (`Ctrl + \`)**, 8-handle box resizing with window-tracked drags & `Esc` cancel, dual-ring Clean Up brush cursor, 20-step Undo/Redo, Dark Inkroom & Light Paper themes (WCAG AA), stacked hover-pausable toasts, inline delete confirmations, modal focus trapping, and layout-independent shortcuts.
- **1-Click Export Presets & 5 Formats:**
  - **Presets:** `Telegram / Social`, `Reader CBZ`, `Full 4K Archive`, `Webtoon Strip` — remembers your last preset, resolution, and folder, with dynamic target-language suffixes (`_MM`, `_EN`, `_JA`, `_ZHS`, `_ZHT`).
  - **Formats:** PNG / JPG / WebP (page, folder, ZIP), CBZ (`ComicInfo.xml` with dynamic `LanguageISO`), margin-free PDF, Fixed-Layout EPUB 3 (dynamic `<dc:language>`), and Long Vertical Webtoon Strip.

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
