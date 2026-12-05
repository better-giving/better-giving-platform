# switch

Registry item `switch` (file: `components/switch.tsx`). Needs the `tokens` item (2.1.0 or later, for the `switch` and `switch-sm` utilities) and `react`.

## API

`import { Switch } from "./components/switch"`.

```tsx
<Switch name="public_list" defaultChecked hint="First names appear under the campaign.">
  Show the supporter list
</Switch>
<Switch name="alerts" size="sm" defaultChecked>Gift alerts</Switch>
```

- `children` (required): the words before the switch. They sit in the same `<label>` as the input and are its accessible name.
- `hint`: a sentence under the words, in 12px gray-11. It is the switch's description (`aria-describedby`), after any ids you pass, and stays out of its name.
- `size`: `"md"` (default) or `"sm"`. Medium is the form size: a 44x24 track with a 20px thumb on a row at least 50px tall (its own height, not the field's), words and switch top-aligned. Small is for dense lists: a 36x20 track with a 16px thumb on a row at least 24px tall, centered.
- `classes`: appended last, on the root `<label>`. `ref` and every other prop are the native input's (`name`, `value`, `checked`, `defaultChecked`, `onChange`, `disabled`, `form`), except `aria-label` and `aria-labelledby`: the words are the name, so the props leave both out.

Rows in a list are separated by the container, for example a `divide-y divide-hairline` card with `px-6`.

## A form value, not an action

A switch is a field: it posts with its form like a checkbox (`name=on` when on, nothing when off) and is read on submit. A change that takes effect at once with no submit belongs to a button, which can report saving and failure where it was pressed.

## States

- Off: a `--gray-9` track with the `--inset-shadow-track` inner shadow and a `--primary-fg` thumb with `--shadow-handle`; hover steps the track to `--gray-10`.
- On: a `--primary` track, the thumb at the far end; hover takes `--primary-hover`.
- Focus-visible: a 2px `--ring` outline 2px off the track, for keyboard focus only.
- Disabled: a `--gray-3` track with a 1px `--hairline` inset edge and no shadow; the thumb is `--gray-7` off and `--gray-11` on. The words mute to gray-11 and the row takes the not-allowed cursor.
- The thumb slides and the track recolors at `--duration-fast` with the in-out ease; under `prefers-reduced-motion` the speed collapses and the thumb jumps.
- Forced colors: the track draws a `CanvasText` outline, the thumb `CanvasText` off, `Highlight` on and `GrayText` disabled.

## Accessibility

- A native `<input type="checkbox" role="switch">`: one tab stop, Space toggles it, a press on the words or the hint toggles it, and `disabled` takes it out of the tab order. The checked state is native and is read as on or off, so it carries no `aria-checked`.
- The input is labelled by the words' id, so its name is the words alone, and described by the hint.
- Medium rows are at least 50px tall and small rows 24px, so the whole row is a target of at least the minimum size.

## Theming

Every color is a role or a gray step, so a theme or `.dark` recolors it. The track is the `switch` utility from `tokens`, and `switch-sm` sets its size. The plain-CSS look is `switch-css`.
