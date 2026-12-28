# date-range-field

Registry item `date-range-field` (file: `components/date-range-field.tsx`). With `helpers/use-viewer-today.ts` and `helpers/guard-segment-focus.ts` (the same files `date-field` ships) and `helpers/theme-host.ts`. Needs the `tokens` item, the `tooltip` item (the popup motion) and the `bare-icon-button` item, `react`, `@ark-ui/react` and `lucide-react`. The plain-CSS look is `date-range-field-css`.

## API

`import { DateRangeField } from "./components/date-range-field"`. One field box holding a start and an end date, each typed into month, day and year segments on Ark UI's date input in range mode, with a calendar button at the box's end that opens a range calendar on Ark UI's date picker, and one message under the box.

```tsx
<DateRangeField
  label="Gift date"
  hint="Up to today."
  start={start}
  end={end}
  on_change={(s, e) => set_range([s, e])}
  error={end && start && end < start ? "The end date must be on or after the start date." : undefined}
/>
```

- `label`: names the field's group, drawn above the box.
- `hint`: help under the label; it describes the group.
- `start`, `end`: ISO `YYYY-MM-DD`, or `""` for no date.
- `on_change(start, end)`: both dates in the same shape, each ISO once every one of its segments holds a whole value, `""` while any is empty or partly typed. An edit that leaves a day the month does not have, as in April 31, shows and is reported as the month's last day; a `start` or `end` passed in with such a day shows as empty. A pick in the calendar arrives the same way.
- `start_name`, `end_name`: the two hidden inputs' names, `start_date` and `end_date` by default. Both dates submit with the form under them, `""` while partly typed. A disabled field submits nothing.
- `start_label`, `end_label`: name the two segment groups for assistive tech, "Start date" and "End date" by default. Nothing draws them.
- `max_today`: on by default. Both dates today or earlier, today included, from the viewer's own clock; pass `max_today={false}` for dates in the future. In the calendar, the days after today are not pickable.
- `min_today`: both dates today or later, today included. In the calendar, the days before today are not pickable.
- Today rolls over at the viewer's midnight, and before hydration it is the most permissive today on earth, as in `date-field`. A typed date outside the bounds is shown as it is, never moved inside, and its own segments are `aria-invalid` and the box takes the destructive edge. Pass the message with it.
- `disabled`: the box takes the muted fill and no pointer, no segment is in the tab order, and the calendar button is off.
- `error`: the one message under the box. The box takes the destructive edge and every segment `aria-invalid`, and the group is described by the message. The component writes no copy: pass the app's.
- `classes`: appended last, on the field's root.

To reset a half-typed date to empty, the app remounts the field with its own `key`; there is no prop for it.

## A wrong range

The component does not compare the two dates: the app decides when a range is wrong and passes `error`. The one box goes destructive, since either date fixes it, and the message sits once under it. Suggested copy: "The end date must be on or after the start date."

## The calendar

The calendar button (lucide `calendar`, the `bare-icon-button` at 20px, no tip) opens the popup 8px under the box: the floating layer of the combobox and multi-select popups (`--popover`, a `--hairline` edge, the card corner and `--shadow-floating`) with 12px of padding, portaled into the field's theme scope. From 40rem (640px) of viewport it shows two months side by side in 36px cells, previous in the first month's header and next in the second's; below it, one month the box's own width, 40px rows, previous and next in its one header.

The segments are the editors; the calendar shares their dates. Ark's date picker does not drive a date input, so the calendar is a second machine in controlled mode: it marks the whole dates the segments show, so typing a whole date moves its marks, and a pick is set on the segments, which report it through `on_change` as a typed date is reported. With both dates or neither, the first pick sets the start and clears the end, and the second sets the end and closes the popup. With one date alone, a start or an end, it is kept: the first pick is set beside it, the earlier of the two as the start, and that pick finishes the range, so the popup closes and focus goes back to the calendar button. With only an end typed, the calendar opens on the end's month with nothing marked; with only a start, the start is marked. While the end is awaited, the band previews up to the day under the pointer.

- Each end: solid `--primary` with `--primary-fg` ink, the control corner (`--radius`).
- The days between: a band of `--accent-4` that runs from each end's middle.
- Today: a gray-8 inset ring.
- Pressed: gray-5, as a ghost button; a pressed end `--primary-hover`.
- A day past a bound: gray-11 at 60%, not pickable.
- The days of the next and previous month are blank.
- Forced colors (Windows high contrast) drop the fills and the ring: the ends and the days between take `Highlight` with `HighlightText` ink, and today a 1px `CanvasText` border, which leaves the outline to focus.

## States

- Rest: `10/01/2026 – 11/22/2026`, figures tabular, the separators and the dash in gray-11, the calendar glyph in gray-11.
- Empty: `mm/dd/yyyy – mm/dd/yyyy`, every placeholder in gray-11.
- Hover: the `--input-hover` edge, under `(hover: hover) and (pointer: fine)` only.
- A segment in focus: the house ring on the box (2px of `--ring`, 2px out), and the segment tinted `--secondary-active` with gray-12 ink.
- Open: the same ring on the box, and the calendar glyph in accent-11.
- Invalid: the destructive edge on the box, the message under it in `--gray-12` at 14px.
- Disabled: gray-3 fill and gray-11 ink on the box, the glyph at 60%.
- The box is 42px tall, with 10px of padding on every side. Its 14px text is 16px on a coarse pointer with the line held at 20px, so a phone does not zoom on focus.

## Keyboard

Digits type into a segment and move to the next once it is full. Up and Down step it, Page Up and Page Down step it further, Home and End take its lowest and highest value, Left and Right move between segments, and Backspace or Delete clears it. Tab moves through the start's segments, then the end's, then the calendar button. Clearing every segment of the start keeps the end.

Enter or Space on the calendar button opens the popup on the start's day (the end's with only an end, today with neither). The arrows move the day, Page Up and Page Down the month, Home and End the week's ends, and Enter picks. With one date alone, the first Enter finishes the range and closes the popup with focus back on the calendar button. Escape closes the popup and puts focus back on the button.

## Accessibility

- The field is a `group` named by the label and described by the hint and, while it shows, the error.
- Inside it, each date is a `group` named by `start_label` and `end_label` ("Start date", "End date"), holding `spinbutton`s named Month, Day and Year with `aria-valuenow` and `aria-valuetext`.
- The calendar button is named "Choose dates", with `aria-expanded` and `aria-haspopup="grid"`. The popup is Ark's: a grid per month, each day named by its full date, every day from one end to the other `aria-selected` (the ends and the band between; while the end is awaited, only the chosen day, never the days the band previews), the days past a bound `aria-disabled`, and today `aria-current="date"`. The weekday row is hidden from assistive tech; each day's name carries its weekday.

## Migrating from the two-box field (1.1.0 and earlier)

From 1.2.0 (registry 6.0.0) the visible "From" and "To" captions above the two dates are gone: both dates sit in one box. No prop is renamed or removed. `start_label` and `end_label` still name the two dates, now "Start date" and "End date" by default, and only a screen reader reads them. An app that passed its own captions keeps them as the groups' names, so pass names that read well on their own.

## Theming

Every color is a role: `--input`, `--input-hover`, `--surface`, `--ring`, `--secondary-active`, `--destructive`, `--destructive-subtle-fg`, `--popover`, `--hairline`, `--primary`, `--primary-fg`, `--primary-hover`, `--accent-4`, `--accent-11`, `--gray-3`, `--gray-5`, `--gray-8`, `--gray-11` and `--gray-12`. A theme or `.dark` recolors it.
