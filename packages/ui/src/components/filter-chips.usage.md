# filter-chips

Registry item `filter-chips` (file: `components/filter-chips.tsx`). Needs the `tokens` item, the `bare-icon-button` item (each chip's ×), the `text-button` item (Clear filters), `react` and `lucide-react`. The plain-CSS look is `filter-chips-css`. Derive the chips with the `filter-params` helper.

The filters a table is narrowed by, shown above it as removable chips, then Clear filters. A filter on its default shows no chip, so a table on its defaults shows no row at all.

## API

`import { FilterChips } from "./components/filter-chips"`.

```tsx
const chips = filter_chips([
  { group: "status", label: "Status", options: STATUS, selected: status,
    default_sel: STATUS_DEFAULT, all_label: "All statuses" },
  { group: "method", label: "Method", options: METHOD, selected: method,
    default_sel: METHOD_DEFAULT, all_label: "All methods" },
]);

<FilterChips
  chips={chips}
  on_remove={(i) => {
    const c = chips[i];
    if (c.group === "status") set_status(without_value(status, c.value, STATUS_DEFAULT));
    else set_method(without_value(method, c.value, METHOD_DEFAULT));
  }}
  on_clear={() => { set_status(STATUS_DEFAULT); set_method(METHOD_DEFAULT); }}
  fallback_focus={() => status_control()}
/>
```

- `chips` (required): `{ group, value, label, prefix?, name }` in order. `filter_chips` from `helpers/filter-params.ts` builds them; a chip you build by hand follows the same rules (below).
- `on_remove(index)` (required): the × of `chips[index]`. Drop `value` from its group, or reset the group when `value` is `null`: `without_value` does both, and an emptied group returns to its default.
- `on_clear()` (required): every filter back to its default.
- `fallback_focus()` (required): the filter control on screen, or `null`. See the contract below.
- `label`: the group's accessible name, default `"Active filters"`.
- `classes`: appended last, on the group. The root carries no margin; place it with `classes`.

The app owns the selection; the component draws it.

## Chip rules

These are `filter_chips`'s rules:

- A group on its default has no chip. While every group is on its default, `chips` is empty and the component renders nothing, so there is no empty row.
- Groups come in the order given (Status chips, then Method chips), and values in option order.
- The first chip of each group carries the group's name, `"Status:"`, at weight 400 in gray-11. The others are the value alone.
- Every value selected is one chip, `"Status: All statuses"`.
- 4 values or more (`COLLAPSE_AT`) are one chip, `"Status: 4 selected"`.
- The All and collapsed chips have `value: null`, so their × resets the whole group.
- Once a group is off its default, a default value it still holds gets a chip too ("Paid" shows once Status is `paid,failed`), so every ticked value is visible.
- The × is named `"Remove filter: {name}"`: the value's label, or the whole chip's text for an All or collapsed chip (`"Remove filter: Status: 4 selected"`).

## States and look

- The row: `role="group"` named by `label`, the chips, then Clear filters last. It wraps, 8px apart. At 375 Clear filters may sit on a line of its own.
- A chip: a `span` at least 28px tall, a 1px `--hairline` edge on `--gray-3`, the 6px control corner, 12px of padding at the start and 8px at the end, its text and × 8px apart, 14px at weight 500 in gray-12. A value wider than the row wraps inside the chip, the × beside its first line, so the whole value stays readable and the × on screen. It is a rounded rectangle, never a pill, so it does not read as a status badge in the table.
- The ×: `BareIconButton` size `xs` (a 12px `x` glyph in a 24px hit area, 44px on a coarse pointer) with no tooltip: the chip's text already names it.
- Clear filters: `TextButton` tone `primary`, size `sm`, with `data-clear`. A bordered button beside chips would read as another chip.

## Focus handoff

A × removes its own chip, and Clear filters removes the whole row, so focus would drop to the page. The component moves it:

- After a ×, focus goes to the × of the chip that now sits at the same index. With no chip there, it goes to Clear filters; with no row left, to `fallback_focus()`.
- The move waits for the re-render: it runs once the chips the app passes change, so the target is the new chip, not the one being removed. The move runs at the next chip change only if the pressed × is gone and focus is on the page; otherwise it is dropped, so an `on_remove` that changes no chip, or a reader who moves focus before a slow apply lands, keeps focus where it is.
- Clear filters calls `fallback_focus()` and focuses what it returns before it runs `on_clear`, as the button is about to go.

### The `fallback_focus` contract

Return a filter control that is still there once the chips are gone, such as the first filter's header funnel. On a phone, focus scrolls the table's frame to bring the funnel into view.

```ts
const status_control = () =>
  document.querySelector<HTMLElement>("[data-filter-trigger=status]");
```

It is called at the moment of the move, never during render, so it can query the DOM. Return `null` only when there is truly nothing to focus; focus then stays where the browser leaves it.

## Theming

Every color is a role: `--gray-3`, `--gray-11`, `--gray-12`, `--hairline`, and the buttons' own. A theme or `.dark` recolors it.
