# radio-card

Registry item `radio-card` (file: `components/radio-card.tsx`). Needs the `tokens` item, `react` and `lucide-react`.

## API

`import { RadioCard, RadioCardGroup } from "./components/radio-card"`.

```tsx
<RadioCardGroup legend="Cause area" name="cause" error={errors.cause}>
  <RadioCard
    value="animals"
    title="Animals"
    description="Shelters and rescue"
    cover={<img src={animals_photo} alt="" />}
  />
  <RadioCard value="health" title="Health" description="Closed" cover={<img src={health_photo} alt="" />} disabled />
</RadioCardGroup>
```

- `RadioCardGroup`: a `<fieldset>` with its `<legend>` and the cards in a grid, four across and two under 640px.
  - `legend` (required), `name` (required): the name every card inside submits under.
  - `error`: the predicate under the group, lowercase with no full stop (`"required"`).
  - `classes`: appended last, on the fieldset. Every other prop is the fieldset's; ids you pass in `aria-describedby` are kept, and an error's id follows them.
- `RadioCard`: the card, the whole of it the target.
  - `title` (required): the card's name and the radio's accessible name.
  - `description`: the line under the title. It describes the radio and may hold block content, such as a short list. Keep it non-interactive: the invisible radio covers the whole card, so a link or button in it can never be pressed.
  - `cover` (required): the 4:3 picture, an `<img>` or `<svg>` filled edge to edge with `object-fit: cover`. Give an image `alt=""`: the title already names the choice.
  - `classes`: appended last, on the card. Every other prop is the radio's (`value`, `checked`, `defaultChecked`, `onChange`, `disabled`); inside a group it takes the group's `name`.

## States

- Rest: the `--card` fill, a 1px gray-7 edge, the card corner; hover darkens the edge to gray-8.
- Checked: a `--primary` edge with a 1px `--primary` ring beside it, which reads as 2px without moving the layout, and a 24px `--primary` badge with a `--primary-fg` check in the cover's top right.
- Focus-visible: a 2px `--ring` outline 2px outside the card, for keyboard focus only.
- Disabled: the `--gray-3` fill, gray-11 text, a half-opacity cover and the not-allowed cursor.
- Error (the group's `error`): every unchecked card takes the `--destructive` edge, kept under the pointer; a checked card keeps its checked edge and badge. The predicate sits under the grid in `--destructive-subtle-fg`.

## Accessibility

- A native radio lies over the whole card at full size, unseen, so a press anywhere checks it and the group behaves as native radios: one tab stop, the arrow keys move and check, a disabled card is skipped.
- The radio is named by the title through `aria-labelledby` and described by the description through `aria-describedby`, so a description with a list stays out of the name. Ids you pass in `aria-describedby` follow the description's.
- An `aria-label` inside the description is read in place of what it labels, so a labelled list there describes the radio by its label alone. Name such a list through `aria-labelledby`, as `AmountChips` does.
- The fieldset is named by its legend, and an error describes the fieldset once, after any ids you pass, and sets `aria-invalid` on every card's radio.

## Theming

Every color is a role or a gray step, so a theme or `.dark` recolors it. The plain-CSS look is `radio-card-css`.
