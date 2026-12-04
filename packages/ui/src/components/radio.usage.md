# radio

Registry item `radio` (file: `components/radio.tsx`). Needs the `tokens` item (2.1.0 or later, for the `radio` utility) and `react`.

## API

`import { Radio, RadioGroup } from "./components/radio"`.

```tsx
<RadioGroup legend="How should we send your receipt?" name="receipt" error={errors.receipt}>
  <Radio value="email" defaultChecked>Email</Radio>
  <Radio value="post">Postal mail</Radio>
  <Radio value="text" disabled>Text message</Radio>
</RadioGroup>
```

- `RadioGroup`: a `<fieldset>` with its `<legend>`.
  - `legend` (required): the question the group asks. `name` (required): the name every radio inside submits under.
  - `error`: the predicate under the group, lowercase with no full stop (`"required"`).
  - `classes`: appended last, on the fieldset. Every other prop is the fieldset's; ids you pass in `aria-describedby` are kept, and an error's id follows them.
- `Radio`: a native radio in its own `<label>`.
  - `children` (required): the words beside the circle, which are its accessible name.
  - Inside a `RadioGroup` it takes the group's `name`; a `name` of its own wins. `classes` is appended last, on the label. Every other prop is the input's (`value`, `checked`, `defaultChecked`, `onChange`, `disabled`).

## States

- Unchecked: a 16px circle, `--surface` fill, `--input` edge; hover darkens the edge to `--input-hover`.
- Checked: a 10px `--primary` dot.
- Disabled: `--gray-3` fill and a `--hairline` edge, as the checkbox; a checked dot mutes to gray-11, and so does the text.
- Error: every radio in the group takes the `--destructive` edge, which hover leaves alone, and the predicate shows once under the group.
- Focus-visible: a 2px `--ring` outline with no offset, for keyboard focus only.

## Accessibility

- Native radios sharing a name: the group is one tab stop, on the checked radio or the first when none is, and the arrow keys move and check, skipping a disabled radio.
- The fieldset is named by its legend; each radio by its own text.
- A refused group is one decision: the fieldset is described by the predicate once, after any ids you pass, and each radio carries `aria-invalid`.
- Each row is at least 24px tall, the minimum target size.

## Theming

The circle and dot are the `radio` utility from `tokens`; the row is 14px text with a 16px gap. Every color is a role, so a theme or `.dark` recolors it. The plain-CSS look is `radio-css`.
