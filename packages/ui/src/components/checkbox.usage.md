# checkbox

Registry item `checkbox` (file: `components/checkbox.tsx`). Needs the `tokens` item (2.15.0 or later, for the disabled look on `aria-disabled` and the error line) and `react`.

## API

`import { Checkbox } from "./components/checkbox"`.

```tsx
<Checkbox name="receipt" defaultChecked>Email me a receipt</Checkbox>
<Checkbox indeterminate={some && !all} checked={all} onChange={toggle_all}>All gifts</Checkbox>
<Checkbox name="terms" error={errors.terms}>I agree to the terms</Checkbox>
```

- `children` (required): the words beside the box. They sit in the same `<label>` as the input, so they are its accessible name and part of its target.
- `indeterminate`: the mixed state of a "select all" over a partial set. The box shows a bar and reads as mixed. A press makes the browser check the box and drop the mixed state; pass `false` on that change so the next render agrees.
- `error`: the predicate under the row, lowercase with no full stop (`"required"`).
- `classes`: appended last, on the root. `ref` and every other prop are the native input's.

## A group refused as a whole

"Choose at least one" is failed by every box together, so no single box is wrong. Pass every box `aria-invalid`, and put `check-group` on the fieldset so each keeps its own edge. Say the error once, straight inside the fieldset under the legend, and name it from every box. There `check-group` turns its words red, since no box is:

```tsx
<fieldset className="check-group">
  <legend className="label">Events</legend>
  {error && (
    <p id="events-error" className="field-err mbs-1 mbe-2">{error}</p>
  )}
  <Checkbox name="events" value="made" aria-invalid={!!error} aria-describedby={error ? "events-error" : undefined}>Gift made</Checkbox>
  <Checkbox name="events" value="refunded" aria-invalid={!!error} aria-describedby={error ? "events-error" : undefined}>Gift refunded</Checkbox>
</fieldset>
```

A line under it for what to do is a `<p className="field-help">`, named from the boxes after the error; move the `mbe-2` to it. If ticking a box clears the error, take `aria-invalid` and the message's id off, but keep the message, and any line under it, in place with `invisible` until the form is sent. Otherwise the boxes jump up under the pointer, and a press on the send button can miss it.

## States

- Unchecked: a 16px box on the control corner, `--surface` fill, `--input` edge; hover darkens the edge to `--input-hover`.
- Checked: `--primary` fill and edge with a `--primary-fg` check; hover takes `--primary-hover`.
- Indeterminate: the checked fill with a flat `--primary-fg` bar; hover takes `--primary-hover`, as checked does.
- Disabled: `--gray-3` fill, `--hairline` edge, a gray-11 mark; the text mutes to gray-11 and the row takes the not-allowed cursor.
- `aria-disabled`: the disabled look with no hover or press change, on a box that still takes focus and a press, for a page that says why it can't change. The page stops the change: keep the box controlled (`checked`), call `preventDefault()` in `onClick` and leave the state alone in `onChange`, which React calls for a cancelled click too.
- Error: the `--destructive` edge, and the predicate under the row in `--gray-12` at 14px. An unchecked box keeps the edge under the pointer; a checked or indeterminate one shows it at rest and takes `--primary-hover` on hover, as checked does.
- Focus-visible: a 2px `--ring` outline with no offset, for keyboard focus only.

## Accessibility

- A native checkbox: space toggles it, and it submits with its form.
- Indeterminate sets the `indeterminate` property, which is what reads as mixed. There is no `aria-checked`: ARIA in HTML forbids it on a native checkbox.
- An error sets `aria-invalid` and adds the message to `aria-describedby`, after any ids you pass. An `aria-invalid` of your own wins.
- The row is at least 24px tall, the minimum target size.

## Theming

The box is the `checkbox` utility from `tokens`; the row is 14px text with a 12px gap. Every color is a role, so a theme or `.dark` recolors it. The plain-CSS look is `checkbox-css`.
