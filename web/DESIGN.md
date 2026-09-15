# Exebox Dashboard — Design

Design source of truth for the Exebox web dashboard. Follow this when building UI; do not invent a parallel visual language.

## Product vibe

Sparse, startup-like ops dashboard for managing the Exebox sandbox pool: usage, active environments, and VPS / VDS / bare-metal hosts. High signal, low chrome. Feels like a sharp internal tool, not a marketing site or a crowded control panel.

## Color

Monochrome by default.

- Near-black and near-white neutrals; gray scale for hierarchy and borders
- No accent color for chrome / charts
- Tokens live as CSS variables (e.g. `--background`, `--foreground`, `--muted`, `--border`, plus shadcn aliases `--primary`, `--popover`, `--input`, `--ring`) and feed Tailwind
- **Exception — worker status dots:** green when online / reachable, red when offline / unreachable (dot only; no “up”/“down” label)
- Radius stays `0` (sharp edges) to match the sparse ops look

### Theme

Light and dark via a `html.dark` class (not OS-only). Users toggle in the dashboard header; preference is stored in `localStorage.theme` (`light` | `dark`). When unset, follow `prefers-color-scheme`.

### Brand

Header lockup is **mark + “ExeBox”** ([`brand-mark.tsx`](src/components/brand-mark.tsx)):

| Surface | Asset |
|---------|--------|
| Light UI | [`public/exebox_black.svg`](public/exebox_black.svg) |
| Dark UI | [`public/exebox_white.svg`](public/exebox_white.svg) |
| Tab / favicon | Always the light-mode mark ([`src/app/icon.svg`](src/app/icon.svg) ← black) |

## Components

Prefer [shadcn/ui](https://ui.shadcn.com) for UI primitives (buttons, inputs, dialogs, tables, sheets, etc.). Compose features from shadcn rather than one-off styled divs when a primitive exists.

Installed under [`web/src/components/ui/`](src/components/ui/): `Button`, `Dialog`, `Input`, `Label`, `Select`, `Separator` (New York style, Radix + CVA). Config: [`web/components.json`](components.json). Icons in those primitives use Phosphor (not Lucide). Dialog animations use [`tw-animate-css`](https://github.com/Wombosvideo/tw-animate-css) (`animate-in` / `fade` / `zoom`); overlay is `bg-black/50 backdrop-blur-sm` (stock shadcn dim + blur). Import via relative path to `node_modules/.../tw-animate.css` — Turbopack/PostCSS does not resolve the package’s `"style"` export from `@import "tw-animate-css"`. Radius stays `0` per the ops look.

**Add** ([`add-server-modal.tsx`](src/components/add-server-modal.tsx)), **Edit worker** ([`edit-worker-modal.tsx`](src/components/edit-worker-modal.tsx)), and **Purge environments** ([`purge-environments.tsx`](src/components/purge-environments.tsx)) are shadcn `Dialog`s with form primitives.

## Icons

- **General UI:** [Phosphor Icons](https://phosphoricons.com) — use **SVG** variants
- **Provider / tech marks:** [Devicons](https://devicon.dev) — use **SVG** variants

Do not mix in other icon sets unless Phosphor / Devicons lack a needed glyph.

## Charts

Any line charts or time-series graphs use [uPlot](https://github.com/leeoniya/uPlot). Keep chart chrome minimal and monochrome to match the rest of the UI.

Worker RAM/SSD sparklines use a fixed ~100-sample streaming window (left-padded until full; x-scale locked), linear fill paths (no stroke, no spline, no point markers), and theme-tuned `--spark-fill` (darker fill in light mode, brighter fill in dark mode). Local mock-incus uses piecewise-hold drift (not sine) so sparklines look angular.

Above the workers list, a **Pool** section shows accumulated host capacity: total vCPU, RAM used/total, and SSD used/total (summed across workers).

## Layout and typography

- **App shell:** collapsible left sidebar with grouped nav (Compute / Organization / Settings). Full viewport height (`h-svh` / `min-h-svh`). Collapsed state shows icons only (`localStorage.sidebarCollapsed`); icon links are square and centered in the hover target. Collapse/expand control is in the header; theme toggle is at the bottom. Custom chrome composed with shadcn `Button` + Phosphor icons.
- **Routes:** Overview (`/`), Machines, Environments, Groups, Members, Mail settings — not a single scrolling page.
- **Primary typeface:** [IBM Plex Mono](https://www.ibm.com/plex/) via `next/font/google` (`--font-ibm-plex-mono`). Used for both UI chrome and monospace (`--font-sans` / `--font-mono` map to it)
- One job per section: one purpose, one headline, usually one short supporting line
- Prefer sparse density over card grids and decorative panels
- Cards only when they contain a real user interaction; otherwise flat layout
- Clear type hierarchy via weight and size, not a second family
- Motion only when it clarifies hierarchy or presence — not decoration

## Out of scope (dashboard)

- Purple / indigo gradient themes and glow effects
- Warm cream + terracotta “AI default” palettes
- Card-heavy heroes, pill clusters, stat strips, emoji clutter

## Marketing (apex)

Production landing: Vercel app [`site/`](../site/) at apex `<base>` (e.g. `exebox.dev`). Hub preview: `web` `/site`. See [`.agents/WEB/SITE.md`](../.agents/WEB/SITE.md).

- Product name in hero: **execute sandbox**; mark assets [`exebox_black.svg`](../site/public/exebox_black.svg) / [`exebox_white.svg`](../site/public/exebox_white.svg) (dashboard wordmark stays **ExeBox**)
- Same mono tokens + IBM Plex Mono + radius `0`
- Dominant hero: monochrome **isometric sandbox warehouse** (large 2.5D SVG stacked columns — no WebGL / glow / colored accents). Metaphor: warm pool → claim → ephemeral exit. Honor `prefers-reduced-motion`
- Primary CTA: GitHub; secondary: Open app
- `docs.<base>` — Fumadocs in [`docs/`](../docs/) (sandbox via `exebox deploy` today; Vercel later)

## Installed dependencies

| Concern    | Package / source                                      |
|------------|-------------------------------------------------------|
| Utilities  | `clsx`, `tailwind-merge`, `class-variance-authority`  |
| UI (shadcn)| `@radix-ui/react-{dialog,label,select,slot,separator}` + local `Button`/`Input`/`Textarea`/`Select`/`Dialog`/`Label`/`Separator` |
| Animations | `tw-animate-css` (Dialog fade/zoom) |
| UI icons   | `@phosphor-icons/react`                               |
| Tech icons | Inline Devicons-style SVGs (`provider-mark.tsx`)      |
| Charts     | `uplot`                                               |
| Mail       | `resend` (invite delivery from BFF)                   |
