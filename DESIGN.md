---
name: Monos
description: A calm notes app that does not trap your knowledge.
palette: washi
colors:
  light: { bg: "#fbf8f1", surface: "#f4efe3", surface-2: "#ebe4d4", ink: "#2e2925", ink-soft: "#544b43", ink-faint: "#6b6057", line: "#d6ccbc", accent: "#a64d1b", danger: "#c2362a", success: "#627a24" }
  dark: { bg: "#1e1c1a", surface: "#282522", surface-2: "#34302c", ink: "#ebe4d6", ink-soft: "#c5bcac", ink-faint: "#aba191", line: "#453f39", accent: "#e09356", danger: "#eb6c60", success: "#a6ba58" }
typography:
  interface: "Manrope"
  note: "Golos Text"
  code: "JetBrains Mono"
rounded: { none: "0px", ui: "6px", full: "9999px" }
---

# Design system: Monos

This file holds the look: colour, type, the scales and the components. How a screen behaves (what stands in the top
row, what the menus hold, what the phone changes) is in [AGENTS.md](AGENTS.md), section «Интерфейс», and what the
product does is in [PRODUCT.md](PRODUCT.md). The components come from `@monos/ui`, the kit Monos shares with its
sister apps.

## Overview

**Creative North Star: "Стол с разложенными карточками"** (a desk with cards laid out)

Notes are cards on a desk, each with its own tint and its own place. The screen borrows the calm of a printed page
rather than the energy of a tool: it has one loud part, the text and its title, and one quiet part, everything else.

The anti-reference is "designer-made". Nothing glows for effect, no surface announces itself as important, and where
restraint could turn into neglect the standard is a well-set book.

- Tinted paper and ink, a light and a dark mode for every palette
- Three faces with three jobs: the interface, the note, the code
- One filled button per view
- One radius, 6px
- Flat at rest; movement only when something opens, leaves or changes places

## Colors

Six palettes ship, each with a light and a dark mode: **Washi** (the default), **Canvas**, **Fjord**, **Grove**,
**Indigo** and **Clay**. `MONOS_PALETTES` in `webui/frontend/src/lib/themes.js` is the source of truth, and the kit
draws the same values from `src/themes.css`. Names from older versions are translated by `LEGACY_THEME_MAP`.

Every palette fills the same roles:

| Role | Variable | Use |
|---|---|---|
| Page | `--bg-primary` | the desk, panels, dialogs |
| Surface | `--bg-secondary` | hovered rows, fields, inline code, nested panels |
| Second surface | `--bg-tertiary` | scrollbar thumbs, what has to sit above the surface |
| Ink | `--text-primary` | every sentence a person reads |
| Soft ink | `--text-secondary` | excerpts, subtitles, quiet controls |
| Faint ink | `--text-tertiary` | dates, paths, counts; it still clears AA |
| Muted | `--text-muted` | decoration only, never text that has to be read |
| Line | `--border-subtle` | dividers, card edges, chips |
| Accent | `--blue`, `--ui-accent-text` | links, the focus ring, tags |
| State | `--red`, `--yellow`, `--green` and their `-text` pairs | danger, attention, done |

**State colours are not decoration.** Spending them on style spends their meaning. For words use the `-text` pair: the
plain one is for marks and icons and does not clear AA as text.

**Code colours are derived, not chosen.** The eight `--code-*` roles take their hue from the matching accent and are
walked toward black or white until they clear AA 4.5:1 on the code background. A test asserts it for all twelve
pairs of palette and mode.

**A component never names a colour.** It reads `var(--token)`; a hex value in markup fails the tests. A new palette is
one entry in `themes.js`.

**A note's colour is light on the card, not a frame.** The card takes an 11% tint of it and a 16% radial glow from the
top right corner; in the editor the same pair stays behind the header and never under the text.

**Print is white paper.** The sheet takes the light colours of the chosen palette, the note's font and its line height,
whatever the mode on the screen.

## Typography

| Job | Face |
|---|---|
| Interface and headings | Manrope |
| The text of a note | Golos Text by default |
| Code | JetBrains Mono, whatever the note's font is |

A person can set the note in Golos Text, Manrope, Source Serif 4, IBM Plex Sans, JetBrains Mono or the system's own
font (`lib/fonts.js`). The choice changes the note, not the interface around it. Every face ships in the repository,
Latin and Cyrillic (`public/fonts`, `src/fonts.css`): nothing is loaded from elsewhere.

The note has its own size, line height and width, set in the formatting panel and in Settings. The default width is
`snug`, 46rem, about 74 characters: a hundred is not a measure for prose.

### Type scale

Five steps, and a label that reads as a label because of its tracking, not
because of a sixth size.

| Step | Size | Where |
|---|---|---|
| `display` | 30px / 1.25 / -0.025em | The page title: Board, Settings, Help, the map, the trash |
| `headline` | 24px / 1.25 / -0.025em | A dialog's title, and a note's title in the editor |
| `title` | 20px / 1.3 / -0.025em | A note's title on a card; also the line of a screen with nothing in it |
| `sub-head` | 18px / 1.3 / -0.025em | The heading of a block inside a page: a card of the welcome screen, a help entry, the lock notice |
| `body` | 14px / 1.625 | Every readable sentence |
| `dense` | 12px | A row in a tree, a field's label, a settings row |
| `meta` | 11px | Metadata: a date, a path, a count, a chip |

A note's title is the one step that moves with the window: 20 on a card and 18
in a narrow one, 24 in the editor and 18 there. Nothing else changes size, and
`design-tokens.test.js` fails a page heading that is not `display`.

The editor sets its own body size (a person picks it in Settings), which is why
no interface string is written at 16: it would collide with the note's text.

Uppercase text carries one of two trackings, and there is no third:

- **0.12em** — a label: metadata, a field's label, a chip, an action word.
- **0.2em** — an eyebrow: the heading of a group of the page or of the surface
  ("Appearance" in Settings, "Start from" in a dialog, the sections of the palette).

A kit `Button` brings its own case and `0.10em`, so app code does not repeat a
tracking on one. `design-tokens.test.js` holds the two. A card's folder and date,
and the Settings page, are in ordinary case: capitals there shouted louder than
the titles they stand beside.

## Layout

### Spacing

One 4px grid. Nothing is an arbitrary value, and nothing is off-grid.

| Token | Value | Role |
|---|---|---|
| `hair` | 2px | Icon-to-label, chip padding |
| `field` | 6px | Underline-field padding |
| `tight` | 4px | Inline control padding, chip padding |
| `input` | 10px | Slightly looser inline control |
| `snug` | 8px | Label-to-value, stack inside one control |
| `base` | 12px | Row inset, chip padding, and a card on a phone |
| `comfortable` | 16px | Gap between sibling blocks, panel padding |
| `roomy` | 24px | Gap between sections inside a surface |
| `section` | 32px | Modal padding, space between page sections |
| `page` | 48px | The horizontal gutter of every page column. Never a vertical step |
| `empty` | 64px | The one box that stands alone: an empty state, a screen with nothing in it |

The rule that keeps this from drifting: **the same role gets the same number
everywhere.** A modal is 32px on all four sides in every dialog; a card is 16px
on all four sides whether it stands on the board, in the trash or on the welcome
screen, and a grid of cards is 16px apart whatever the cards are. A phone is the
one place both step down together, to 12: the card and the gap between cards,
because the screen is half as wide and the card keeps the same amount of text.
When a surface needs more room than its role allows, the role changes (a dialog
is a `section`, a card is `comfortable`), not the number.

`webui/frontend/src/lib/design-tokens.test.js` fails on any step that is not in
this table, so a number cannot walk in with one component.

The one place the interface grid does not reach is the text of a note, which is
a document and not a surface: `app.css` sets its own reading rhythm (h1 40/24,
h2 32/20, h3 24/16, paragraph 8) because a page of prose answers to the reader's
eye, not to the grid the controls sit on.

### Control sizes

Every tappable thing sits on the 4px grid with no holes. Measured from the code,
not invented:

| Token | px | Tailwind | Role |
|---|---|---|---|
| `xs` | 24px | `h-6` | inline icon button, colour dot |
| `sm` | 28px | `h-7` | dense rows, segment pills, tree header actions |
| `md` | 32px | `h-8` | editor toolbar |
| `lg` | 36px | `h-9` | default buttons, inputs, modal actions |
| `xl` | 40px | `h-10` | header bar |
| `2xl` | 44px | `h-11` | touch targets, sidebar footer |

There is no "standard button" size, because there was never one: the scale is
six even steps and each component picks by density. What is forbidden is a
number that is not one of these.

### The top row

One row sits above everything else: the app bar, the note's own top row and the
sidebar's heading are side by side, so they are one height — **56px**, which is
an `xl` (40px) control with 8px above and below. A phone keeps the same 56px
with a `2xl` (44px) control centred in it, 6px each side. The back arrow and the
sidebar toggle are therefore the same button in the same place on every screen.

On macOS and Windows the desktop app draws its window controls in this same row.

### Icon sizes

Four optical sizes, one stroke weight:

| Token | px | Role |
|---|---|---|
| `xs` | 12px | inside text, chips, counters |
| `sm` | 14px | tree rows, inline actions, secondary labels |
| `md` | 16px | default: toolbar, icon buttons, navigation |
| `lg` | 20px | page-level actions |
| `xl` | 24px | rare, large affordances |

`strokeWidth="1.7"` everywhere. A thinner set reads as text, a heavier one as
decoration. Icons may be sized with `size="16"` or with `w-4 h-4`; both are
unambiguous. What matters is that the number is on this list.

### The page

- The shell is three regions, the sidebar, the page and an optional column beside it, and each scrolls on its own.
- Page content starts 48px from the edge on a wide window and 16px on a phone, 32px below the header, on every screen.
- The header of a note is a column of 48rem and its text has the width from Settings. Both are centred, so the title
  does not move when the width of the text changes.
- `1024px` is the structural breakpoint. Below it the sidebar becomes a sheet over the page.
- On a phone everything pressable is at least 44px.

## Elevation & Depth

A surface at rest is flat: a card has a hairline border and a shadow light enough to read as the edge of paper. A shadow
that can be noticed belongs to what is under the pointer or above the page: a hovered card, a menu, a dialog, the
command palette. There is no shadow that means "important".

## Shapes

### Corner radius

| Token | px | Role |
|---|---|---|
| `none` | 0px | cancelling an inherited radius, e.g. `code` inside `pre`, and field underlines, which are a single border line |
| `ui` | 6px | **the one radius**: every rectangle: cards, modals, panels, menus, tooltips, fields, buttons, tags, chips, checkboxes, inline code |
| `full` | circle | only shapes that are round by nature: colour dots, spinners, theme swatches, the note glow |

**One radius.** Every rectangle in Monos has the same corner, 6px, set once as `--radius` in `app.css` and exposed to Tailwind as `rounded-ui`. A card, a modal, a tag and a checkbox are drawn by the same hand, so a modal over the board, a menu over a card or a chip inside a card never look pasted in from another app. 6px is small on purpose: it reads as a soft corner on a 400px card and still as a square on a 16px checkbox, so one value works at every size.

Changing the corner means changing `--radius`, nothing else.

`rounded-full` is not a corner. It is kept for things that are circles, equal width and height, and for decoration such as the note glow. A tag, a search field or a segmented control is a rectangle and takes `rounded-ui` like everything else.

### Enforced, not just documented

`webui/frontend/src/lib/design-tokens.test.js` fails the build when a control
height, icon size, spacing step, radius or stroke width lands off its scale, and
when this section drifts away from the numbers enforced there. The design system
is a contract, not a page someone reads once.

Radius is checked four ways: the `rounded-*` classes (only `none`, `ui` and
`full` pass), a bare `rounded`, `border-radius` written directly in CSS (only
`var(--radius)` or `0`), and `rounded-full` on anything that is not a circle.
A separate test requires cards, modals and panels to use `rounded-ui`, and
another checks that this document's radius table matches the enforced scale.

## Motion

One system for the app and the landing page. `lib/motion.js` gives components `pop` (menus), `rise` (dialogs), `fade`,
`collapse`, `listFlip` and `sidePanel`; `app.css` gives the `motion-*` classes for what is not mounted by Svelte. A
component has no duration, curve or keyframes of its own, and `motion.test.js` fails on one that does.

Movement says what opened, left or changed places. Leaving is shorter than arriving. With "reduce motion" on, nothing
moves.

## Components

### Buttons

The kit's `Button` shows its rank:

| Variant | Look | Use |
|---|---|---|
| `primary` | filled with ink | the one main action of a view |
| `danger` | filled with red | the main action when it destroys something |
| `secondary` | framed | the alternative beside it |
| `text` | bold words | an action in a row or on a card |
| `quiet` | ordinary words | the lowest rank, such as an action inside a sentence |

One filled button per view. There are no `ghost` and `outline`: an unknown variant silently becomes `primary`. A
destructive action in a list is `text` in `--red-text`.

An icon alone is the kit's `IconButton` with its name in `label`, which is also its tooltip. A phone has no tooltips, so
there a glyph has a short word under it.

### Fields

A form field is a line under the text, without a frame. Search fields are boxes, since a person types into them as into
an object: one `SearchField` looks the same on every screen. Errors are words in `--red-text`, not a change of the
field's shape.

### Cards

`--radius`, a hairline border, 16px inside (12px on a phone). Title, folder and date, excerpt, tags. The excerpt is the
words of the note, not its Markdown (`lib/card-excerpt.js`).

### Chips

Tags and counters: `rounded-ui`, a 10% tint of the accent, `2px 8px` inside. What does not fit collapses into `+N`.

### Dialogs

32px inside, a title, and the pair "cancel, act" at the right edge. Two equal halves are for a yes or no question
(`ConfirmModal`, `RenameModal`, `QuickNoteSavedModal`). A dialog holds the focus, closes on `Esc` and returns the focus
to what opened it. It asks only before what cannot be undone: a note moved to the trash goes at once, with Undo in a
toast.

### Focus

The focus ring has the accent's colour and a gap from the edge (`:focus-visible` in `app.css`): in the colour of a frame
it reads as a second frame.

### The text of a note

- A task list, a table, a callout, a formula and a Mermaid diagram are drawn, and the file keeps their Markdown as it was
  written.
- A wiki link reads as its name; the brackets show while the caret is in it. A dashed line means the note does not exist
  yet.
- A diagram that does not parse shows its source, it does not disappear.

## Words

- No middle dots and no dashes between the parts of a line: brackets, a comma or a space.
- A label does not end with a full stop.
- A date with time reads as a phrase: "19 окт. в 21:22".
- Every string exists in English and in Russian.

## Checks before a new screen

- It reads in all six palettes, light and dark.
- It holds in both languages: Russian words are longer.
- It works at 360px and with a keyboard alone.
- Its numbers are on the scales above. If a surface needs another number, its role is wrong.
