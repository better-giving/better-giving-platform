# sort-header

Registry item `sort-header` (file: `components/sort-header.tsx`). Needs the `tokens` item, `react` and `lucide-react` (the marks). The plain-CSS look is `sort-header-css`. It sits in a `table` header cell, beside a `column-filter` funnel where the column has one.

A sortable column's header: one native button holding the label and a 12px mark, and beside it a status region that says the new sort. The component owns the cycle; the app owns the sort state and sorts the rows.

## API

`import { SortHeader, aria_sort, type SortDirection } from "./components/sort-header"`.

```tsx
const [sort, set_sort] = useState<{ key: Key; dir: SortDirection } | null>({ key: "submitted", dir: "desc" });
const dir = (key: Key) => (sort?.key === key ? sort.dir : null);
const on = (key: Key) => (next: SortDirection | null) => set_sort(next === null ? null : { key, dir: next });

<th scope="col" aria-sort={aria_sort(dir("org"))}>
  <SortHeader direction={dir("org")} on_sort={on("org")}>Legal organization name</SortHeader>
</th>
<th scope="col" aria-sort={aria_sort(dir("submitted"))}>
  <SortHeader direction={dir("submitted")} on_sort={on("submitted")} first_direction="desc">Submitted</SortHeader>
</th>
<th scope="col" className="num" aria-sort={aria_sort(dir("amount"))}>
  <SortHeader direction={dir("amount")} on_sort={on("amount")} align="end">Amount requested</SortHeader>
</th>
<th scope="col" aria-sort={aria_sort(dir("status"))}>
  <span className="inline-flex items-center-safe gap-2">
    <SortHeader direction={dir("status")} on_sort={on("status")}>Status</SortHeader>
    <ColumnFilter placement="header" … />
  </span>
</th>
<th scope="col">Reviewer</th>
```

- `direction` (required): `"asc"`, `"desc"` or `null`. `null` is unsorted: the table is sorted by another column, or by none.
- `on_sort(next)` (required): a press asks for the next step of the cycle, `next` being `"asc"`, `"desc"` or `null`. The cycle is none, then `first_direction`, then the opposite, then none again (with `cycle="two"`, never `null`). The app sorts the rows and passes `direction` back.
- `first_direction`: `"asc" | "desc"`, the first press's direction. `"desc"` for a column read newest or largest first (a date). Default `"asc"`.
- `cycle`: `"three" | "two"`. `"two"` is for a table that is always sorted: a press goes `first_direction`, then the opposite, then back, and `on_sort` never gets `null`, so keep a sort state that always holds a column (`on` above then never takes its `null` branch). The status region says "Sorted by …" and never "Sort cleared". Default `"three"`.
- `align`: `"start" | "end"`. `"end"` is a figure column (`num`): the mark goes before the label, so the label's end lines up with the figures under it. Default `"start"`.
- `disabled`: a load is in flight. The button is `aria-disabled`: it keeps focus, and a press (pointer, Enter or Space) does nothing. Default `false`.
- `children` (required): the label, a string; the announcement reads it.
- `aria_sort(direction)`: the header cell's `aria-sort`, `"ascending"`, `"descending"`, or `undefined` for `null`.

### Mounting

- One sort at a time: when a column takes the sort, every other column's `direction` goes back to `null`. The single sort state above does it.
- Only the sorted `th` carries `aria-sort` (`aria_sort` returns `undefined` for the others, so React writes none). The sorted ink is drawn from it: a sorted button in a cell without `aria-sort` stays gray.
- A column that cannot be sorted (Reviewer) keeps its plain text header: no button, no mark.
- Beside a column filter: wrap both in `<span className="inline-flex items-center-safe gap-2">`, the sort button first, the funnel after it. Under md the funnel is hidden and the filter is the toolbar trigger above the table (`column-filter`), so the cell holds the sort button alone.
- The component renders two siblings, the button and the status region.
- The component names its `th` by the label (`aria-labelledby`), so leave the `th` without `aria-label` or `aria-labelledby`. A `th` that has either keeps its own name, and the status region's text can then join it.

## Look

- The button: no fill, edge or padding; `text-sm` at 500 in every state, its label and mark in one ink.
- The mark is 12px wide, lucide's `chevrons-up-down` while unsorted (always shown, so the column reads as sortable), `arrow-up` sorted ascending, `arrow-down` descending. It sits 4px after the label, or 4px before it with `align="end"`. Its box is one line tall and the glyph is centred in it, so a label that wraps (a long label in the pinned first column) keeps the mark on its first line.
- Idle: `--gray-11`. Sorted (the cell's `aria-sort` is `ascending` or `descending`): `--accent-11`.
- Hover, only where the pointer can hover (`@media (hover: hover) and (pointer: fine)`): `--gray-12`, or `--accent-12` sorted, over `--duration-fast`.
- Pressed: the hover ink, 1px down.
- Focus: a 2px `--ring` outline 2px outside the button, on the button's own corner.
- Disabled: opacity .6 and a not-allowed cursor, no hover or press look; focus stays.
- The hit area runs 12px above and below the button, over the table's cell padding, and 4px at each side, so the funnel takes the last 2px of that area across an 8px gap. On a coarse pointer, the sort button adds 12px to the 8px gap from md up so the 44px filter target stays clear of the sort arrow.

## Accessibility

- A native `<button type="button">`, so Enter and Space press it; its name is the label alone. The mark is `aria-hidden`, and no hidden direction text goes in the button: the cell's `aria-sort` says the direction.
- Beside the button, outside its name, a `role="status"` region, visually hidden (`sr-only`) and empty on the first render. Once a press has landed (the `direction` it asked for has come back), it reads "Sorted by Submitted, descending", "Sorted by Submitted, ascending" or "Sort cleared". When another column takes the sort, the region empties.
- The status region is in the page from the start, so the first announcement is heard.
- The region sits inside the `th`, so the component sets the `th`'s `aria-labelledby` to the label, and the column header's name stays the label alone while the region holds text. A `th` that already has `aria-labelledby` or `aria-label` keeps its own.

## Theming

Reads `--gray-11`, `--gray-12`, `--accent-11`, `--accent-12`, `--ring` and `--radius`, so a theme or `.dark` recolors it.
