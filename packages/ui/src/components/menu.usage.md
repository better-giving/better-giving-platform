# menu

Registry item `menu` (files: `components/menu.tsx`, `helpers/held-anchor.ts`, `helpers/theme-host.ts`). Needs the `tokens` item, the `tooltip` item (for the shared popup motion in `components/popup.ts`), `react`, `react-router` and `@ark-ui/react`.

A dropdown of actions: a row's "more", an account button's menu, and a list of checkbox rows ticked one after another (a column filter's values). Not a select (that picks one value in a form) and not navigation (a `nav-list` is).

## API

`import { Menu, MenuItem, MenuCheckboxItem, MenuGroup, MenuHeader, MenuScroller, MenuSeparator } from "./components/menu"`.

```tsx
<Menu
  trigger={
    <BareIconButton aria-label="More actions for Spring clean-up fund" icon={<Ellipsis />} size="sm" />
  }
>
  <MenuItem value="edit" icon={<Pencil />} to="/campaigns/spring/edit">Edit</MenuItem>
  <MenuItem value="duplicate" icon={<Copy />} onSelect={duplicate}>Duplicate</MenuItem>
  <MenuItem value="archive" icon={<Archive />} disabled>Archive</MenuItem>
  <MenuSeparator />
  <MenuItem value="delete" icon={<Trash />} destructive onSelect={confirm_delete}>Delete campaign</MenuItem>
</Menu>

<Menu placement="top-start" trigger={<button type="button" className="account">…</button>}>
  <MenuHeader title="Amara Lindqvist" meta="amara@example.org" />
  <MenuSeparator />
  <MenuItem value="settings" icon={<Settings />} href="/settings">Account settings</MenuItem>
  <MenuItem value="out" icon={<LogOut />} onSelect={log_out}>Log out</MenuItem>
</Menu>

<Menu
  placement="bottom-start"
  close_on_select={false}
  trigger={<BareIconButton aria-label="Status filter: Active" aria-haspopup="menu" icon={<Funnel />} size="sm" />}
>
  <MenuCheckboxItem value="all" checked={all_state} on_checked_change={select_all}>All statuses</MenuCheckboxItem>
  <MenuSeparator />
  <MenuScroller>
    {options.map((o) => (
      <MenuCheckboxItem key={o.value} value={o.value} checked={selected.includes(o.value)}
        on_checked_change={(next) => toggle(o.value, next)}>{o.label}</MenuCheckboxItem>
    ))}
  </MenuScroller>
</Menu>
```

`Menu`:

- `trigger` (required): one element that opens the menu and spreads the props it is given onto its `<button>`: a `BareIconButton` (the row's 16px "more", from the `bare-icon-button` item), a `Button`, an `Avatar as="button"`. It gets `aria-haspopup="menu"`, `aria-expanded` and `aria-controls`, so a bare icon button or a button draws its held-open look while the menu shows. Name a trigger that repeats per row after its row: "More actions for <name>". The panel is named by the trigger, unless `label` names it.
- `children`: `MenuItem`, `MenuCheckboxItem`, `MenuGroup`, `MenuScroller`, `MenuSeparator`, `MenuHeader`.
- `placement`: `"bottom-end" | "bottom-start" | "top-start" | "top-end"`, default `"bottom-end"`: under a row's trigger, its end on the trigger's end. `top-start` opens above a sidebar's account button. The panel sits 4px from the trigger and flips or shifts to stay in the viewport.
- `hold_place`: default `false`. The open panel stays where it opened while the page around its trigger changes, for a list whose ticks move the trigger (a column filter's). It follows the reader's scroll, and goes back to its trigger when the window changes size and each time it opens.
- `anchor`: a ref to an element whose two side edges the panel takes, 4px under it, in place of the trigger's: a row of actions on a phone, whose menu runs as wide as the row (`page-header`). The panel is exactly that wide, so a long label wraps in it. If the anchor is set or cleared while the menu is open, the panel moves to match. Without it the panel is as wide as its rows, between 12rem and 20rem.
- `open` and `onOpenChange(open)`: controlled. Without them the menu keeps its own state.
- `close_on_select`: default `true`, the menu closes after a row is chosen. `false` keeps it open, for a list of `MenuCheckboxItem`s ticked one after another; Escape, Tab and a click outside still close it.
- `label`: the panel's name in place of the trigger's, for a trigger named for its value: a button named "Greenfield Food Bank, switch organization" opens a panel named "Switch organization".
- `classes`: appended last, on the panel.
- `ref`: the trigger's button.

`MenuItem`:

- `value` (required): unique in the menu.
- `children`: the label. It wraps; the icon stays on the label's first line (the `tokens` item's `lead-1lh` box).
- `icon`: a lucide glyph element, drawn 16px in `--gray-11`.
- `onSelect`: what the row does. The menu closes after it. Inside a surface that closes behind a chosen row (the `app-shell` drawer provides `MenuAfterClose`), a row that is no link runs it once that surface has closed. On a `to` or `href` row it runs on a click and on Enter or Space alike, right away rather than after that surface has closed.
- `to` (react-router `Link`, needs a router above it) or `href` (a plain `<a>`): the row is the link itself, so it gets the menu's keyboard handling and a middle click opens a tab. Enter (and Space) on a highlighted `to` row navigates through the router like a click, with no page load; an `href` row loads the page.
- `destructive`: a delete or a removal, in `--destructive-subtle-fg` (the glyph too), highlighted on `--destructive-subtle`. Put it last, after a separator, and let it open a confirm step.
- `disabled`: opacity .6, a not-allowed cursor; the arrow keys and typeahead skip it and a click does nothing. It keeps its place, so the menu does not reshuffle when an action becomes available.
- `classes`: appended last.

`MenuCheckboxItem`: a row with a checkbox, a `menuitemcheckbox`.

- `value` (required): unique in the menu. Typeahead matches the label when it is text, not the value.
- `checked` (required): `true`, `false` or `"mixed"`, for a top row over a partly ticked set ("All statuses" while some are ticked). Ark knows only true and false, so the row sets `aria-checked="mixed"` itself and the box is `indeterminate`.
- `on_checked_change(next)` (required): `next` is `true` from unticked or mixed, `false` from ticked. The app owns the selection and passes the new `checked` back.
- `children`: the label. It wraps; the box stays on its first line.
- `classes`: appended last.

The box is the `tokens` item's `checkbox` look, 16px, 12px before the label, `aria-hidden`, read-only and out of the tab order: the row takes the click and is the control. The row has the `MenuItem`'s metrics and highlight; a ticked row is not tinted, since the box carries the state and a tint would read as the highlight.

`MenuScroller`: wraps the rows of a long list, which scroll inside the panel (a grid, rows 2px apart, a thin scrollbar, its scroll kept from the page) while the rows before it, such as an All row and a separator, stay put. A 1px `--hairline` shows at its top while rows are scrolled under it and is transparent otherwise, the 1px kept, so nothing moves. A browser without scroll timelines draws it all the time. Under forced colors it is always on too, except after a `MenuSeparator`, whose own line marks the edge there. The arrow keys, Home, End and typeahead bring the row they highlight into view; the pointer's highlight scrolls nothing. Put it last in the panel. A list longer than about 30 values is no menu: use `multi-select`.

`MenuGroup`: rows under a label (`label`, xs, semibold, `--gray-11`), a `role="group"` named by it. A group straight after another needs no separator: its label sits 20px under the last row.

`MenuHeader`: text at the top that is not a row, such as who is signed in: `title` (sm, semibold) and `meta` (xs, `--gray-11`), each truncated to one line. The arrow keys pass over it, and its text is the panel's accessible description.

`MenuSeparator`: a separator that is room and draws nothing: with the rows' own 2px on each side the groups sit 20px apart, 28px on a coarse pointer, where the rows are taller. A screen reader still meets a separator. Forced colors draw a 1px line through its middle.

## Look

The panel is the floating shell: `--popover`, a 1px `--hairline` edge, `--shadow-floating`, the 12px card corner, 8px inside, rows 2px apart. It is at least 12rem wide and at most 20rem, and never wider than the viewport less 16px; at most 24rem tall, and never taller than the viewport less 16px. Past that a `MenuScroller` in it scrolls, or, without one, the panel itself does. A row is 36px tall at least (44px where the pointer is coarse), 8px inside, 14px at weight 500 in `--gray-12`, the glyph 8px before the label (a checkbox row's box 12px). A highlighted row fills `--gray-4`. The panel scales and fades in over `--duration-fast`, and still under `prefers-reduced-motion`.

## In a portal

The panel always renders in a portal, so a card's `overflow: hidden` never clips it: in the nearest element above the trigger that sets a theme (`data-theme`, `.dark` or `.light`) or is an open modal dialog (`aria-modal="true"`: a `Modal` box, a sheet, an app shell's drawer), else at the end of `<body>`, and positioned `fixed`. It keeps the trigger's theme that way, and a modal that hides the rest of the page from the reader and the pointer does not hide the panel. Inside a `Modal` the panel still floats free of the box: the box is centred by its margins, not a transform, so it is not the panel's containing block and its scroll does not clip it. A box of your own that holds a menu needs the same: a `transform`, `translate` or `scale` on it clips the panel.

## Accessibility

- The panel is `role="menu"`, its rows `menuitem`s (`menuitemcheckbox`es for `MenuCheckboxItem`, with `aria-checked` `true`, `false` or `mixed`); focus stays on the panel and the highlighted row is its `aria-activedescendant`.
- Opened from the keyboard (Enter, Space or ArrowDown on the trigger) the first row is highlighted. ArrowDown and ArrowUp move the highlight, Home and End jump to the first and last row, and every one of them skips a disabled row. Typing a label's first letters highlights it ("ar" highlights Archive). Enter and Space select, and toggle a checkbox row. Escape and Tab close the menu and put focus back on the trigger; so does a selection, unless `close_on_select` is `false`.
- The keyboard's highlight also draws the 2px `--ring` outline 2px inside the row; the pointer's draws only the fill.
- A `MenuHeader` is not a row, so a screen reader's menu mode skips it: its text (the name and the email or organization) is the panel's description (`aria-describedby`), read as the menu opens.
- Glyphs are `aria-hidden`; the label is the name.
- Under forced colors a highlighted row, by the pointer or the keys, draws a 2px `CanvasText` ring 2px inside in place of its fill, as the `select` item's options do.

## Theming

Reads `--popover`, `--hairline`, `--shadow-floating`, `--radius-card`, `--radius`, `--gray-4`, `--gray-11`, `--gray-12`, `--destructive-subtle`, `--destructive-subtle-fg` and `--ring`, which alias scale steps, so a theme or `.dark` recolors it.
