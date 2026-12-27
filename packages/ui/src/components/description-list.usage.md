# description-list

Registry item `description-list` (file: `components/description-list.tsx`). Needs the `tokens` item and `react`. The plain-CSS look is `description-list-css`.

## API

`import { DescriptionList } from "./components/description-list"`. Key-value facts for one item (a gift, a payout). It renders a real `<dl>`; each row is a `div` holding one `dt` and one `dd`.

```tsx
<DescriptionList
  items={[
    { term: "Expected payout", value: "Friday 22 Nov 2026" },
    { term: "Reference", value: "po_01JD4N7Q2XK8M5T3VWB9ERZGHC", mono: true,
      action: <BareIconButton aria-label="Copy payout reference" icon={<Copy />} size="sm" onClick={copy} /> },
    { term: "Payout account", value: "Chase Business Checking ending 0421",
      action: <TextButton tone="primary">Edit<span className="sr-only"> payout account</span></TextButton> },
    { term: "Tax receipt number", action: <TextButton tone="primary">Add<span className="sr-only"> tax receipt number</span></TextButton> },
  ]}
/>
```

- `items` (required): `{ term, value?, action?, mono? }` in order.
  - `term`: what the fact is, a string.
  - `value`: the fact, any node. `undefined`, `null` and `""` read as `empty_label`, in gray-11, and the action stays.
  - `action`: use the `bare-icon-button` item (an icon action) or the `text-button` item (a text action). It sits at the value's end, in a box one line tall, so it stays on the value's first line when the value wraps.
  - `mono`: the value in the mono face (an id, a key, a reference).
- `columns`: `1` (the default) is the ruled row; `2` is two columns from 768px and one below, the term over the value, no rules.
- `empty_label`: what an empty value reads as, default `"Not set"`.
- `classes`: appended last, on the `<dl>`.

## States

- Default: each row is a 160px term column and the value, 24px apart, from 640px; under it the term is over the value, 4px apart. Each row has 12px of padding above and below, with a hairline between rows: the first row has no rule or padding above it, the last no padding below. The rules stay because values wrap and carry actions, so spacing alone cannot separate the rows.
- Type is 14px on 20px. Terms are gray-11 at weight 500, values gray-12. A value that wraps wraps inside its column, and a long unbroken string breaks.
- A trailing action (copy, Edit, Add) sits one line tall on the value's first line. An icon-only action is named for its row (`aria-label="Copy gift ID"`); a text action carries a visually hidden suffix (`Edit<span className="sr-only"> receipt email</span>`), so a screen reader hears which row it edits.
- An empty value reads `Not set` in gray-11, never blank. `Add` takes the place of `Edit`.
- `columns={2}`: 20px between rows and 40px between columns, no rules, no padding. Use it in a wide card, and the default layout in a sheet. A row beside a taller neighbour grows to its height, and its term and value stay at the top, 4px apart.

## Accessibility

A real description list: `dt` and `dd` are exposed as term and definition pairs, and a screen reader says how many terms there are. Put the heading that names the facts above it (a card's `h2`) and label the list with it if it stands alone.

## Theming

Every color is a role: `--gray-11`, `--gray-12`, `--hairline`. A theme or `.dark` recolors it.
