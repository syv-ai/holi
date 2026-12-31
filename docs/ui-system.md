# UI system

The renderer's design rules: which components are the design system, tokens, type, focus, icons,
motion, the baseline a new screen starts from, drawers, and how a vault re-skins the app. Where
files live and what they are called is [renderer](renderer.md); this page is how things look and
move. Most of it is enforced by the lint gate or a test.

The look in one line: **shadcn's neutral theme and ReUI, as published, in Geist.** Colour appears
only where it identifies something (a brand's mark, a file's type, a status). Holi adds no second
design system on top of the stock one.

## The design system is the stock one

- **`components/ui`** holds the stock components: shadcn's (style `radix-nova`, base colour
  `neutral`) and ReUI's (`@reui` in `components.json`, which reads `REUI_LICENSE_KEY` from
  `apps/desktop/.env.local`), side by side. `pnpm ui:add` installs both; a ReUI file's first line
  names the item it came from. They are edited in place, never re-added over the edits, and
  never wrapped to give them a second look.
- **A caller places a component and picks its `variant` and `size`.** It never sets height,
  radius, padding, shadow or motion on one. A look the component lacks is a variant or size added
  to its file in `components/ui`, so every caller gets it: `InputGroup size="wrap"` grows with a
  row of chips (the calendar's guests), and the event calendar's create selection is a brand fill
  with no outline, as is its fainter hover mark on empty time.
- **Composites** (`composites/`) are Holi's reusable pieces, built only from `components/*`:
  `icon-button`, `confirm-dialog`, `empty-state`, `setting-card`, `pane-toolbar`, `panel-header`,
  `drawer-shell`, `section-label`, `person-avatar`, `find-bar`, `vault-breadcrumb`, `save-status`. One concept, one file; see
  [renderer](renderer.md#where-does-it-go) for how to decide.
- **A ReUI block is a layout, not a design.** It is installed with the CLI and moved into the
  feature it becomes; its markup and classes stay as published, and its first line
  (`// ReUI block: @reui/<name>`) keeps the install name.
- **The lint gate** (`apps/desktop/eslint.config.mjs` with `@shadcn/lint`, run by `pnpm lint` and
  the pre-commit hook) rejects, in the renderer and the plugin renderers:
  - native `<button|input|select|textarea|dialog|form>` and Radix or Base UI imports outside
    `components/ui`;
  - upward imports and plugins reaching into core;
  - a `title=` tooltip on a DOM element (use `Tooltip`);
  - type under the floor: an arbitrary `text-[…]` below 12px;
  - hand-assembled type, a role's size beside its ink (`text-xs text-muted-foreground`), and an
    opacity fade on a text colour (`text-foreground/70`);
  - arbitrary colour literals (`bg-[#…]`, `text-[oklch(…)]`) and palette classes outside the
    categorical allow-list;
  - motion numbers at a call site: `duration-[…]`, `ease-[…]`, `delay-[…]`, `animate-[…]`, any
    `transition-*` except `transition-none`, and literal transitions in a `style` object. A
    computed value (an `animationDelay` built in code) passes;
  - a restyled stock component (`shadcn/no-restyle`): `Button` and `Badge` take layout classes
    only, overlay content (`DialogContent`, `AlertDialogContent`, `PopoverContent`) takes none,
    not even a width, `SheetContent` only a width and placement, `CardTitle` and `FrameTitle`
    are never resized.

  `components/ui` are exempt from the class-shape rules only. Each rule, its
  message and its exemptions are in the [rules registry](../.agents/skills/holi-rules/SKILL.md).

## Tokens

- `index.css` is Tailwind v4 CSS-first. `:root` holds shadcn's neutral semantic vocabulary
  (`background`, `foreground`, `card`, `popover`, `primary`, `secondary`, `muted`, `accent`,
  `destructive`, `border`, `input`, `ring`, the `sidebar-*` set, and pairs), and `@theme inline`
  exposes them as `--color-*` utilities that hold `var()` pointers, so overriding a token
  re-cascades every utility. State tokens (`success`, `info`, `warning`, `invert`) are exposed the
  same way. `destructive` retains the configurable Danger fill; solid destructive controls use the
  separate neutral `destructive-solid-foreground` (pale in light mode, dark in dark mode), while
  Alerts keep using `destructive-foreground`. One token departs from the published theme:
  `muted-foreground` is `oklch(0.54 0 0)` in light (not `0.556`) and `oklch(0.8 0 0)` in dark
  (not `0.708`), so muted text meets WCAG AA
  (4.5:1) at full opacity on every surface in both modes. Holi's seeded `theme.css`, which reaches
  vault-app frames as their base (`plugins/apps/main/tokens.ts`), raises its dark value the same
  way; its light one already passes.
- Dark follows the `data-theme` stamp on `<html>` (`state/color-scheme.ts`); `dark:` variants key
  off it, and `color-scheme` follows so unpainted native UI does.
- `index.css` also carries Holi's own names, in sections: `brand`, `divider`, `drawer-edge`,
  `--selection`, `--shadow-popover`, `--task-*`, `--diff-*`, the `--syntax-*` palette, the `icon-*`
  utilities and the `motion-*` vocabulary below. New code uses shadcn's tokens first and these
  only where no stock token says the same.
- Radius is one `--radius` with `sm`/`md`/`lg`/`xl` derived from it. Floating things (menus,
  popovers, tooltips, dialogs) are `bg-popover`; their shadow is the component's own.

### Type

**Type** is set a step under Tailwind's defaults, the size desktop tools use (`index.css`):
`text-xs` 11px, `text-sm` 13px, `text-base` 14px, `text-lg` 16px, and `text-nav` 13px on an
18px line for chrome rows. **`text-sm` is body, `text-xs` is meta, and nothing is smaller.**
Geist and Geist Mono (`@fontsource-variable`, loaded in `main.tsx`), antialiased. A number that
counts or aligns is `tabular-nums`; a path, a slug or a code is Geist Mono.

**Text picks a type role, not a size.** Six `@utility` roles in `index.css` set size, weight and
colour together: `type-title` (a view's or dialog's name), `type-heading` (a section in a view),
`type-eyebrow` (a section's name above its rows: Files, Sessions; stock `SidebarGroupLabel`
takes it as `variant="eyebrow"`), `type-body`, `type-label`
(secondary text in a row, a field's label) and `type-caption` (meta: a time, a size). Hand-assembling
`text-xs font-medium text-muted-foreground` is how the app came to have a dozen near-identical
captions, and the lint gate rejects it. A weight beside a role is emphasis (`type-body
font-medium`, a row's name). Every ink tier is a token: text is never faded with an opacity
(`text-foreground/70`). Exceptions, each with its reason:

1. Stock `components/ui` files keep upstream's classes, so a re-install stays a clean diff.
2. A role's colour yields to a parent that colours its row (destructive, selected, disabled).
3. Text that takes its colour from its control (a button's label, avatar initials) sets a size
   and weight without a role, since a role's ink would override the control's.
4. Display text above the scale (`text-xl` and up: a page's hero, a large figure) and chrome rows
   (`text-nav`) are not roles.

### Colour

The palette is a neutral ramp with one accent, the brand (sky in Holi's seeded theme; a vault
sets its own as `primary` for fills and `brand` for text). **Every view has at least one coloured
element and at most three** that carry the brand; contextual colour (a destructive action, a
status) does not count. **Status is an icon, not text:** a toast, an alert or a dot carries its
state in one coloured icon or dot, and its text stays the foreground. **Hue identifies, it does not decorate:** a brand mark, a file type, a task status, the destructive red. State is a `Badge` solid variant or an `Alert` variant. Solid badge text uses a neutral foreground with at least 4.5:1 contrast against its fill in both default themes. Solid destructive
badges and buttons use `destructive` with `destructive-solid-foreground`; Alerts retain the
distinct `destructive-foreground` text token. A neutral badge uses `secondary`. A raw palette class is for categorical identity only (a tag or folder colour) and always carries its `dark:` pair. A coloured label is `Badge`'s `hue`, a light fill of the palette under the solid badges' dark text, picked from the label's name (`TagBadges` in `features/planning/task-bits.tsx`), never a class at the call site. Never pair coloured text with a same-hue tinted background.

### Window

**On macOS the window is glass** (`main/liquid-glass.ts`): the root, body and shadcn's sidebar
wrapper paint no ground, and the sidebar, title band and view lay one ground over it, the
page's colour at the strength the vault's Transparency asks (`state/window-glass.ts`,
`data-glass`, `--glass-ground` in `index.css`). In dark mode the sidebar and title band use
a lighter tone derived from the page and foreground tokens, separating navigation from the
document ground. Light mode keeps the sidebar on the page ground. A new full-screen ground
that should carry that tint once marks itself `data-glass-ground`.

## Focus

The stock components' treatment, app-wide: a control recolours its own edge (`border-input` to
`border-ring`) and adds shadcn's soft halo, `ring-[3px] ring-ring/50`. App code uses the same pair
rather than inventing a third; state still shows by background, not by borders or rings.
Nothing is source-scanned for it: the stock components are installed as published, and a scan
would only fight them.

## Icons

- **Three sizes and one stroke:** `icon-sm` 14px (beside text, dense rows), `icon-md` 16px
  (toolbars, menus), `icon-lg` 20px (the mark on an `IconTile`). They are `--icon-sm|md|lg` and
  `--icon-stroke` in `index.css`, applied as utilities. Size is a class, never lucide's `size`
  attribute, so no container rule overrides it. It is not a theme token: a vault re-skins colour,
  not layout.
- **Icons are lucide-react glyphs.** An icon takes its holder's colour (`currentColor`); a bare
  icon beside text is `text-muted-foreground`, and a signal (brand, destructive, a file type, a
  task status) comes in as a token class. Outside React (CodeMirror widgets, the completion popup,
  the PDF viewer's registry) glyphs come from the vanilla `lucide` package at the same version.
- **A control that is only an icon is `IconButton`** (`composites/icon-button`): stock `Button`
  (ghost, `icon-sm`) plus `Tooltip`, with `label` as both the tooltip and the accessible name.
  Disabled is `aria-disabled`, never the native attribute, so the tooltip, the one place that
  says why it is off, still shows.
- **A button that deletes in place** (a toolbar's trash) is `Button` `variant="ghost-destructive"`:
  the destructive glyph on ghost's neutral hover, so the danger shows before the click and no
  same-hue tint appears on hover.
- **A menu row of actions has no icon.** A right-click or ⋯ menu row is its label, a shortcut at
  its end at most; a glyph in front of every row is noise to read past. An icon stays where it is
  the content: an avatar, a vault's or an agent's mark, a picker's option (a task status, a block
  type, a check). The lint gate flags an icon held by a `ContextMenuItem`, `DropdownMenuItem` or
  `SubTrigger`. A destructive row is `variant="destructive"`: the `destructive` token as its text,
  on the same neutral focus fill as every row, never a red tint.
- **A tooltip carries content, not only a word.** `TooltipContent` is `text-sm` on the popover
  surface in two forms: plain children for a one-line tip, or the rich form, `title` with optional
  `shortcut` key caps (`shortcutCaps(id, isMac())` from `lib/shortcuts.ts`, so a key shown is the
  key that runs it) and a `body` status line. A rich tip passes `aria-label` with the sentence a
  screen reader should hear, as the sidebar's rail buttons do (`railTooltip` in
  `features/sidebar/rail-tooltip.ts`).
- **A rail icon** (`SidebarMenuButton size="rail"`) is muted at rest and, under the pointer, grows
  a little and brightens (`motion-respond`, transform and colour), settling back on leave. Its count
  (`SidebarMenuBadge placement="rail"`) sits on the icon's top-right corner in the brand's fill.
- **A menu's one call to act** is `DropdownMenuItem variant="primary"`, filled in the brand and
  first in the menu (Restart to update in the account menu). One per menu, and only while it
  waits on a click; every other item stays plain.
- **File icons are VS Code's.** `FileType` (`components/ui/file-type.tsx`) draws Material Icon
  Theme's icon for a type by default (`variant="icon"`, the icons in `file-type-icons.ts`), the
  set a vault's developers know from their editor, and a folder (`open` or shut) comes from the
  same set. ReUI's page variants (`outline`, `solid`, `light`, `mono`) remain for a larger,
  labelled form. **Marks** (`composites/marks.tsx`) are what the app shows for the things it
  plugs into: a brand's own mark where there is a brand (Claude, Google, a PDF page), a lucide
  glyph where the thing is Holi's own, `Plug` for anything without one; `pluginMark(id)` is keyed
  by plugin id. A mark sits on an `IconTile` (`components/ui/icon-tile.tsx`).

## Motion

- **Every animation names one of four behaviours; anything that cannot, does not animate.**
  - **R, respond**: under the pointer or caret only, always a transition (`motion-respond`), so
    leaving reverses it. Every `Button` responds: its fill on hover, and a press sinks it to 97%
    so a click feels like one; an icon-only one's glyph grows to 110% and brightens from muted
    (the sidebar rail's icon buttons too). Both scales are `motion-safe:` only.
  - **A, arrive**: entering or leaving the layout, leaving faster than arriving: a popup grows out
    of its trigger and shrinks back (`motion-in-origin`, `motion-out-origin`), anything else fades
    in where it is (`motion-in-fade`, and out with `motion-out-fade`). The stock overlays use them
    in place of upstream's 100ms `tw-animate-css` classes: menus, popovers and hover cards grow
    from their trigger, a dialog grows from its centre, and its backdrop fades, and a view's headline rises into place
    (`motion-in-rise`; its fade alone under reduced motion). A view paged sideways comes in from
    the side it was paged towards (`motion-in-from-end`, `motion-in-from-start`; their fade alone
    under reduced motion), as the Calendar does on a swipe, once the next period is drawn so
    the slide never plays on the old one. An animation, not a transition,
    because Radix `Presence` waits for `animationend`. Two exceptions are transitions, so a second
    press mid-way reverses from where it is: a drawer's width, and a field that grows to its
    wrapped text (`motion-grow`, Mail's search).
  - **K, acknowledge**: one beat, once, for an act the user committed (`motion-ack-bloom|tick|flash|nudge`
    through `hooks/use-ack.ts`). Never blocks or queues; a repeat replays.
  - **F, in flight**: the only loops (`motion-pulse`, `motion-shimmer`, `motion-orbit`), bound to a
    real in-flight state.
- **The tokens** live in `index.css`'s Motion section: `--ease-settle`, `--ease-loop`, `--motion-respond`
  150ms, `-arrive` 300ms, `-pop` 180ms (a menu or tooltip growing from its trigger; it answers a
  click, so it is quicker than an arrival), `-leave` 190ms, `-ack` 800ms, `-inflight` 2400ms, and
  `--motion-stagger`, `--motion-slide`, `--ease-slide` in plain `:root`, because Tailwind
  tree-shakes `@theme` variables that only JavaScript reads. `lib/motion.ts` holds the JavaScript
  reads of the vocabulary (`prefersReducedMotion`). Names are by purpose, not size, so re-pacing is one edit.
- **Installed parts already animate; never retime them.** Yours goes through these utilities only:
  transform and opacity, never `transition-all`, never bounce, never a stagger on table rows or
  lists of 20+, at most one entrance per view, and `motion-reduce:` plus
  `MotionConfig reducedMotion="user"` where JavaScript drives it. This overrides the
  `transition-colors` / `duration-200` values the ReUI skill suggests.
- **Still on purpose:** document text; direct manipulation while it happens (motion applies to the
  release); anything on the path of input. Opening a note, switching tabs and closing a pane land
  at once: they are the most frequent acts, usually from the keyboard, and an exit only the
  closing side has reads as lag.
- **Reduced motion reduces, not removes:** F stops, A becomes instant, R and painting K survive.
- The board is ReUI's kanban, whose drag is dnd-kit's own sorting transition, left as shipped.

## Page baseline

New full screens (a settings page, a setup flow, an empty state) start from the onboarding
ritual's shape (`features/onboarding/`, `features/auth/sign-in.tsx`).

- **Rows, not cards.** A header, progress where there is a sequence, the stage, and a footer. The
  footer holds the screen's actions so a long list cannot push them off the bottom: Back (a ghost
  `Button` with `ArrowLeft`) at the start; the one primary action, a `Button` with `ArrowRight`, at
  the end, with a `Kbd` hint where Enter runs it. The stage between is the scroller.
- **The page is the surface.** No card around a screen's content. A list of options is one stacked
  ReUI `Frame` (`components/ui/frame.tsx`), its rows the panels; a page has one container family,
  and never a `Card` inside a `Frame` or the reverse.
- **Widths by content:** prose and a single question centre in `max-w-xl`; a list takes
  `max-w-2xl`; a field is as wide as its longest likely value (`max-w-sm` for a name).
- **Spacing** is `gap-*` on the parent: `gap-1` to `gap-2` in a row, `gap-3` to `gap-4` between
  items, `gap-6` to `gap-8` between sections.
- **Headings:** each screen's title is `text-2xl font-semibold tracking-tight`, with one `text-sm`
  muted sentence under it saying why the screen asks what it asks. A card's title is
  `text-sm font-medium`. Chrome rows (sidebar, tree, vault switcher) are `text-nav`. A page of
  things is a plain list or table with hairline dividers, not a grid of cards.
- **Building blocks, one definition each:**
  - a setting or option row: `composites/setting-card` (a `FramePanel` with a mark on an
    `IconTile`, title, optional `Badge`, note, and the control at the end);
  - on or off: `Switch`; a box you tick: `Checkbox`; one choice among a few: `ToggleGroup`; a choice
    that switches a panel: `Tabs`; more than five, or a search: `Select` or `Command`;
  - a labelled control: `Field` (`components/ui/field.tsx`), vertical or horizontal;
  - a search with a scope: one `InputGroup`, the scope as a menu inside the field's end;
  - progress through a sequence: `Stepper` (`components/ui/stepper.tsx`), progress only, never a
    way to jump ahead;
  - a pane's row of controls: `composites/pane-toolbar` (one left edge for every plugin pane);
  - a state or category beside a name: `Badge`; a count in chrome is a `secondary` badge;
  - a tree: `components/ui/tree.tsx` over `@headless-tree/react`, calm (hover colour only, a
    folder opens at once). The file tree, the settings rail and History share it
    ([file-tree](features/file-tree.md)).
- **Doing the work last.** A flow that changes the world (creates a repo, writes files, sends
  something) collects every answer first and acts once, at the end, behind a button that names the
  act ("Create vault", not "Continue"). The act runs on a screen of its own that lists its real
  steps as they land; a failure goes back to the screen whose answer caused it, every other answer
  kept ([onboarding](features/onboarding.md)).
- **Copy** is short, plain and specific: a button is a verb and its object; a lede says why, not
  what; reassurance appears once per screen; British spelling in the interface, as in the docs.
- **A toast** is `toast` from `lib/toast` (sonner underneath), shown by the one `<Toaster />`
  (`components/ui/sonner`) the vault host mounts; never a hand-rolled status box. Its status is
  the icon alone (`text-success`, `-info`, `-warning`, `destructive`) on the neutral popover
  surface with foreground text: no tinted toast, no `richColors`. Leaving a toast puts focus back
  where it was only when focus was lost with it, never once the person moved it elsewhere
  (`patches/sonner@2.0.7.patch`; stock sonner took it back from whatever they had clicked into).
  **An error stays until the person closes it**, and so does a warning, which also says that
  something was not done. Both carry the close button, and `lib/toast` gives a call site no way to
  set another duration. A success, an info and a plain toast close by themselves, unless one
  offers an Undo that has to stay. An error with the same words as one that is shown is that one
  again: it comes to the front, and in front it stays as it is, so a loop cannot stack it. An error
  with an action always gets a toast of its own, because its action belongs to what failed; code that
  can raise the same one again, in a loop or because the person tries again, gives it an `id`,
  which makes it one toast. Three toasts show at a time and the older ones come back as those in
  front are closed. A long text scrolls inside its toast. Where the code that raised an error sees
  its cause end (a save that then landed, the activity read or the mail list refreshed again, an
  event card checked again or closed), it closes the error by its `id`; any other error stays,
  also after its cause has passed. Changing vault closes every toast. Alt+T (Option+T) moves the
  keyboard to the toasts. Closing a toast never closes the dialog or popover it lies over; while a
  modal dialog holds the keyboard, a toast is closed with the pointer.
  A dialog is
  `Dialog` or `AlertDialog`; a confirmation is `composites/confirm-dialog`.

### Dialogs and popovers

**Every dialog has one shape, and its look lives in `components/ui`.** `DialogContent` takes a
`size` (`sm` 420, `md` 480 by default, `lg` 640, `xl` 760, `nav` 960 by 760), each capped to the
window, and no className. Inside it, in order: `DialogHeader` (the `DialogTitle` in `type-title`, an
optional `DialogDescription`, then `actions` and the ✕), a `DialogBody` that scrolls and carries
the padding, and a `DialogFooter` when the dialog commits something. The footer is flush with the
dialog (no strip, no rule) and end-aligned: Cancel `ghost` first, the one primary last
(`destructive` when it throws work away); `start` holds a left-hand action (Back, Delete) and
`status` a line above the buttons (an error). A dialog that applies its changes as they are made
has no footer. A dialog has one visible way out: with a footer it is the footer's dismissing
button (Cancel, Close, Not now, Done), which every footer has, and the header draws no ✕; without
one it is the ✕. `DialogFooter` tells its `DialogContent` it is there, so no call site chooses.
Esc and the scrim close every dialog too. They and the ✕ all go through `onOpenChange`, so a
dialog that is busy blocks them at once. A confirmation is
`composites/confirm-dialog`, an `AlertDialog` at the `sm` width with the same flush footer.
A popover is `PopoverContent` at a `size` (`sm` 256, `md` 288 by default, `lg` 320, `xl` 416,
`2xl` 576, `fit` to its content, `trigger` to its trigger's width), its title `type-heading`. The
lint gate rejects any className on the overlay contents. Exceptions, each with its reason:

1. A palette (the command menu, the keyboard shortcuts) is `size="tall"`: a fixed height its
   list fills, so it does not jump as results filter. The command menu has no visible header
   and no ✕; its search field is its top and Esc closes it.
2. The lightbox is `size="media"`: a picture or a diagram at its own size.
3. The Holi wizard draws two columns edge to edge (its steps and the page), so it has no header,
   body or footer; its ✕ sits at the top of the steps.
4. A popover that is a list or a menu (the tab switcher) is `variant="flush"`:
   its rows run to its edges.
5. The calendar's event card is `size="calendar"`: as tall as the window allows, beside the slot
   it came from.

### States

Every region that loads has all three, in the region, not as an overlay: loading (`Skeleton` rows the height of the real rows, `role="status"`), empty (`composites/empty-state`: a muted icon, one sentence, at most one action, saying why it is empty), and error (inline, where the data would be, `role="alert"`, with Retry; the user's place is kept).

That inline error is for a region with nothing else to show. Any other failure (an action that did not land, a refresh, a part of a view that did load) is an error toast, never a box printed where it failed: such a box pushes the content and cannot be dismissed. The control that failed may keep the failure as a destructive icon, with the message in its tooltip, until it next succeeds (Mail's Catch me up does).

## Drawers

Every sidebar panel (history, the last turn) is `composites/drawer-shell.tsx`. A drawer pushes: its
column's width transitions from 0 to its width at the slide pace, the same both ways, so a press
mid-slide reverses it. It is the one layout property animated outside CodeMirror, and it owns its
column rather than living in `react-resizable-panels`, which cannot animate a size. Each opens at
320px and resizes between 150 and 560 (`lib/drawer.ts`) by pointer (1:1, transition off) or arrow
keys, remembering its own width. The PDF viewer's sidebars are that library's DOM: they copy width,
motion, header and edge through the injected stylesheet and cannot resize.

## Per-vault theming

The paint-only whitelist and component ownership contract are recorded in
[ADR 0012](adr/0012-renderer-style-and-theme-contract.md).

- A vault re-skins colours and chrome, never layout, through a whitelisted token map in
  `.holi/settings/theme.css` (committed) and `.holi/settings/theme.local.css` (machine-local,
  overrides per token). The whitelist (`THEME_TOKENS` in `packages/shared/src/theme.ts`) is the
  colour tokens plus `radius`, `shadow-popover` and `shadow-dialog`. `selected-tab` is an
  optional contextual colour, not part of the required base palette. When supplied, it recolours
  selected top-bar tabs, including sticky tabs and split entries, and the focused split pane's
  hairline; absent the token, those remain foreground at 12% and `ring`, respectively.
- The file is CSS but is read as data: only `--<token>` declarations under
  `[data-theme='dark'|'light']` are parsed, each value validated. A value is a literal, `var()` of
  another colour token or a palette colour, or a `color-mix()` of two of those; a reference names
  only a colour, so it cannot reach spacing or size. A theme injects no CSS: no `url()`, comments or
  rule-breaking punctuation, so "no layout change" is structural.
- Seeded once, then the vault's: Holi never fills the file in again, and a token the file leaves
  out shows the built-in value.
- A third-party UI in a shadow root is themed by a token map, not restyled: the PDF viewer's
  palette is `var(--token)` strings (`plugins/pdf/renderer/pdf-viewer-config.ts`), which inherit
  across the shadow boundary.
- The renderer applies the resolved theme as custom properties on `<html>`
  (`state/vault-theme.ts`). Tokens outside the whitelist that a stock component reads, such as
  shadcn's `sidebar-*` set, point at whitelisted ones in `index.css`, so a theme reaches them too.
- Holi's default dark theme uses charcoal rather than near-black grounds, with lighter
  navigation chrome and raised surfaces. Foreground and muted text retain at least AA
  contrast on the document, sidebar and raised surfaces. Existing vault-owned theme files
  are preserved; the new page colour is used by new vaults and when restoring Holi's dark
  theme defaults.

## Rules

- State shows by background colour, not by borders or rings, except focus, above.
- Badges never have a border, and never pair text and background of the same hue. Use a readable solid state variant or `secondary`; do not recreate tinted or outlined badge styles at the call site.
- Only floating things (dialogs, menus, popovers, tooltips, toasts) get `--popover` and a shadow,
  in React and CodeMirror alike, and no border of their own.
- Tokens or nothing: no colour literal and no motion number at a call site.
- Text a person reads (a header, a label, a date) is never drawn at reduced opacity
  (`text-muted-foreground/70`): muted text is AA at full opacity, and opacity takes it below.
  Opacity is for icons and decorative marks.
- A question about one thing is asked where that thing is, leaving the rest of the app usable.

## Rejected

- Raw scoped CSS plus a sanitiser, or a token map with a raw-CSS escape hatch for themes: an
  injection surface, and "no layout" becomes best effort.
- A theme in `localStorage`: the agent cannot write it and it does not travel with the vault.
- Motion by convention without a lint rule: that is how the `transition-all` pile arose.
- Holi forks of shadcn and ReUI parts beside the stock ones (the retired `primitives/`): two
  Buttons, two Dialogs, and every fix made twice.
- A card around a whole screen: it framed the one thing on the page and added nothing the page did
  not already give.
- Creating the vault at the naming step: every later answer had to be written over a repo that
  already existed, and backing out left one behind.
- Theming the title bar: needs a custom title bar, which is a layout change.

## Code

- `apps/desktop/src/renderer/src/index.css`: tokens, the `icon-*` and `motion-*`
  utilities, glass and window rules.
- `apps/desktop/eslint.config.mjs`, `apps/desktop/design-system.lint.json`: the gate.
- `apps/desktop/src/renderer/src/components/ui/`, `components/ui/`, `composites/`.
- `apps/desktop/src/renderer/src/lib/motion.ts`, `hooks/use-ack.ts`, `lib/drawer.ts`,
  `composites/drawer-shell.tsx`.
- `apps/desktop/src/plugins/pdf/renderer/pdf-viewer-config.ts`.
- `packages/shared/src/theme.ts`: parse, whitelist, validate, merge.
- `apps/desktop/src/renderer/src/lib/__tests__/motion.test.ts`, `editor/__tests__/syntax-tokens.test.ts`, `apps/desktop/test/theme-tokens.test.ts`.
