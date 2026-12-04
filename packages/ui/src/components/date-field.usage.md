# date-field

Registry item `date-field` (file: `components/date-field.tsx`, with `helpers/use-viewer-today.ts` and `helpers/guard-segment-focus.ts`). Needs the `tokens` item, `react` and `@ark-ui/react`. The plain-CSS look is `date-field-css`.

## API

`import { DateField } from "./components/date-field"`. A date typed into month, day and year segments, in the field anatomy, on Ark UI's date input. No calendar popup: typed segments with `min` and `max` cover it.

```tsx
<DateField
  label="Start date"
  hint="Today or later."
  name="start_date"
  value={start}
  on_change={set_start}
  min_today
  error={error}
/>
```

- `label`: names the group of segments, drawn above the control.
- `hint`: help under the label; each segment is described by it.
- `value`: ISO `YYYY-MM-DD`, or `""` for no date.
- `on_change`: called with the same shape, ISO once every segment holds a whole value. A partly typed date (a segment cleared, or a month typed as one digit that may still become 11) is reported as `""`.
- `name`: the hidden input's name. The date submits with the form under it, `""` while partly typed. A disabled field submits nothing.
- `min`, `max`: ISO bounds, both included. A date outside them is shown as it is, never moved inside, and the field is invalid (`aria-invalid` and the destructive edge). Pass the message with it.
- `min_today`, `max_today`: today or later, today or earlier, today included, from the viewer's own clock. Today rolls over at the viewer's midnight. Before hydration, on the server, it is the most permissive today on earth (UTC−12 for `min_today`, UTC+14 for `max_today`), so the server marks nothing invalid that a viewer would not. Each wins over `min` or `max`.
- `required`: `true` draws the label's star and puts `aria-required` on the segments; `false` draws "(optional)".
- `disabled`: the muted fill, no pointer, no segment in the tab order.
- `read_only`: the same fill. The segments stay focusable and selectable, and keys change nothing.
- `error`: the message right under the control. The edge turns destructive and each segment is `aria-invalid`. The component writes no copy: pass the app's, such as "The start date can't be before today." or "Enter a full date, like 12/31/2026."
- `classes`: appended last, on the field's root.

To reset a half-typed date to empty, the app remounts the field with its own `key`; there is no prop for it.

## States

- Rest: `03/09/2026`, figures tabular, the separators in gray-11.
- Empty: `mm/dd/yyyy`, every placeholder in gray-11.
- A segment in focus: the house ring on the control (2px of `--ring`, 2px out), and the segment itself tinted `--secondary-active` with gray-12 ink, its placeholder included. Only the focused segment takes gray-12; the empty ones keep gray-11.
- Invalid: the destructive edge, the message under the control.
- Disabled and read-only: gray-3 fill and gray-11 ink.
- The field is 42px tall, with 10px of padding on every side. Its 14px text is 16px on a coarse pointer, so a phone does not zoom on focus.

## Keyboard

Digits type into a segment and move to the next once it is full. Up and Down step it, Page Up and Page Down step it further, Home and End take its lowest and highest value, Left and Right move between segments, and Backspace or Delete clears it. Ark UI provides all of these.

A segment focused by the field itself a moment late (a page busy loading) never takes focus from another field of the same form or dialog the user has moved to; `guard_segment_focus` drops that call.

## Accessibility

- The segments sit in a group named by the label. Each is a `spinbutton` named Month, Day or Year, with `aria-valuenow` and `aria-valuetext` (`aria-valuetext` is the placeholder while empty).
- Each segment is described by the hint and, while it shows, by the error.

## Theming

Every color is a role: `--input`, `--input-hover`, `--surface`, `--ring`, `--secondary-active`, `--destructive`, `--destructive-subtle-fg`, `--gray-3`, `--gray-11` and `--gray-12`. A theme or `.dark` recolors it.
