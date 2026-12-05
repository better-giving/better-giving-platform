# spinner

Registry item `spinner` (file: `components/spinner.tsx`). Needs the `tokens` item (2.1.0 or later, for `animate-spinner`) and `react`.

## API

`import { Spinner } from "./components/spinner"`.

```tsx
{/* mounted, empty, before the wait starts; the line is written into it */}
<div role="status" aria-live="polite" className="flex items-center gap-2 text-sm text-gray-11">
  {loading && (
    <>
      <Spinner />
      Loading campaigns...
    </>
  )}
</div>
```

- `size`: `"md"` (default) or `"sm"`. Medium is 20px, the ring `LoadingState` (`state-card`) and `VideoFrame`'s loading cover (`video-frame`) draw; small is 14px, for a line of `text-xs` or a compact row.
- `classes`: appended last, on the ring.

The spinner is an `inline-block` span; it takes no text and no live role of its own.

## States

- A 2px gray-6 ring with a `--primary` arc on top, fully rounded, turning every 0.8s, linear, for as long as it is on the page.
- Under `prefers-reduced-motion` it stands still (`animate-spinner` is `none`): a loop at a collapsed duration would jitter rather than stop. The line beside it still says what is happening.
- Under forced colors (Windows High Contrast) the ring is drawn in `CanvasText` and the arc in `Highlight`, so the arc stays told apart from the ring.

## Accessibility

- It is `aria-hidden`: put it beside a line of text in a `role="status"` region, and the line is what is announced. A spinner alone says nothing to a screen reader.
- A `role="status"` that mounts already holding its line is often not announced; when the wait must be heard, keep an empty status region mounted and write the line into it, as above. `VideoFrame`'s loading cover mounts its region empty and writes the line in after mount; `LoadingState` draws its line from the first paint, `aria-hidden`, and writes the read copy into its region after mount.

## Theming

The ring is gray-6 and the arc `--primary`, so a theme or `.dark` recolors it. The plain-CSS look is `spinner-css`.
