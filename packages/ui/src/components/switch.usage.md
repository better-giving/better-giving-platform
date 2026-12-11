# switch

Registry item `switch` (file: `components/switch.tsx`). Needs the `tokens` item (2.7.0 or later, for the `switch`, `switch-sm` and `switch-xs` utilities) and `react`.

## API

`import { Switch } from "./components/switch"`.

```tsx
<Switch name="public_list" defaultChecked hint="First names appear under the campaign.">
  Show the supporter list
</Switch>
<Switch name="alerts" defaultChecked>Gift alerts</Switch>
<Switch name="money_access" layout="inline" hint="Payouts, banking and savings.">
  Money access
</Switch>
<Switch name="access_maria" size="md" aria-label="Money access, maria" />
```

A switch with words beside it is the extra-small size; medium and small are for a switch with no visible words beside it. From 2.0.0 a switch with words beside it is always the extra-small size: drop `size` from a labelled `Switch` (or `switch-sm` inside a `ds-switch-field`); keep it only on a switch labelled by `aria-label` or `aria-labelledby`.

- `children`: the words before the switch. With words the `Switch` is labelled: they sit in the same `<label>` as the input and are its accessible name, and the type takes no `size`. Leave `children` out for a bare switch, which is the input alone and needs `aria-label` or `aria-labelledby`.
- `hint`: a sentence under the words, in 12px gray-11. It is the switch's description (`aria-describedby`), after any ids you pass, and stays out of its name. Labelled switches only.
- `size`: `"md"` (default), `"sm"` or `"xs"`, on a bare switch only. Medium is a 44x24 track with a 20px thumb, small a 36x20 track with a 16px thumb. Extra small is the size beside 14px text, as in a table row, and the only size a labelled `Switch` draws: a 26x14 track with a 10px thumb, never taller than that text, on a row at least 24px tall with the switch on the words' first line. Its drawn track is below the 24px minimum target, so an invisible box centred on it is the hit area: `--ds-hit-target` tall (24px, 44px under a coarse pointer) and at least that wide. Under a coarse pointer a row holding one grows to 44px with it, in either layout and under a `variables` older than 1.3.0 too, so the box stays inside its row's height. It is 44px wide on the 26px track, so it reaches 9px past the track's sides: in the end layout that is 9px past the row's end, so give the container at least 9px of padding at the sides. The box never stops a press on the words from toggling.
- `layout`: `"end"` (default) puts the words at the start and the switch at the far end of the row. `"inline"` is for a form: the words, an 8px gap and the switch on one line, the switch centred on the words' first line, and the hint on its own line under both. There is no minimum row height on a fine pointer, only 12px of padding above and 2px below, which holds the track and hit area; under a coarse pointer an inline row is at least 44px tall, so the row is a 44px target and the switch's 44px hit area stays inside its height. Across, the box reaches 9px past the track and the row's 8px gap after the switch holds 8px of it, so where the switch ends the row the box is 1px past it; the 9px of side padding asked for above covers this layout too. A `variables` older than 1.3.0 declares no hit target, and the 44px falls back in place. The whole row is still one `<label>`, and a press anywhere inside it toggles the switch, the 8px gap included. It is as wide as its content: the words, the switch and an 8px gap after it, or the hint where that is wider. With a short hint, a press on the line more than 8px past the switch misses the label and does nothing. A hint longer than the words and switch widens the label up to its container, and the empty line past the switch is then inside it, so a press there toggles the switch too.
- `classes`: appended last, on the root (the `<label>`, or the input of a bare switch). `ref` and every other prop are the native input's (`name`, `value`, `checked`, `defaultChecked`, `onChange`, `disabled`, `form`). A labelled switch leaves `aria-label` and `aria-labelledby` out, since the words are the name; a bare one needs one of them.

End-layout rows in a list are separated by the container, for example a `divide-y divide-hairline` card with `px-6`. Inline rows are for a form column, not a divided list: an inline row is only as wide as its content, so a divider drawn on it is only that wide.

## A form value, not an action

A switch is a field: it posts with its form like a checkbox (`name=on` when on, nothing when off) and is read on submit. One whose change the app saves at once, as in a table of members, shows `aria-busy` while it saves (see Saving below); a change that can fail where it was pressed, and needs to say so, belongs to a button.

## A table row with no visible label

A switch per row in a column called "Money access" has no label of its own to repeat: the column header and the row header name it. Use the `switch switch-xs` classes on a native input, and write the words beside it as plain text the app owns:

```tsx
<th scope="col" id="access-col">Money access</th>
…
<th scope="row" id="row-maria">maria@riverside.org</th>
<td>
  <div className="flex min-block-6 items-center-safe gap-2">
    <input
      type="checkbox"
      role="switch"
      className="switch switch-xs"
      aria-labelledby="access-col row-maria"
      defaultChecked
    />
    <span aria-hidden="true">Has access</span>
  </div>
</td>
```

The name reads "Money access maria@riverside.org". The words beside it say the state, and are `aria-hidden` because the name already carries the column. On a fine pointer the 24px cell content holds the 24px hit area exactly. Under a coarse pointer the hit area is 44px tall, 10px past the cell content above and below, so the cell needs at least 10px of padding above and below to keep it inside its row's height; cells of the `table` class pad 12px, which does. It is also 44px wide, 9px past each side of the 26px track, so the cell needs at least 9px of padding at the sides too; `table` cells pad 16px.

## Saving

Put `aria-busy="true"` on the switch while the app saves its change (the `Switch` passes it to the input). Every size takes the same look: the progress cursor on the track and the row, and nothing else changes. The colour, the thumb position, the focus ring and the name stay as they were, hover does not step the track, a press does not give it the 0.95 scale, and the switch stays focusable and enabled. A disabled switch keeps its not-allowed cursor.

The app owns the rest: it ignores presses while it saves, and it writes the status text ("Saving…") into its own element beside the switch with `role="status"`. That element is in the page, empty, before the save starts: a status that mounts already holding its text is often not announced.

## States

- Off: a `--gray-9` track with the `--inset-shadow-track` inner shadow and a `--primary-fg` thumb with `--shadow-handle`; hover steps the track to `--gray-10`.
- On: a `--primary` track, the thumb at the far end; hover takes `--primary-hover`.
- Focus-visible: a 2px `--ring` outline 2px off the track, for keyboard focus only.
- Disabled: a `--gray-3` track with a 1px `--hairline` inset edge and no shadow; the thumb is `--gray-7` off and `--gray-11` on. The words mute to gray-11 and the row takes the not-allowed cursor.
- The thumb slides and the track recolors at `--duration-fast` with the in-out ease; under `prefers-reduced-motion` the speed collapses and the thumb jumps.
- Forced colors: the track draws a `CanvasText` outline, the thumb `CanvasText` off, `Highlight` on and `GrayText` disabled.
- Right to left: the extra-small on thumb slides left through `:dir(rtl)`. Tailwind leaves `:dir(rtl)` alone, but Lightning CSS, Vite 8's default CSS minifier, rewrites it to a `:lang()` list when its targets include a browser without `:dir()`, such as Chrome or Edge before 120. The nearest `lang` attribute then decides the slide, not `dir`, so where `dir` and `lang` disagree the on thumb ends up past the track: when `dir` is right to left and `lang` is not, the off thumb rests at the right end and the on thumb moves further right, past the track, and in a `dir="ltr"` cell on a page with a right to left `lang` it moves further left, past the track. To keep `:dir()`, target Chrome 120 and Edge 120 or later (in Vite, `build.cssTarget` for the minifier, and `css.lightningcss.targets` too when `css.transformer` is `'lightningcss'`). Medium and small are not mirrored: under right to left their on thumb moves further right, past the track.

## Accessibility

- A native `<input type="checkbox" role="switch">`: one tab stop, Space toggles it, a press on the words or the hint toggles it, and `disabled` takes it out of the tab order. The checked state is native and is read as on or off, so it carries no `aria-checked`.
- The input is labelled by the words' id, so its name is the words alone, and described by the hint.
- An end-layout row is at least 24px tall (44px under a coarse pointer), so the whole row is a target of at least the minimum size. An inline row is at least 34px tall, its 12px of padding above and 2px below the 20px line, and at least 44px under a coarse pointer. An extra-small track also carries its own hit area of the minimum size, which matters where it has no row, as in a table cell.

## Theming

Every color is a role or a gray step, so a theme or `.dark` recolors it. The track is the `switch` utility from `tokens`, and `switch-sm` and `switch-xs` set its size. The plain-CSS look is `switch-css`.
