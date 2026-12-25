# slider

Registry item `slider` (file: `components/slider.tsx`). Needs the `tokens` item, `react`, `@ui-sdk/react` and `@ui-sdk/core`. The plain-CSS look is `slider-css`.

## API

`import { Slider } from "./components/slider"`. One item for a number, a pair and a named scale, in the field anatomy, on UI SDK's slider.

```tsx
<Slider
  label="Default tip"
  hint="Preselected on the form. People can change it."
  min={0}
  max={20}
  value={tip}
  on_change={set_tip}
  format={(v) => `${v}%`}
  show_readout
  show_ends
/>

<Slider
  label="Gift size"
  stops={["$1", "$5", "$10", "$25", "$100", "$500", "$1,000", "$10,000"]}
  value={bounds}
  on_change={set_bounds}
  thumb_labels={["Smallest gift", "Largest gift"]}
  show_readout
  show_ends
/>
```

- `label`: the slider's name, drawn above the track. With two thumbs it names their group.
- `hide_label`: keeps `label` as the accessible name without drawing it, where text beside the slider already says the same.
- `hint`: help under the label; each thumb is described by it.
- `value`: a number for one thumb, or `[lower, upper]` for two. `on_change` gets the same shape. Two thumbs never cross, by key or by drag: the moving one stops at the other. They may meet. Equal bounds are allowed by the slider; the form decides if they are saved.
- `thumb_labels`: each of two thumbs' accessible name, lower first. Two thumbs need it: leaving it out is a type error.
- `min`, `max`, `step`: the scale, by default 0 to 100 in steps of 1. Page Up and Page Down move ten steps.
- `stops`: the whole scale as each stop reads, lowest first, two at least. The value is then a position along it (0 to `stops.length - 1`), never a figure, `min`, `max` and `step` are derived and ignored, and each thumb is announced by its stop's text (`$25`, not `5`). An uneven ladder moves one stop per key all the same.
- `readings`: what each thumb is read out as, lower first, for a figure between stops (a bound typed beside the slider that its stop only approximates). It overrides the stop's text or `format` in `aria-valuetext` and the readout; an entry left `undefined` reads as usual.
- `format(v)`: formats a value for the readout, the ends and `aria-valuetext`. Without it a value reads as its number. Not used with `stops`.
- `show_readout`: draws the value at the end of the label row, a pair as "$25 – $500". Off by default. Use it when a number must be read without the thumbs.
- `show_ends`: draws `min` and `max` (or the first and last stop) under the track's ends. Off by default.
- `name`: adds hidden inputs, so the value submits with its form: one name for one thumb, and for two thumbs either one name given to both (lower first, read with `FormData.getAll`) or a pair. With `stops` the submitted value is the position. Without `name` nothing submits, and a form posts what it posted without the slider. A disabled slider submits nothing. A reset of the form calls `on_change` with the first value the slider had. Take changes from `on_change`: React's `onChange` on the form does not hear a key or a drag on the slider.
- `disabled`: range and thumb gray-9, label and readout gray-11, a not-allowed cursor, no thumb in the tab order, and keys and presses do nothing.
- `classes`: appended last, on the root.

Keep 24px (44px on a coarse pointer) between two thumbs' centres when they can sit on neighbouring stops: a narrow track with many stops puts them closer, and their hit areas overlap.

## Anatomy

It follows the field: the label sits flush on its hint, or 4px above the track's row when there is no hint. The hint sits 8px above the row, and the ends 8px below it. The readout sits on the label's first line with a line-height of 1, so the label row stays 21px tall.

The row is at least `--ds-hit-target` tall (24px, 44px on a coarse pointer) with the 8px track centred in it, inset by half a thumb on each side so a thumb at either end lands flush with the field's edge.

## States

- Rest: a 20px `--primary` disc with a 2px `--surface` edge and the `--shadow-track-fill` lift, on a `--panel` track with `--inset-shadow-track`, over a `--primary` range.
- Hover: the thumb turns `--primary-hover`, only where the pointer can hover and is fine.
- Dragging (`[data-dragging]` on the thumb): `--primary-hover`, a 4px `--secondary-active` halo and a grabbing cursor. At rest the cursor is a grab.
- Focus: the house ring on the thumb, 2px of `--ring`, 2px out.
- Disabled: see `disabled` above.

## Pointer

Each thumb's hit area is a square of `--ds-hit-target` on its `::after`, centred on the 20px disc. A press on the row, anywhere along the track, moves the nearest thumb there and starts a drag; a press on a thumb's disc drags that thumb from where it was pressed. Where two thumbs' areas overlap, a press off both discs goes to the nearest thumb, not to the one drawn on top.

## Keyboard

Left and Down step a thumb down, Right and Up step it up, Page Up and Page Down move ten steps, Home and End go to the lowest and highest place the thumb can take (the other thumb's value, for a pair). On a right-to-left page the slider is mirrored, and Left and Right swap. Enter does nothing, so it never submits a form. Pressing the label focuses the first thumb.

## Accessibility

- Each thumb holds a native range input, whose role is `slider`, with `min`, `max`, its value and `aria-valuetext`. With two thumbs, each thumb's min and max are where it can go: the lower thumb's max is the upper's value.
- One thumb is named by the label. Two thumbs sit in a `group` named by the label, each named by its `thumb_labels` entry.
- Each thumb is described by the hint.
- The readout and the ends are `aria-hidden`: each thumb already says its value.

## From the Ark UI version

This version runs on UI SDK, not Ark UI. A selector on Ark's `data-scope` or `data-part`, or on `aria-valuenow`, finds nothing now, and `[role="slider"]` finds the invisible range input, not the drawn thumb. Use `data-slot` (`slider-control`, `slider-track`, `slider-indicator`, `slider-thumb`), and read the value from the `input[type="range"]` in the thumb. Up and Down move a thumb too, and Page Up and Page Down move exactly ten steps, no longer rounded to a multiple of ten: from 47, Page Up goes to 57, not 60.

## Theming

Every color is a role: `--primary`, `--primary-hover`, `--surface`, `--panel`, `--secondary-active`, `--ring`, `--gray-9` and `--gray-11`, with the `--inset-shadow-track` and `--shadow-track-fill` pair. A theme or `.dark` recolors it.
