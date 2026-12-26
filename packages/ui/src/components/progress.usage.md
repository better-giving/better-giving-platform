# progress

Registry item `progress` (file: `components/progress.tsx`). Needs the `tokens` item and `react`.

## API

`import { Progress } from "./components/progress"`.

```tsx
<Progress value={6580} max={9000} />
```

- `value`: the amount so far. `max`: the goal, in the same unit. Without `value` the bar is indeterminate: work is under way and its extent is not known (an upload with no progress events). It has no percent, no `aria-valuenow` and no `aria-valuetext`, so name it and say what it is doing in text beside it (`Uploading <name>`).
- `label`: the progressbar's accessible name, default `"Amount raised"`.
- `show_percent`: the percentage beside the bar, default `true`.
- `valuetext`: what the bar says it is at, given the whole percent; by default "<percent>% of goal". A bar that is not a goal, such as an upload, passes its own: `valuetext={(pct) => pct + "%"}`.
- `classes`: appended last, on the row that holds the bar and the percentage.
- `percent(value, max)` is exported too: the same whole percent, for a caption.

The percent is rounded down, so 8,999 of 9,000 reads 99%, never 100% before the goal is met. A goal of 0 or less, or a value of 0 or less, reads 0%. Over the goal the fill stops at full and the percentage keeps counting (123%).

Captions ("73% of goal", "$2,420 to go") are plain text the caller puts above or below the row.

## States

- 0%: `data-state="empty"` on the track; no fill and no shadow.
- In progress: the fill is `--primary`.
- 100% or more: `data-state="met"` and the fill is `--success`.
- No `value`: `data-state="indeterminate"`, no percentage drawn. The fill is 40% of the track and sweeps across it every 1.4s, ease-in-out, cut at the track's ends. Under reduced motion it holds still as diagonal stripes across the whole track (6px of `--primary`, 6px clear, at 135 degrees) and the status text carries the state; under forced colors the stripes are the system ink.
- Forced colors: the track and fill would repaint alike, so the fill takes the system `CanvasText` ink and the track gets a 1px `CanvasText` outline, which keeps the unfilled part visible.
- A change of value moves the fill's width over `--duration-slow`, linear; under reduced motion the speed token collapses, so it jumps.

## Accessibility

- The track is `role="progressbar"` with `aria-valuemin="0"`, `aria-valuemax="100"`, `aria-valuenow` capped at 100 and `aria-valuetext="<percent>% of goal"` (or what `valuetext` returns), which carries the real figure (`"123% of goal"`).
- The percentage beside it is `aria-hidden`: the valuetext already says it.

## Theming

The track is `--panel` with the recessed `inset-shadow-track`, the fill `--primary` (or `--success`) with `shadow-track-fill`, 8px high and fully rounded. The percentage uses `figures` at `text-sm`, semibold. A theme or `.dark` recolors it.
