# Manga Translator (English → Burmese) — Project Plan (v1)

> **Status:** v1 Implemented & Verified (Frontend Vitest + Vite build, Python ML/Export pytest suite, and Tauri v2 Rust `cargo check` all passing).

---

## 1. Product Vision & v1 Scope

A fast, lightweight, cross-platform desktop application (**Windows & macOS**) that translates English manga chapters into natural **Burmese (Myanmar Unicode)**, lets users interactively review and refine both translations and typesetting directly on the page, and exports clean final manga files in all major reading formats.

### End-to-End Flow

```
Upload Manga Pages / Folder / ZIP / CBZ
        │
        ▼
Click "Translate" (Page or Full Chapter)
        │
        ├──► 1. Local ONNX Bubble/Text Detection + Masking
        ├──► 2. Local ONNX English OCR (+ optional Vision-LLM fallback)
        ├──► 3. Local Bubble Cleaning / ONNX LaMa Inpainting (non-destructive)
        └──► 4. English → Burmese Translation (Cloud LLM API or Local CLI: Codex / Claude Code / AGY)
        │
        ▼
Interactive Review & Typesetting Studio
  • Edit Burmese text side-by-side with original English
  • Drag, resize, add, or delete text boxes (deleting restores original art)
  • Adjust Burmese font, size, alignment, color, outline & auto-fit with live preview
        │
        ▼
Render Final Translated Images & Export
  • PNG / JPG / WebP (single page, folder, or ZIP)
  • CBZ (Comic Book Archive + ComicInfo.xml)
  • PDF (exact page aspect ratio, no forced margins)
  • EPUB 3 (Fixed-Layout Manga/Comic format)
  • Long Vertical Strip (Webtoon-style stitched image + optional auto-slice)
```

### In Scope for v1
- **Language pair:** English → Burmese (standard **Myanmar Unicode**).
- **Text targets:** Speech bubbles, narration boxes, and clean floating captions.
- **Desktop app:** Tauri v2 (React + TypeScript + Rust) with a local Python ONNX ML sidecar.
- **No login / local-first:** Instant workflow with local project auto-save and secure local OS keychain storage for API keys (BYOK).
- **Translation backends (two modes, with per-provider Model & Reasoning Speed/Effort controls):**
  - **Cloud API Providers (BYOK):** Google Gemini, OpenAI, Anthropic Claude, and OpenRouter / custom OpenAI-compatible endpoints.
  - **Local CLI Agents (No API Key — uses existing local CLI login):** OpenAI **Codex CLI** (`codex`), Anthropic **Claude Code** (`claude`), and Google **Antigravity CLI** (`agy`) run in isolated headless mode.
  - **Quick Model & Reasoning Speed Switcher:** Pick any preset, discovered, or custom model and dial reasoning effort (`Off/Fastest` → `Low` → `Medium` → `High` → `XHigh/Max`) directly from Settings or the top Translate bar.
- **Interactive review studio:** Side-by-side text review, box manipulation (move/resize/add/delete), Burmese font/size/style controls, original-vs-translated compare view, Undo/Redo.
- **All 5 export formats:** PNG/JPG/WebP (+ ZIP), CBZ, PDF, EPUB 3, and Long Vertical Strip.

### Explicitly Deferred to v2+
- Complex stylized sound effects (SFX) drawn directly over detailed artwork (curved/perspective warping + manual brush inpainting).
- Additional source languages (Japanese/Korean raw manga OCR & vertical text detection).
- User accounts, cloud sync, or hosted proxy billing.
- Full Photoshop-style manual clone/brush inpainting tools.

---

## 2. System Architecture

The app uses a clean 3-layer local architecture designed for small shell footprint, low idle memory, and smooth cross-platform hardware acceleration.

```
┌────────────────────────────────────────────────────────────────────┐
│                    Tauri v2 Desktop Application                    │
│                                                                    │
│  ┌──────────────────────────────────────────────────────────────┐  │
│  │  Frontend UI (React + TypeScript + Vite + Tailwind CSS)      │  │
│  │  • Project / Chapter Manager & Drag-and-Drop Uploader        │  │
│  │  • Interactive Typesetting Canvas + Burmese Text Renderer    │  │
│  │  • Side-by-Side Translation Editor & Glossary Panel          │  │
│  │  • Settings (BYOK Providers, Model Manager, Export Dialog)   │  │
│  └───────────────────────────┬──────────────────────────────────┘  │
│                              │ Tauri IPC (invoke / events)         │
│  ┌───────────────────────────▼──────────────────────────────────┐  │
│  │  Rust Core (src-tauri)                                       │  │
│  │  • Native file dialogs, folder watching & local FS I/O       │  │
│  │  • OS Keychain API key storage (Windows CredMgr / Keychain)  │  │
│  │  • Python Sidecar lifecycle (spawn, healthcheck, auth token) │  │
│  │  • Project auto-save persistence & crash-safe writes         │  │
│  └───────────────────────────┬──────────────────────────────────┘  │
└──────────────────────────────┼─────────────────────────────────────┘
                               │ Localhost HTTP + SSE (127.0.0.1:<port>)
                               │ Bearer token (ephemeral per launch)
┌──────────────────────────────▼─────────────────────────────────────┐
│           Local Python ML & Export Engine (FastAPI + ONNX)         │
│                                                                    │
│  ┌──────────────────────┐  ┌───────────────────┐  ┌─────────────┐  │
│  │ Local ONNX Pipeline  │  │ LLM Translators   │  │ Export Eng. │  │
│  │ • Detector (ONNX)    │  │ Cloud APIs (BYOK) │  │ • PNG/JPG/  │  │
│  │ • RapidOCR (ONNX)    │  │  Gemini / OpenAI  │  │   WebP/ZIP  │  │
│  │ • Cleaning + LaMa    │  │  Claude / OpenRtr │  │ • CBZ       │  │
│  │   Inpainter (ONNX)   │  │ Local CLI Agents  │  │ • PDF       │  │
│  │ (Modular interface   │  │  codex / claude / │  │ • EPUB 3    │  │
│  │  for future PyTorch) │  │  agy (headless)   │  │ • LongStrip │  │
│  └──────────────────────┘  └───────────────────┘  └─────────────┘  │
└────────────────────────────────────────────────────────────────────┘
```

### Security & Privacy Design
- **API Keys & CLI Auth:** Cloud API keys are stored exclusively in the native OS credential store via Rust (`keyring` crate — Windows Credential Manager / macOS Keychain) and never saved in project files. Local CLI providers (`codex`, `claude`, `agy`) reuse the user's own authenticated CLI session directly — the app never reads or touches their OAuth/session credential files.
- **Local CLI Subprocess Isolation:** Every local CLI call runs inside an empty temporary scratch directory (`cwd`) with read-only / non-interactive / no-tool flags and strict timeouts, ensuring CLIs cannot scan the user's workspace, edit files, or hang on interactive permission prompts.
- **Local Sidecar Isolation:** Python engine binds strictly to `127.0.0.1` on an OS-assigned free port and requires a random per-session `X-Local-Token` header generated by Rust on startup.
- **Offline Privacy:** Manga images stay on the user's disk during detection, OCR, and inpainting. Only extracted English text (or optional cropped bubble snippets when Vision-LLM fallback is enabled) is sent to the user's chosen translator backend.

---

## 3. Local ML & Translation Pipeline

### Modular Backend Interfaces
All ML stages live behind abstract Python interfaces (`BaseDetector`, `BaseOCR`, `BaseInpainter`) so v1 ships cleanly with **ONNX Runtime**, while allowing an optional **PyTorch** backend or newer models to be plugged in later without touching the API or UI.

### Hardware Acceleration (ONNX Runtime)
Auto-detected on startup (with a Settings toggle to force CPU if needed):
- **Windows:** `DmlExecutionProvider` (`onnxruntime-directml`, works on NVIDIA, AMD, and Intel GPUs) → fallback to `CPUExecutionProvider` (optional `CUDAExecutionProvider` support).
- **macOS:** `CoreMLExecutionProvider` (Apple Silicon & Intel) → fallback to `CPUExecutionProvider`.

### Stage 1 — Bubble/Text Detection & Masking
- **Model:** `comic-text-detector` (ONNX) — outputs both **text block bounding boxes/polygons** and a **pixel-accurate text segmentation mask**.
- **Scope Filtering (v1):** Prioritize speech bubbles, narration boxes, and clean floating text. Filter out likely artwork SFX via mask heuristics (extreme aspect/rotation or high background edge variance outside speech bubbles) while allowing the user to manually add/remove any region in the editor.
- **Reading Order Sorting:** Configurable per project/page:
  - **Manga (Right-to-Left, top-to-bottom)** — default.
  - **Comic / Webtoon (Left-to-Right, top-to-bottom)**.
  - Panel/column-aware grouping so dialogue is sent to the LLM in true conversational sequence.

### Stage 2 — English OCR (+ Vision-LLM Fallback)
- **Primary (Local, Free, Fast):** `RapidOCR` (ONNX PaddleOCR English detection/recognition) run on each detected text region crop.
- **Smart Normalization:** Join multi-line English bubble text cleanly (fixing broken hyphenations, all-caps manga lettering normalization while preserving emphasis).
- **Optional Vision-LLM Fallback:**
  - Automatically flags low-confidence OCR boxes (e.g., confidence `< 0.70`, empty text, or unusual stylized comic fonts).
  - User setting: *Off* / *Auto on low confidence* / *Manual per bubble* — sends only the cropped bubble image to a vision-capable provider (Gemini/OpenAI/Claude) to read and translate accurately.

### Stage 3 — Non-Destructive Cleaning & Inpainting
To keep editing instant and lossless, every page maintains **3 non-destructive layers**:
1. `original` — untouched source image.
2. `cleaned` — base image with detected text cleanly removed (plus per-region masks stored locally).
3. `regions[]` — editable vector/text JSON layer rendered live on top.

**Two-tier cleaning strategy (fast + sharp):**
1. **Fast Path (Uniform Bubbles — ~80% of manga bubbles):** Analyze ring pixels immediately around the text mask. If variance is low (solid white, off-white, black, or uniform gray speech bubble), dilate the text mask slightly and fill with the sampled background tone (or OpenCV Telea) in `< 10ms`.
2. **ONNX LaMa Inpainting (Gradients, Screentones, Border Overlaps, Floating Text):** Crop a padded region around the bubble/text box, resize the crop to LaMa's optimal 512×512 input, run `lama_fp32.onnx`, blend softly back into the original full-resolution canvas using the feathered text mask. This keeps the rest of the high-res manga artwork 100% untouched.
3. **False-Positive Recovery:** If the user deletes an unwanted detected box in the Review Studio, the app composites pixels back from `original` inside that region's mask — cleanly restoring original artwork without re-running AI.
4. **Manual Box Creation:** If the user draws a new box over missed text, they can click *Clean Region* (auto-fill or LaMa crop inpaint) and type or translate text into it.

### Stage 4 — Context-Aware English → Burmese Translation (Cloud API + Local CLI)
All translation providers implement one shared `BaseTranslator` interface, letting users switch seamlessly between **Cloud API (BYOK)** and **Local CLI Agents** in Settings.

#### A. Cloud API Providers (BYOK)
- **Google Gemini:** Model picker (e.g., `gemini-2.5-flash`, `gemini-2.5-pro`, or live fetched/custom ID) + `thinkingConfig` (`thinkingLevel` / `thinkingBudget` mapped to `off`/`low`/`medium`/`high`).
- **OpenAI:** Model picker (e.g., `gpt-4o-mini`, `gpt-4.1`, reasoning models, or live fetched/custom ID) + `reasoning_effort` (`minimal`/`low`/`medium`/`high`/`xhigh`, omitted automatically on non-reasoning models).
- **Anthropic Claude:** Model picker (e.g., Haiku / Sonnet / Opus or custom ID) + `effort` / extended thinking control (`off`/`low`/`medium`/`high`/`max`).
- **OpenRouter / Custom OpenAI-Compatible Endpoint:** Live/custom model ID + optional `reasoning.effort` toggle (supports any hosted model or local Ollama/LM Studio server).

#### B. Local CLI Agent Providers (No API Key — Uses Local CLI Sign-In)
Ideal for users who already have active subscriptions and signed-in CLIs installed locally:
- **OpenAI Codex CLI (`codex`):** Runs non-interactively via `codex exec` with `-m <model>`, `-c model_reasoning_effort="<level>"` (`low`/`medium`/`high`/`xhigh`), read-only sandbox (`-s read-only`), non-interactive approval (`-a never`), `--output-schema <schema.json>`, and `-o <out.json>` (or `--json`), piping the UTF-8 translation payload via `stdin` (`-`).
- **Anthropic Claude Code (`claude`):** Runs headlessly via `claude -p` (`--print`) with `--model <model>` (`haiku`/`sonnet`/`opus`/custom ID), `--effort <level>` (`low`/`medium`/`high`/`xhigh`/`max`), `--bare` (skips unrelated project hooks/skills/`CLAUDE.md` for fast clean startup), `--permission-mode dontAsk`, `--max-turns 1`, `--output-format json`, and `--json-schema`, reading the UTF-8 prompt from `stdin`.
- **Google Antigravity CLI (`agy`):** Runs headlessly via `agy -p` (`--print`) with `--model <model>` (discoverable live via `agy models` + custom input), `--effort <level>` (`low`/`medium`/`high`/`xhigh`/`max`), `--output-format json`, `--json-schema <schema.json>`, `--disable-slash-commands`, and `--print-timeout`, piping the UTF-8 prompt via `stdin` and separating clean JSON on `stdout` from diagnostics on `stderr`.

**Unified Model & Reasoning Speed Controls:**
- **Speed-vs-Quality Presets:** Expose one consistent Reasoning Speed control in the UI — `Default` / `Fastest (Off/Minimal)` / `Fast (Low)` / `Balanced (Medium)` / `Deep (High)` / `Max (XHigh/Max)` — so users can run fast/cheap translations on action chapters (`Low`/`Minimal`) or deeper nuance on dialogue-heavy chapters (`Medium`/`High`) and even re-translate tricky individual bubbles at higher effort.
- **Model Discovery + Custom ID:** Each provider shows curated model presets, a **Refresh Models** action where supported (`agy models`, provider `/models` endpoints), and a custom model text field so newly released models work immediately without an app update.
- **Graceful Capability Clamping:** If a selected model does not support a specific effort tier (e.g., `xhigh` on a fast/non-reasoning model), the adapter automatically clamps to the nearest supported level or omits the reasoning flag and notes it cleanly in UI hints.

**Local CLI Engineering Details:**
- **Auto-Discovery & Custom Path:** Auto-detects `codex`, `claude`, and `agy` on `PATH` (including Windows `.cmd`/`.exe` shims) with an optional manual path override and a **Test Connection** health check that detects whether the binary is installed and signed in.
- **UTF-8 Stdin / Temp-File Transport:** Always passes prompts and Burmese glossaries over UTF-8 `stdin` (and schema files via temp path) — never as raw shell argument strings — preventing Windows 8KB command-line limits and Unicode escaping corruption.
- **Smart Batching & Concurrency:** Because CLI invocations carry ~2–6s process startup overhead, batch 1–3 consecutive pages per CLI call (configurable) and cap parallel CLI processes (default `1`–`2`) with full child-process-tree cancellation when the user clicks **Cancel**.

#### C. Shared Manga Translation Quality Layer
- **Page-Level Context Batching:** Send all text regions of a page together in reading order (plus a brief rolling summary of the previous 1–2 pages and optional **Character/Term Glossary**) instead of translating isolated lines. This dramatically improves Burmese pronouns (ငါ/မင်း/ခင်ဗျား/ကျွန်တော်/နင်), politeness levels, and narrative continuity.
- **Manga Register & Brevity Prompting:**
  - Instruct the model to distinguish **spoken dialogue** (natural colloquial Burmese — စကားပြော) from **narration / system boxes** (literary/crisp Burmese — စာအရေးအသား).
  - Keep translations concise enough to fit cleanly inside manga speech bubbles.
- **Strict Structured Output:** Enforce JSON schema keyed by `region_id` (`[{ id, burmese, tone, confidence }]`), with resilient parser fallback (handling CLI wrapper envelopes such as `.structured_output` / `.result` / raw JSON extraction), automatic retry/repair on malformed JSON, and exponential backoff for rate limits.
- **Myanmar Unicode Normalization:** Validate and normalize returned text to clean standard Myanmar Unicode (no Zawgyi corruption).

---

## 4. Burmese (Myanmar Unicode) Typography & Cross-OS Rendering

Burmese is a complex script (stacked subjoined consonants `္`, medial forms `ြ` `ွ` `ှ`, pre-base vowels `ေ`, and no spaces between every word). Handling it cleanly—especially inside Tauri v2 where Windows uses **WebView2** and macOS uses **WKWebView**—is a core technical focus of v1.

### Key Engineering Decisions
1. **Bundled Open-Source Myanmar Unicode Fonts:** Ship curated `.ttf`/`.woff2` fonts directly inside the app so typography never breaks or falls back to ugly system defaults:
   - *Noto Sans Myanmar* (clean, highly legible default)
   - *Padauk* (SIL, wide Myanmar Unicode coverage, great for small bubble text)
   - *Pyidaungsu* (official standard Myanmar proportions)
   - *Optional display/bold comic-friendly Myanmar Unicode font* (verified for full stacked-consonant OpenType `GPOS`/`GSUB` support)
   - Also allow users to load custom local `.ttf`/`.otf` Myanmar fonts.
2. **Syllable-Aware Line Breaking:** Standard CSS/Canvas word-wrapping only breaks on spaces, causing long Burmese sentences to overflow bubbles or break mid-syllable (detaching vowel signs!). We will implement a dedicated **Burmese Line Wrapper**:
   - Primary segmentation via `Intl.Segmenter('my', { granularity: 'word' })` + grapheme clustering (`granularity: 'grapheme'`).
   - Verified regex-based Myanmar syllable boundary fallback (splitting cleanly before consonant clusters, never separating combining marks, virama stacks `္`, asat `်`, or vowel signs).
   - **Balanced line-wrap algorithm** (minimizes jagged line lengths so text fits naturally inside oval speech bubbles!).
3. **Auto-Fit Font Sizing & Vertical Centering:**
   - Binary search optimal font size to fit within the bubble's safe inner padding rectangle (with configurable min/max size bounds).
   - Calibrate vertical centering using `CanvasTextMetrics` (`actualBoundingBoxAscent` & `actualBoundingBoxDescent`) with generous Myanmar line-height defaults (`1.35`–`1.55`) to prevent clipping of tall stacked glyphs or low `ြ` / `ု` descenders.
4. **100% Preview-to-Export Parity (WYSIWYG):**
   - Both the interactive Review Canvas and the full-resolution Export Renderer use the **exact same TypeScript layout & Canvas rendering module** with the same bundled fonts (`await document.fonts.ready`).
   - What the user sees and aligns in the editor is guaranteed to match the exported PNG/PDF/CBZ/EPUB pixel-for-pixel on their machine.
   - Cross-OS QA checklist: explicitly test Myanmar font metrics, stroke outlines, and vertical bubble alignment on both Windows WebView2 and macOS WKWebView.

---

## 5. Interactive Review & Typesetting Studio (UX)

### Main Workspace Layout
1. **Top Toolbar:** Project title, Add Pages, **Quick Provider / Model / Reasoning Speed switcher**, **Translate Page / Translate All** (with live progress bar & cancel), Reading Direction toggle (`RTL` / `LTR`), **Compare View** (`Translated` / `Original` / `Cleaned` / Split Slider), Undo/Redo, Settings, **Export**.
2. **Left Sidebar — Chapter Pages Strip:**
   - Draggable page thumbnails (reorder pages, delete/add pages, natural filename sorting like `page_2` before `page_10`).
   - Per-page status indicator: `Unprocessed` / `Translating` / `Ready for Review` / `Reviewed ✓`.
3. **Center Stage — Interactive Canvas:**
   - Smooth zoom (`Ctrl+Wheel`, fit-to-width, fit-to-screen, 100%) and pan (`Space+Drag` or middle-click).
   - Live full-quality rendering of `cleaned` base image + interactive Burmese text boxes overlaid in real time.
   - Direct box manipulation: click to select, drag to move, corner/edge handles to resize, double-click to edit text inline, draw new box tool, delete box button (automatically restores original pixels).
   - Quick hold-key (`O`) to peek at the original English page underneath.
4. **Right Panel — Side-by-Side Translation & Styling Inspector:**
   - **Translation List Tab:** Scrollable cards matching box numbers (`#1`, `#2`, ...) showing original English OCR (editable in case OCR misread a word!) directly above the editable Burmese translation box, with **Re-translate this bubble** and **Vision-OCR this bubble** buttons. Clicking a card pans/focuses that bubble on the canvas (and vice versa).
   - **Typography & Style Tab:** Per-bubble or "Apply to all bubbles on page / chapter":
     - Myanmar Font selector, Font Size + **Auto-Fit**, Line Height, Alignment (center/left/right)
     - Text Color, Outline/Stroke Color & Width (essential for text over dark/gray backgrounds), optional Bubble Fill override & Padding
   - **Glossary & Prompt Tab:** Character names, custom terms (e.g., `Sensei → ဆရာ`, attack names, honorific rules), and tone preset (`Colloquial Manga`, `Formal`, `Casual/Action`).

### Local Project Auto-Save (No Login)
- Every project saves automatically to a clean local workspace directory (default under OS AppData, or user-chosen folder):
  ```
  <project_dir>/
  ├── project.json       # Pages order, regions[], English OCR, Burmese edits, styles, glossary
  ├── originals/         # Immutable source images
  ├── cleaned/           # Cached cleaned base images
  └── masks/             # Per-region masks (enables instant false-positive restoration)
  ```
- Recent Projects list on launch lets users reopen and continue editing chapters anytime.

---

## 6. Multi-Format Export Suite

When exporting, the frontend renders each full-resolution composited page using the exact WYSIWYG Burmese renderer (chunked page-by-page to keep RAM usage low on 50+ page chapters) and streams images to the local export engine for final packaging.

| Format | Details & Options |
| :--- | :--- |
| **PNG / JPG / WebP** | Export single current page, all pages to a folder, or bundled as a **ZIP** archive. Configurable quality slider (JPG/WebP) and optional max-width resize. |
| **CBZ** | Standard Comic Book ZIP archive with zero-padded sequential filenames (`001.png`, `002.png`...) plus optional `ComicInfo.xml` metadata (Title, Chapter, Language `my`, Manga reading direction `YesAndRightToLeft` / `No`). |
| **PDF** | Multi-page chapter PDF generated with `img2pdf` / lossless image embedding where every PDF page matches its manga image's exact dimensions and aspect ratio (zero white margins). Optional compression quality. |
| **EPUB 3 (Fixed-Layout)** | Valid EPUB 3.0 fixed-layout comic package (`rendition:layout="pre-paginated"`, `page-progression-direction="rtl"` or `"ltr"`, cover image, spine, navigation XHTML) tested for Apple Books, Kobo, Calibre, and Thorium Reader. |
| **Long Vertical Strip** | Stitches chapter pages vertically into a Webtoon-style image. Options: target width normalization (match widest/narrowest/custom px), configurable gap color & height between pages, and **Auto-Slice** mode (automatically splits tall strips into safe height chunks like `1280px` / `4000px` / `16000px` so WebP/PNG dimension limits and reader apps never choke). |

---

## 7. Proposed Repository Structure

```
manga_translator/
├── plan.md
├── package.json
├── vite.config.ts
├── tsconfig.json
├── index.html
├── assets/
│   └── fonts/                   # Bundled open-source Myanmar Unicode fonts (.ttf/.woff2)
├── src/                         # React + TypeScript Frontend
│   ├── main.tsx
│   ├── App.tsx
│   ├── types/                   # Project, Page, TextRegion, Style, Provider, Export types
│   ├── stores/                  # Zustand state store (project, selection, undo/redo, jobs)
│   ├── services/                # Tauri IPC wrappers + Python sidecar API/SSE client
│   ├── lib/
│   │   ├── myanmar/             # Syllable segmentation, line wrapper, Unicode normalization
│   │   └── renderer/            # WYSIWYG Canvas compositing & auto-fit engine
│   └── components/
│       ├── layout/              # Top toolbar, split panes, status bar
│       ├── upload/              # Drag-and-drop importer (images, folders, ZIP/CBZ)
│       ├── canvas/              # Interactive zoom/pan editor, draggable boxes, compare view
│       ├── editor/              # Side-by-side translation cards, style inspector, glossary
│       ├── export/              # Multi-format export modal & progress tracker
│       └── settings/            # BYOK API keys, provider selector, ONNX Model Manager
├── src-tauri/                   # Tauri v2 Rust Core
│   ├── Cargo.toml
│   ├── tauri.conf.json
│   └── src/
│       ├── main.rs
│       ├── lib.rs
│       ├── sidecar.rs           # Python process launch, port/token handshake, shutdown
│       ├── keychain.rs          # OS secure storage for BYOK API keys
│       └── project_fs.rs        # Local project folders, atomic project.json writes, archive unpack
└── ml-engine/                   # Local Python FastAPI + ONNX Sidecar
    ├── pyproject.toml
    ├── main.py                  # FastAPI app, auth middleware, SSE progress streams
    ├── core/
    │   ├── interfaces.py        # Abstract Detector / OCR / Inpainter interfaces
    │   ├── onnx_runtime.py      # DirectML / CoreML / CUDA / CPU provider detection
    │   └── model_manager.py     # First-run ONNX model download + SHA-256 verification
    ├── pipeline/
    │   ├── detector.py          # comic-text-detector ONNX + mask extraction + reading order
    │   ├── ocr.py               # RapidOCR ONNX + text cleanup + confidence scoring
    │   ├── inpainter.py         # Uniform bubble fast-fill + ONNX LaMa crop inpainting
    │   └── orchestrator.py      # Full page/chapter pipeline with cancellation & SSE events
    ├── llm/
    │   ├── base.py              # Unified translator interface + manga Burmese prompt & schema builder
    │   ├── gemini.py
    │   ├── openai_compat.py     # Handles OpenAI, OpenRouter, and custom endpoints
    │   ├── claude.py
    │   ├── cli_runner.py        # Safe UTF-8 subprocess runner, scratch cwd, timeout & tree-kill
    │   ├── cli_codex.py         # Local OpenAI Codex CLI (`codex exec`) adapter
    │   ├── cli_claude.py        # Local Claude Code CLI (`claude -p`) adapter
    │   └── cli_agy.py           # Local Antigravity CLI (`agy -p`) adapter
    └── exporter/
        ├── images_zip.py        # PNG/JPG/WebP folder & ZIP export
        ├── cbz.py               # CBZ + ComicInfo.xml
        ├── pdf.py               # Exact-aspect-ratio PDF
        ├── epub.py              # Fixed-layout EPUB 3
        └── vertical_strip.py    # Webtoon stitcher + smart auto-slicer
```

---

## 8. Phased Implementation Plan

### Phase 0 — Environment & Project Scaffolding
- Verify local prerequisites (Node.js, Rust/Cargo, MSVC Build Tools on Windows, Python 3.11+, WebView2).
- Initialize Tauri v2 + React + TypeScript + Vite + Tailwind app and Python `ml-engine` FastAPI service.
- Implement Rust → Python sidecar startup, ephemeral port/token handshake, health check, and graceful shutdown.
- **Checkpoint:** App opens cleanly, starts Python sidecar automatically, and displays detected hardware backend (DirectML / CoreML / CPU).

### Phase 1 — Upload, Project Persistence & Model Manager
- Drag-and-drop & file dialog import for images (`PNG`/`JPG`/`WebP`), folders, `ZIP`, and `CBZ` with natural page sorting.
- Local project creation, recent projects screen, and atomic auto-save (`project.json` + `originals/`).
- First-run **Model Manager** UI to download and checksum-verify ONNX models (`comic-text-detector`, `RapidOCR`, `LaMa`) into AppData with progress indicator.
- **Checkpoint:** User can import a multi-page manga chapter, reopen it after restarting the app, and download/verify ML models in one click.

### Phase 2 — Local ONNX Vision Pipeline (Detect → OCR → Clean)
- Implement `comic-text-detector` ONNX wrapper + reading-order sorting (RTL/LTR).
- Implement `RapidOCR` English extraction + confidence scoring.
- Implement non-destructive 2-tier cleaning (fast uniform bubble fill + ONNX LaMa per-bubble crops) saving `cleaned/` images and per-region `masks/`.
- Stream real-time step progress to the UI via SSE with per-job cancel support.
- **Checkpoint:** Upload real English manga pages → accurately detect speech bubbles, extract clean English dialogue in reading order, and produce crisp cleaned pages without blurring surrounding art.

### Phase 3 — Translation Backends (Cloud API BYOK + Local CLIs) & Settings
- Implement OS Keychain storage in Rust (`keyring`) + Settings UI & Top Toolbar quick switcher with two clear sections:
  - **Cloud APIs (BYOK):** Gemini, OpenAI, Claude, and OpenRouter/Custom endpoints (with live/custom model selector, Reasoning Speed/Effort selector, and "Test Connection").
  - **Local CLI Agents:** Auto-discovery, status badges, optional custom binary path, model picker (including `agy models` discovery + custom ID), Reasoning Speed/Effort selector (`-c model_reasoning_effort`, `--effort`), and "Test Connection" for **Codex CLI (`codex`)**, **Claude Code (`claude`)**, and **Antigravity CLI (`agy`)**.
- Build `cli_runner.py` (isolated scratch `cwd`, UTF-8 `stdin`, Windows `.cmd`/`.exe` shim resolution, process-tree cancellation) and the three CLI adapters (`cli_codex.py`, `cli_claude.py`, `cli_agy.py`), including capability clamping for unsupported effort levels.
- Build the shared manga-aware English → Burmese batch translator (page context, rolling previous-page summary, glossary support, tone selector, strict JSON schema parsing, Myanmar Unicode validation).
- Add optional Vision-LLM fallback for low-confidence/stylized OCR crops (via vision-capable Cloud APIs, with optional local CLI image support where the CLI allows it).
- **Checkpoint:** Clicking **Translate** works cleanly with either a Cloud API key OR a signed-in local `codex`, `claude`, or `agy` CLI—producing natural, context-consistent Burmese dialogue with live progress and graceful error handling.

### Phase 4 — Burmese Typography Engine & Interactive Review Studio
- Bundle open-source Myanmar Unicode fonts and build the Burmese syllable-aware balanced line wrapper + auto-fit sizing + `TextMetrics` vertical centering module.
- Build the Interactive Canvas (zoom/pan, live text overlay, drag/resize/add/delete boxes, false-positive original pixel restore, `Original / Cleaned / Translated` compare mode).
- Build the Side-by-Side Translation List, Style Inspector (per-bubble & batch apply), Glossary editor, and Undo/Redo history.
- **Checkpoint:** Smooth end-to-end editing of translated Burmese manga pages with zero broken Myanmar glyphs or mid-syllable wraps.

### Phase 5 — Full Multi-Format Export Suite
- Build the chunked full-resolution WYSIWYG page renderer (identical output to canvas preview).
- Implement all 5 exporters in `ml-engine/exporter`:
  1. PNG / JPG / WebP (individual, folder, ZIP)
  2. CBZ (+ `ComicInfo.xml`)
  3. PDF (exact page dimensions)
  4. EPUB 3 Fixed-Layout (RTL/LTR manga support)
  5. Long Vertical Strip (width normalization, gap control, height auto-slicer)
- **Checkpoint:** Export a translated multi-page chapter in all 5 formats and verify readability in standard viewers (Windows Photos, CDisplayEx/YACReader for CBZ, PDF viewer, Calibre/Apple Books for EPUB, image viewer for Webtoon strip).

### Phase 6 — Polish, Packaging & Cross-Platform QA
- Keyboard shortcuts, batch chapter queue polish, error recovery, memory profiling on 40–60 page chapters.
- Package Python sidecar cleanly for distribution (PyInstaller / standalone Python bundle) and configure Tauri v2 Windows (`.msi`/`.exe`) and macOS (`.dmg`) installers.
- Verify Myanmar font rendering & export parity across Windows WebView2 and macOS WKWebView.

---

## 9. Key Risks & Mitigations

| Risk | Mitigation |
| :--- | :--- |
| **Broken Burmese line-wrapping or clipped stacked glyphs** | Bundle vetted Myanmar Unicode fonts, wrap strictly on syllable/word boundaries (`Intl.Segmenter('my')` + Myanmar syllable regex), enforce generous line-height (`1.35`–`1.55`), and use `actualBoundingBox` metrics for vertical centering. |
| **WebView rendering differences (Windows vs. macOS)** | Use bundled fonts exclusively, run automated visual test snapshots on sample Burmese stacked-consonant bubbles, and guarantee same-machine 1:1 parity by using one shared renderer for both preview and export. |
| **False-positive detections erasing manga artwork** | Keep `original`, `cleaned`, and per-region `masks` non-destructively; deleting a box immediately restores original pixels in that region. |
| **LLM safety refusals on action/battle manga dialogue** | Clearly frame system prompt as fictional comic translation; multi-provider BYOK + local CLIs let users switch backends instantly, and failed bubbles fall back to per-bubble retry or manual editing without losing the rest of the page. |
| **Local CLI quirks (Windows Unicode/arg limits, startup latency, flag drift, expired login)** | Always pass prompts via UTF-8 `stdin` (never shell args), resolve Windows `.cmd`/`.exe` shims safely, run in an empty scratch `cwd` with no-tool/read-only flags, batch 1–3 pages per call to amortize startup time, validate flags against installed CLI versions, and show clear re-login prompts if headless auth fails. |
| **High RAM usage on large chapters (50+ high-res pages)** | Lazy-load thumbnails & canvas images, evict off-screen image bitmaps, and stream exported pages sequentially one-by-one rather than holding all rendered canvases in memory at once. |
| **First-run ONNX model downloads & Windows Rust/Python setup** | Keep installer lightweight by downloading verified ONNX models on first launch with resume + SHA-256 checks; document clear dev setup scripts for Windows/Mac. |

---

## 10. Local Development Prerequisites

Before starting **Phase 0**, your dev machine will need:
- **Node.js** (v20+ LTS) & `npm` / `pnpm`
- **Rust & Cargo** (`rustup`) + **Visual Studio C++ Build Tools** (required on Windows for Tauri v2)
- **Python** (3.11 or 3.12 recommended for widest `onnxruntime-directml` wheel compatibility)
- At least one Cloud LLM API key (Gemini, OpenAI, Claude, or OpenRouter) **or** a locally installed & signed-in CLI (`codex`, `claude`, or `agy`) for testing Phase 3+
