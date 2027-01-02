# column-filter

Registry item `column-filter` (file: `components/column-filter.tsx`). Needs the `tokens` item, the `menu` item (the list), the `bare-icon-button` item (the header funnel), `react` and `lucide-react`. The plain-CSS look is `column-filter-css`. Hold the selection with the `filter-params` helper, and show it above the table with `filter-chips`.

A table column's filter: a funnel in the column's header that opens a list of checkbox rows under an "All" row. Every tick applies at once, so the list stays open while the reader ticks one value after another. For a column with more than about 30 values, use `multi-select` above the table instead.

The app owns the selection; the component draws it.

## API

`import { ColumnFilter } from "./components/column-filter"`.

```tsx
<th scope="col" abbr="Status" aria-label="Status">
  <span className="inline-flex items-center-safe gap-1">
    Status
    <ColumnFilter
      id="status"
      options={STATUS}
      selected={status}
      all_label="All statuses"
      all_state={status.length === STATUS.length ? true : "mixed"}
      on_all={() => set_status(select_all(status, STATUS, STATUS_DEFAULT))}
      on_toggle={(v, next) => set_status(toggle_value(status, v, next, STATUS, STATUS_DEFAULT))}
      aria_label={filter_name("Status", status, STATUS, "All statuses")}
      active={!same(status, STATUS_DEFAULT)}
    />
  </span>
</th>
```

- `id` (required): written as `data-filter-trigger` on the trigger, so the app can find the funnel for a focus handoff (`FilterChips`' `fallback_focus`).
- `options` (required): `{ value, label }[]`, the rows in order.
- `selected` (required): the ticked values.
- `all_label` (required): the top row's label, `"All statuses"`.
- `all_state` (required): the top row's box, `true`, `false` or `"mixed"`.
- `on_all()` (required): the top row was chosen.
- `on_toggle(value, next)` (required): a value row was ticked (`next` is `true`) or unticked (`false`).
- `aria_label` (required): the trigger's accessible name, carrying the value: `"Status filter: Awaiting payment, Failed"`. `filter_name` builds it.
- `active` (required): the filter is off its default; the funnel draws active.
- `disabled`: no list opens. For a load on a screen whose ticks cannot build on the newest selection (*Loading*, below). Default `false`.

### Mounting

Mount one per filter, in its column's header cell, at every width. On a phone the same table scrolls sideways inside its frame (`TableScroll`, from the `table` item) and the funnels scroll with their columns, so there is no second set of filters above it. The `filter-chips` row sits above the table.

## Selection rules

These are the app's, through `filter-params`; the component calls back and draws what it is given.

- A tick applies at once: run `toggle_value` in `on_toggle` and pass the new `selected` back.
- Unticking the last value snaps back to the default (`toggle_value` does it), so the table is never empty by accident.
- The top row over a partial set is `"mixed"`. When the default is "all" (an empty selection), the top row is ticked only when nothing else is: `all_state={selected.length === 0}`.
- The top row selects every value, or returns to the default when every value is already ticked (`select_all`).

## States

- Closed: the funnel is a `BareIconButton` size `xs` (a 12px lucide `funnel`, no larger than the 14px header label beside it; its hit area is `--ds-hit-target`) in gray-11, with no hover or focus tooltip (`tip={false}`): `aria_label` names it for assistive technology without adding a popup that looks like the menu itself. It does not show the value; the chips carry it.
- Active (`active`): the funnel takes accent-11 ink and a filled glyph (`is_active`), kept on hover.
- Open: the funnel is held open (`aria-expanded`), in accent-11 and hollow. The list is a `Menu` panel opened `bottom-start`, 4px under the trigger: the All row, a `MenuSeparator`, then a `MenuScroller` with one `MenuCheckboxItem` per option. It stays where it opened (`hold_place` on the `Menu`): the chips row a first tick brings in above the table moves the trigger, not the list, so a second press at the same point lands on the same row. A scroll the reader did not make leaves it in place too: a page left with fewer rows is pulled back to its new end, and a browser scrolls to keep the rows in view (scroll anchoring). The list moves with the reader's own scroll, and is placed afresh when the window resizes and each time it opens.
- Partly ticked: the All row's box is indeterminate, its `aria-checked` `"mixed"`.
- Keyboard focus in the list: the highlighted row fills gray-4 and draws a 2px `--ring` 2px inside; the pointer's highlight draws the fill alone.
- Long list: past 24rem the rows scroll inside the panel while the All row and the separator stay put.
- Loading: leave the trigger enabled, so the list opens during a load, on a screen where two things hold. Every tick builds on the newest selection, across every filter on the table: the URL recipe below does this. A load that fails puts back the selection the rows show: in react-router a loader that throws still moves to the new URL and shows the route's error boundary, so the app catches the failure and goes back to the last loaded search. A screen that cannot do both passes `disabled` during a load.
- Disabled (`disabled`): the trigger is `aria-disabled`, at opacity .6 with a not-allowed cursor. It keeps focus and its `aria_label`, so a reader can still hear what it is, but no list opens from it by click or key. A list already open stays open and live, so a second tick builds on the first.

## Accessibility

- The trigger is a menu button: `aria-haspopup="menu"`, `aria-expanded` and `aria-controls`, named by `aria_label`, `{Name} filter: {values}`, which lists up to two values by label, then `"{n} selected"`, and the all-label for none or every value. It opens no hover or focus tooltip (`tip={false}`).
- The header cell takes the column's label alone in `aria-label`, and the same text in `abbr`, the short name a screen reader can read with each cell under it. Without `aria-label` the cell is named from all it holds, the funnel included: "Status Status filter: Awaiting payment, Failed". A cell with a `SortHeader` is named by that component, so it takes `abbr` alone.
- Each row is a `menuitemcheckbox` with `aria-checked` `true`, `false` or `mixed`; the box is `aria-hidden` and the row is the control.
- Enter, Space or ArrowDown on the trigger opens the list on the All row. Space and Enter toggle the highlighted row and the list stays open.
- ArrowDown and ArrowUp move the highlight, Home and End jump to the first and last row, and typing a label's first letters highlights it.
- Escape and Tab close the list and put focus back on the trigger; so does a click outside.
- The keyboard's highlight draws a 2px `--ring` inside the row; the pointer's draws only the fill.
- The funnel's glyph is `aria-hidden`.

## URL recipe

Filters live in the URL, so a filtered view can be linked and Load more keeps it. With react-router:

- Filters are comma lists, defaults left out: `?status=pending,failed&method=card,wallet`. Read each with `parse_filter(params.get("status"), STATUS, STATUS_DEFAULT)` and write it with `filter_param`, which returns `null` for the default (delete the param), `"all"` for every value, or the list.
- A tick or a chip's × builds the next params, deletes `cursor`, and calls `set_params(p, { replace: true, preventScrollReset: true })`.
- While a navigation is in flight, read the pending location's search (`useNavigation().location`) instead of the one on screen, so two quick ticks build on each other.
- Load more copies the current params and adds `cursor`.
- Action links on a row carry `search`, so a modal they open returns to the same list when it closes.

```ts
const [committed, set_params] = useSearchParams();
const { state, location } = useNavigation();
const here = useLocation();
const params =
  state !== "idle" && location?.pathname === here.pathname
    ? new URLSearchParams(location.search)
    : committed;
const status = parse_filter(params.get("status"), STATUS, STATUS_DEFAULT);

const set_status = (next: Status[]) => {
  const p = new URLSearchParams(params);
  const v = filter_param(next, STATUS, STATUS_DEFAULT);
  if (v === null) p.delete("status");
  else p.set("status", v);
  p.delete("cursor");
  set_params(p, { replace: true, preventScrollReset: true });
};
```

## Theming

Reads the roles its parts read: `--gray-4`, `--gray-5`, `--gray-11`, `--gray-12`, `--accent-11`, `--ring`, `--popover`, `--hairline` and the buttons' own. A theme or `.dark` recolors it.

## Migrating from 1.x

2.0.0 has one trigger per filter, the header funnel, shown at every width. 1.x also had a button above the table for narrow screens.

- Delete `placement` and `name` from every `ColumnFilter`; both are type errors now.
- Delete the `placement="toolbar"` instances and the row that held them. An empty row still takes a gap.
- A list with no column headers, such as a list of cards, has no header for the funnel. Filter it with a `Menu` of `MenuCheckboxItem` rows on a `Button` above the list, with `close_on_select={false}` and `hold_place` so it stays open and in place through several choices.
- Update `sort-header` to 1.1.2 and `table` to 1.3.3 with it. On a phone, the first keeps a sort button clear of the funnel's touch area, and the second scrolls a focused funnel out from under the pinned first column.
- Keep the table in `TableScroll`, so it scrolls sideways in its frame on a phone and every funnel can be reached.
- A `fallback_focus` that picked the trigger on screen can return the filter's one funnel (`filter-chips`, *The `fallback_focus` contract*).
