# combobox

Registry item `combobox` (files: `components/combobox.tsx`). Needs the `tokens` item (its `.selector-opt` draws the rows and their states), `react`, `@ark-ui/react` and `lucide-react`.

Pick one option from a long, grouped list with a search box. By default it draws its own surface (`surface`); you place it. It does not filter: pass the groups that match `query`, and put a no-match or failed message in a group.

## API

`import { Combobox, type Group, type Option } from "./components/combobox"`.

```tsx
<Combobox
  label="Currency"
  query={query}
  on_query={set_query}
  groups={[
    { id: "fiat", heading: "Currencies", options: [
      { value: "usd", label: "US dollar", meta: "United States", badge: "Fiat", mark: <Flag code="us" /> },
      { value: "old", label: "Old franc", meta: "No longer accepted", mark: <Flag code="fr" />, disabled: true },
    ] },
    { id: "none", heading: "Coins", message: `No match for "${query}"` },
  ]}
  value={value}
  on_change={(v) => { set_value(v); close(); }}
  status="2 results"
/>
```

- `label` (required): names the input for a reader and is never drawn. It is the placeholder when `placeholder` is not given.
- `query`, `on_query(q)` (required): the text in the search box. Typing calls `on_query`.
- `groups` (required): `{ id, heading, options?, message? }`. Pass the groups that match `query`; nothing is filtered here. A group draws only when it has options or a message.
- `value` (required): the picked option's value, or `null`. `on_change(value)` (required) gets the value of the row Enter or a click picked, the picked row again included; close the combobox there.
- `status`: text for a visually hidden polite live region ("3 results"). Mirror a group's `message` into it.
- `surface`: `"popover"` (default) draws the floating fill (`--popover`), a 1px `--hairline` edge, `--shadow-floating`, the card corner and a 4px inset; `"none"` draws none of that, for a host with its own surface.
- `id`: the input's id. `ref`: the input; it takes focus on mount and keeps it. `classes`: appended last, on the root.

`Option`: `{ value, label, meta?, badge?, mark, disabled? }`.
- `label`: line one, 14px weight 600.
- `meta`: line two, 12px; it may wrap.
- `badge`: a neutral chip at the end of line one (the badge stays on the first line when `meta` wraps); drawn only when set.
- `mark`: what the 32px slot at the start holds (a logo, a flag, a coin); the app draws it. The slot is `aria-hidden`.
- `disabled`: the row cannot be picked or highlighted.

`Group`: `{ id, heading, options?, message? }`.
- `heading`: 12px weight 600 gray-11, and the group's name.
- `message`: a line in the group's place, 14px gray-11: a no-match or a failed line. It describes the group (`aria-describedby`); mirror its text into `status`.

The combobox is always open: the host owns opening and closing (mount it to open, unmount it to close).

## Parts

- The search box is at least 42px (`--field-size`) and grows with the line, a `--input` edge on `--surface`, 10px of padding on every side, a 20px gray-11 search glyph and the input at 16px on a 20px line, weight 400. While open it draws the 2px `--ring` outline, as `field-css` does, and keeps focus.
- The list is 4px under the box and at most `min(30rem, 70vh)` tall; it scrolls inside and does not chain its scroll to the page.
- A row is at least 48px: the mark, the label and badge over the meta, and a 16px tick at the end whose space is always reserved and which only the picked row draws.

## States

- Open with an empty query: the picked row is highlighted. Typing puts the highlight on the first row.
- Picked: `aria-selected="true"` and `data-state="checked"` on the picked row alone, wherever the highlight is, `--secondary-active` and the tick. Highlighted: `--secondary-hover`. A row that is both uses `--secondary-active`. The meta line is gray-11 and steps to gray-12 on a highlighted or picked row.
- Disabled: `aria-disabled="true"`, gray-11 text, the mark in grayscale (a filter, never opacity), no pointer events, skipped by the arrow keys.
- Forced colors: both tints are repainted away, so the highlighted row draws a 2px `CanvasText` outline inside its edge.

## Keyboard

- ArrowUp and ArrowDown move the highlight and skip disabled rows; Home and End jump to the first and last row.
- Enter picks the highlighted row and calls `on_change`; the host then closes.
- Escape with a typed query clears it, stays open, and no other listener sees the key: it is stopped on `window` in the capture phase, before a dialog's own listener, and default-prevented, so a native `<dialog>` does not cancel either.
- Escape with an empty query is left alone: it is not default-prevented and bubbles, so a `keydown` listener of the host's, the registry's `dialog` and `sheet` (Ark) and a native `<dialog>` all close on it. A host that is none of those listens for `keydown` with `key === "Escape"` on an ancestor and closes there.
- Focus stays in the input; the highlighted row is `aria-activedescendant`.

## Accessibility

- The input is `role="combobox"` with `aria-expanded="true"`, `aria-autocomplete="list"` and `aria-controls` the `role="listbox"`.
- Each group is `role="group"` named by its heading; each row is `role="option"`.
- `status` is a polite live region. Give the host's open control `aria-haspopup="listbox"` and `aria-expanded`.

## Theming

Reads `--popover`, `--hairline`, `--shadow-floating`, `--input`, `--surface`, `--ring`, `--secondary-hover`, `--secondary-active`, `--gray-3`, `--gray-11`, `--gray-12`, `--radius` and `--radius-card`, so a theme or `.dark` recolors it. Rows are `.selector-opt`, from the `tokens` item's `components.css`. The combobox is not portaled and not positioned: place it (a popover, a sheet, a page) where it should sit.
