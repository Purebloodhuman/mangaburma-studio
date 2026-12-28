# Mango Studio — Design System Master File

> **Source of truth:** Mirrors the live CSS variables and layered components in [`src/index.css`](../../src/index.css).
> **Product:** Multi-Language Both-Way Manga Translator & Typesetting Desktop Studio (**English · Burmese · Japanese · Chinese Simplified · Chinese Traditional**, Tauri v2 + React 19 + FastAPI/ONNX).
> **Design Dials:** Motion 4/10 (Crisp studio transitions, `prefers-reduced-motion` honored) | Density 8/10 (Dense studio workspace, collapsible/resizable sidebars).

---

## Color Tokens

### Dark Inkroom (`:root`, `[data-theme="dark"]`)

| Role | Value | CSS Variable |
| --- | --- | --- |
| Background | `#000000` | `--color-background` |
| Panel | `#0c0c0c` | `--color-panel` |
| Card | `#121215` | `--color-card` |
| Primary Surface | `#18181b` | `--color-primary` |
| Secondary Surface | `#27272a` | `--color-secondary` |
| Foreground | `#fafafa` | `--color-foreground` |
| Muted Foreground | `#94a3b8` | `--color-muted-foreground` |
| Border / Strong | `#27272a` / `#3f3f46` | `--color-border` / `--color-border-strong` |
| Accent CTA / On Accent | `#f8fafc` / `#0f172a` | `--color-accent` / `--color-on-accent` |
| Brand Focus (Amber) | `#f59e0b` | `--color-brand` |
| Brand Text / On Brand | `#fcd34d` / `#09090b` | `--color-brand-text` / `--color-on-brand` |
| Success / Info / Warning / Danger | `#34d399` / `#38bdf8` / `#fcd34d` / `#f87171` | `--color-{status}-text` |
| Modal Scrim | `rgba(0, 0, 0, 0.72)` | `--color-scrim` |

### Light Paper (`[data-theme="light"]`)

| Role | Value | CSS Variable |
| --- | --- | --- |
| Background | `#f4f4f5` | `--color-background` |
| Panel / Card | `#ffffff` | `--color-panel` / `--color-card` |
| Primary / Secondary | `#f4f4f5` / `#e4e4e7` | `--color-primary` / `--color-secondary` |
| Foreground | `#09090b` | `--color-foreground` |
| Muted Foreground | `#52525b` | `--color-muted-foreground` |
| Border / Strong | `#d4d4d8` / `#a1a1aa` | `--color-border` / `--color-border-strong` |
| Accent CTA / On Accent | `#18181b` / `#ffffff` | `--color-accent` / `--color-on-accent` |
| Brand Focus (Amber) | `#d97706` | `--color-brand` |
| Brand Text (`>=6:1` WCAG AA) | `#92400e` | `--color-brand-text` |
| Success / Info / Warning / Danger | `#047857` / `#0369a1` / `#92400e` / `#b91c1c` | `--color-{status}-text` |
| Modal Scrim | `rgba(15, 23, 42, 0.48)` | `--color-scrim` |

All status badges, buttons, and toasts MUST use semantic CSS tokens (`--color-{success|info|warning|danger}-{text|bg|border}` and `--color-toast-*`) so contrast stays `>=4.5:1` in both themes.

---

## Typography (100% Offline Bundled in `public/fonts/`)

- **Headings / UI Titles:** `Archivo` (`.font-heading`)
- **UI Body:** `Space Grotesk`
- **Burmese (Myanmar Unicode):** `Noto Sans Myanmar` (default dialogue), `Padauk`, `Noto Serif Myanmar` (narration) — `.font-myanmar` with `line-height: 1.62`
- **Icons:** Phosphor Icons (`@phosphor-icons/react`) only — never emojis as UI icons; decorative icons carry `aria-hidden="true"`.

---

## Layout & Accessibility Standards

- **Minimum Desktop Window:** `1024×680` (`src-tauri/tauri.conf.json`).
- **Cascading Styles:** All `.studio-*` helpers live inside `@layer components` in `src/index.css` so Tailwind v4 utility overrides always win.
- **Modals:** Use `useDialogA11y` (focus trap, initial focus, restore focus on close, `Escape` handling), theme-aware `--color-scrim` backdrop, standardized `h-13` header height.
- **Destructive Actions:** Permanent deletes (chapters, pages, ONNX models, shared series glossaries) require inline two-step confirmation with `Escape` cancel and toast feedback.
- **Motion:** Honor `prefers-reduced-motion: reduce` in both CSS and JS `scrollIntoView` calls.
- **Focus States:** Global `:focus-visible` ring (`2px solid var(--color-ring)`); compact `[role="tab"]` controls use `outline-offset: -2px` to prevent clipping.
