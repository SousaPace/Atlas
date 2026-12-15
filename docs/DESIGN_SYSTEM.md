# ATLAS — Design System ("Industrial Precision")

Visual identity of ATLAS, adopted 2026-12-07 so that ATLAS and ARGOS read as **sibling products** of
Orion Castings: same palette, type, geometry and component language; each keeps its own brand and
purpose. **Only the look changed.** Rules, states, permissions, routes, scanning, labels and exports
did not.

ARGOS was the reference, read only (its `docs/DESIGN_SYSTEM.md`, `src/app/globals.css`,
`src/ui/kit.tsx`, `src/ui/header.tsx`, `src/ui/brand-lockup.tsx`). Its Claude session confirmed on
2026-12-07: the code is the current spec (its header is 64 px; its doc still says 56), lucide-react
with the default stroke, login in `src/app/entrar/`. Nothing in ARGOS was modified and ATLAS does not
import anything from it.

## 1. Where things live

| What | File |
|---|---|
| Color, radius, shadow and font tokens (Tailwind classes) | `src/app/globals.css` (`@theme`) |
| Components: PageHeader, Panel, SectionHeader, KpiCard, Badge, Banner, EmptyState, `table.*`, buttons, inputs, segmented, `tabItem` | `src/ui/kit.tsx` |
| Section panel and `Kpi` used by every admin screen | `src/ui/section.tsx` (built on the kit) |
| Global header (U-Frame) | `src/ui/app-header.tsx` + `src/ui/nav.tsx` (`UFrameNav`) |
| Contextual navigation (Admin) | `src/ui/nav.tsx` (`ContextNav`), used in `src/app/admin/layout.tsx` |
| Load status badge | `src/ui/status-badge.tsx` |
| Campaign status badge | `src/ui/campaign-status.tsx` |
| Readable audit entry | `src/ui/audit-detail.tsx` |
| Charts | `src/ui/charts.tsx`, `src/ui/stats.tsx` |
| Fonts (local, no CDN) | `src/app/fonts/`, loaded in `src/app/layout.tsx` |
| Logos | `public/brand/` |

Never write a loose hex in a screen. Use a class (`bg-panel`, `text-ink-3`, `border-line`,
`bg-hold-bg`…). The older names (`ink`, `ink-2`, `line`, `canvas`, `ok`/`hold`/`warn`/`wait`/`done`,
`mock`, `series-*`) are kept and point to the new palette.

## 2. Brand

- **Logo (2026-12-09)**: `docs/branding/source/atlas-logo-2026-12-09.png` (2172 × 724, RGB, white
  background), byte-for-byte the file the user sent — navy ATLAS letters, blue parallelogram in the
  first A, blue 4-point star in the second A, "by Orion Castings" in navy underneath. Use it only on
  light surfaces; there is no approved light version for dark backgrounds.
- **Derived files** (technical only: nothing redrawn or recolored):
  - `public/brand/atlas-lockup-2026-12-09.png` (1000 × 238, RGBA): white background keyed out to transparent
    (each pixel unmixed into white + navy #011023 + blue #1653C3, so the edges stay antialiased with
    no white fringe), cropped to the ink, downscaled with Lanczos.
  - `src/app/icon.png` (512) and `apple-icon.png` (180): the first A with its blue parallelogram,
    cut from the same transparent file, on a white square (78 % of the side).
- **Lockup** `AtlasBrandLockup` (`src/ui/brand.tsx`) shows `atlas-lockup-2026-12-09.png` (dated name: a new logo gets a new URL so no cache shows the old one; `width` prop also sets the <img> size attributes so it never renders at 1000 px without CSS). Header 176 px wide
  (122 px on phones), i.e. 42 / 29 px tall as before; login 240 px. Same rank as
  `ArgosBrandLockup`; neither product is shown inside the other.
- The previous artwork (`atlas-logo-2026-12.png`, `atlas-wordmark.png`, `atlas-logo.png`,
  `atlas-isotipo.png`) stays in `docs/branding/source` as history only; it is no longer served.
- `public/brand/orion-castings-light.png` (white corporate logo for the navy login panel) is the
  same file ARGOS uses.
- No umbrella brand (e.g. OLYMPUS) — not approved.

## 3. Color

| Role | Token | Value |
|---|---|---|
| Orion Navy: primary actions, active nav text | `brand` | #182F49 |
| Deep Navy: primary hover | `brand-dark` | #101E30 |
| Argos Blue: structure lines, selection, focus | `accent` | #3279B8 |
| Page | `canvas` | #F1F4F8 |
| Cards, tables, forms | `panel` | #FFFFFF |
| Table headers, secondary | `surface-2` | #E9EEF4 |
| Active surface / U-Frame active | `selected`, `uframe-active` | #DCE9F6 |
| Hover | `hover`, `uframe-hover` | #F1F6FB |
| Borders / dividers | `line` | #DCE2E9 |
| Controls, secondary buttons | `line-strong` | #CBD5E1 |
| Text / strong secondary / secondary / muted | `ink`, `ink-2`, `ink-3`, `ink-disabled` | #17212B, #475569, #64748B, #94A3B8 |

**Load and semantic states** (text + soft background, always with icon and text):

| State | Token | Text | Background |
|---|---|---|---|
| OK | `ok` | #15803D | #DCFCE7 |
| HOLD, BLOQUEADA (critical) | `hold` | #B91C1C | #FEE2E2 |
| RETRABAJO (warning) | `warn` | #A16207 | #FEF3C7 |
| EN ESPERA (information) | `wait` | #245A8C | #DCE9F6 |
| EN ALMACÉN, CERRADA, VACÍA (neutral) | `done` | #475569 | #E9EEF4 |
| Simulated-data banner | `mock` | #92400E | #FEF3C7 |

HOLD and BLOQUEADA share the critical color but never the icon (OctagonMinus vs Ban) or the name.
Alerts use a 3 px colored left edge (`Banner`; `edge-critical` #DC2626, `edge-warning` #EAB308,
`edge-info` #3279B8), never a fully red card.

**Deviation from ARGOS, on purpose:** ARGOS's soft tones are paler (#F0FDF4, #FEF2F2…) and its warning
text is #92400E. ATLAS uses the brief's stronger soft tones (the same family as ARGOS's urgency
tones) because its status badges are read on floor phones under plant lighting.

**Charts:** series 1 Argos Blue #3279B8 · series 2 Orion Navy #182F49 · series 3 #93B8E0 (they step
in lightness, so stacks read in grayscale too) · target `chart-goal` #64748B **dashed** · grid
#E9EEF4 · axis labels `ink-3`. Always with legend + "Ver tabla". The chart figure is capped at
1360 px wide, so a chart is never taller than ~380 px. Missing data is never drawn as zero; no future
production is drawn (only the scheduled target).

## 4. Type

Inter (UI) and IBM Plex Mono (`font-mono`: load IDs, part numbers, shop orders, codes), the same
files as ARGOS, served locally. Numbers use tabular figures (`body` and `.tabular`).

| Element | Size / weight |
|---|---|
| Page title | 20–24 px / 600 |
| Section title | 15 px / 600 |
| KPI label · value · context | 12 px / 500 · 28 px / 600 · 11 px |
| Main navigation | 14 px / 500, active 600 |
| Table text · header | 13 px · 12 px / 600 |
| Buttons | 14 px / 600 |

Sentence case for titles, labels and headers ("Retenidas (HOLD)", "Actividad reciente"). Capitals
stay where they are codes or official names: load states (OK, HOLD, BLOQUEADA…), action
commands on the floor (PONER EN HOLD, CONFIRMAR…: operating vocabulary, used by the e2e tests),
and the simulated-data warning.

The **printed ticket keeps its own font stack** (`ticket-label.tsx`): the UI font must never
change a physical label. ZPL printing is untouched.

## 5. Shape and spacing

Cards 8 px (`rounded-card`) · buttons and inputs 6 px (`rounded-control`) · badges 4 px
(`rounded-badge`) · borders 1 px · shadow `shadow-card` (barely visible) only on cards,
`shadow-float` on menus and tooltips. Spacing 4/8/12/16/20/24/32 px; page gutters 12/16/20 px
(phone/tablet/desktop). No thick top borders, no 2 px black borders, no gradients, no glass.
Transitions 150 ms on color only; none under `prefers-reduced-motion`. Focus: 2 px Argos Blue
outline.

## 6. Navigation

**Header (U-Frame, same geometry as ARGOS):** white, 64 px = 62 px white + 2 px Argos Blue line.
Lockup left → 1 × 28 px blue divider → module tabs → user name, "hasta HH:MM · rol" → Salir (navy).
Each tab is its own open-top U, 28 px tall (y = 17 → 45), 12 px apart, 1 px lines, active = 2 px
lines + #DCE9F6 inside + semibold. The lines are a pseudo-element and the label reserves its
semibold width, so selecting a tab moves nothing. Below `lg` the tabs fold into a menu (44 px rows).
Tabs follow the existing permissions (`can(role, …)`); none was added or removed. Session data is
always visible (on phones: name + "hasta").

**Contextual navigation (Admin):** a 44 px white strip under the header: Dashboard, Inventario,
Inventario físico, Estadísticas as text tabs (`ink-3`, active navy semibold + 2 px blue
underline) and the global load search on the right. The same `tabItem` style is used by the inner
tabs of Estadísticas. (Configuración moved to OLYMPUS on 2026-12-11, OLY-021.) The U is never repeated below the header.

**Simulated data:** the banner stays on every screen while `DATA_MODE` is not `REAL` (same condition),
24 px+, #FEF3C7 / #92400E, warning icon, semibold, capitals.

## 7. Components

- `KpiCard` / `Kpi`: label · value · context; `critical` tone only when the existing rule already
  flagged it (losses > 0, HOLD active), `gap` for DATA GAP. No decorative icons.
- `Section`: white card, header with semibold title, compact counter, optional 3 px edge next to the
  title for meaning (hold/warn/wait), then the content edge to edge.
- `table.*` + `LoadTable` + `StatTable`: `surface-2` header (12 px semibold `ink-3`, sticky inside its
  scroll container), 1 px dividers, hover #F1F6FB, numbers right-aligned tabular, identifiers in
  mono, never truncated; horizontal scroll stays inside the table on phones.
- `StatusBadge`: compact (11 px, 4 px radius, 1 px hairline border in the state color), lucide icon +
  the same label as before. `lg` size on floor screens.
- `ActivityList`: time · load ID on one line, action (semibold) · who, then the details.
- `AuditDetail`: mechanical summary of each side (top-level fields; lists as their length) plus
  "Detalle técnico (JSON)" with the original record, complete. Nothing interpreted or rewritten.
- Buttons: `btnPrimary` (navy), `btnSecondary` (white, `line-strong`, navy text), `btnDanger`
  (outlined red), `btnDangerSolid` (only consequential actions), 36 px on desktop. Floor action
  buttons keep their 56–80 px height; main action navy, HOLD/scrap/reject solid red.
- Inputs: `inputClass` (36 px, `line-strong`, placeholder `ink-disabled`, focus blue ring).
- `segmented` / `segItem`: quick ranges (active #DCE9F6 + navy text, never a black fill).
- `Banner`, `EmptyState`, `CampaignStatusBadge` (Preparación · Conteo abierto · Conciliación ·
  Cerrada, each with its own icon).
- Icons: lucide-react (default stroke), 13–18 px, always with text for actions.

## 8. Floor screens

Same palette, type and surfaces, but floor rules win: 44 px+ targets (inputs 48–64 px, action
buttons 56–80 px), load ID and quantity first, scanner input and keyboard capture unchanged, no
hover-only interactions, no extra steps. Floor pages keep a single centered column (`max-w-xl`).

## 9. Checklist for a new screen

1. Tokens/classes only, no loose hex. 2. Panels from `Section`/`Panel`, KPIs from `KpiCard`. 3. States
from `StatusBadge`/`Badge`, always icon + text. 4. Missing data stays visible as missing (DATA GAP).
5. Tables stay tables. 6. `pnpm typecheck && pnpm lint && pnpm test && pnpm test:e2e`, and screenshots
at 1366×768, 1920×1080 and a phone.
