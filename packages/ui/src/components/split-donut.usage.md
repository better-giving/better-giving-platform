# split-donut

Registry item `split-donut` (file: `components/split-donut.tsx`). Needs the `tokens` item and `react`.

A 14px ring that shows how one whole is split into up to three parts. It goes inside a button or link, beside 14px text. It carries no text of its own: to show names and figures, use `split-bar`.

## API

`import { SplitDonut } from "./components/split-donut"`.

```tsx
<BareIconButton
  to="split"
  aria-label="Edit split: Card 25%, Bank transfer 50%, Crypto 25%"
  icon={<SplitDonut shares={[25, 50, 25]} />}
  size="xs-plus"
/>

<Button variant="secondary" to="split" aria-label="Edit split: Card 25%, Bank transfer 50%, Crypto 25%">
  <SplitDonut shares={[25, 50, 25]} />
  Split
</Button>
```

- `shares`: required, one to three numbers in any unit they share; each arc is its number over their sum. The place in the list sets the color: `--gray-9`, `--warning`, then `--success`.
- `classes`: appended last.

In a `bare-icon-button` use `size="xs-plus"`, which is 14px: that button draws its icon at its own size. In a `button` the ring keeps its 14px. Use a `secondary`, `ghost` or `outline` one: on a `primary`, `warning` or `success` button, the solid fill hides or blends with the arcs.

### Shares

- The arcs run clockwise from the top, 1px apart.
- A share of 0 or less draws nothing, and the ones after it keep their own color. Pass `[0, 40, 60]`, not `[40, 60]`, when the first part is empty.
- One share above 0 is a full ring with no gap.
- No arc is shorter than 2px, so a small share stays visible. What that adds comes off the largest arc.
- With no share above 0 the ring is empty, and so is a button that holds nothing else.

### States

While the button or link around it is hovered (where the pointer can hover) or pressed, each arc takes the hover step of its color. A control that is `disabled` or `aria-disabled="true"` leaves them at rest, and so does a ring outside a button or link.

## Accessibility

- The ring is `aria-hidden`. Give the control around it an `aria-label` that says what it does and lists every part with its percentage.
- The ring's colors have no legend. A `bare-icon-button` shows the names in its tooltip, to a mouse and to the keyboard. A touch screen opens no tooltip on a link or on a button with an `onClick`, and a `button` has none: there, put the names beside the ring or on the page the control opens.

## Theming

Reads `--gray-9`, `--warning`, `--success`, `--gray-10`, `--warning-hover` and `--success-hover` (so a theme or `.dark` recolors it), plus `--duration-fast`. Its size is in rem, so it follows the reader's browser font size as the text beside it does. The plain-CSS look is `split-donut-css`.
