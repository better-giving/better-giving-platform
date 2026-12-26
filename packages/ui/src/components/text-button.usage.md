# text-button

Registry item `text-button` (file: `components/text-button.tsx`). Needs the `tokens` item, `react` and `lucide-react`.

An action drawn as text: no fill, edge or padding, so it reads as part of a sentence, a card header or a table row ("Edit", "Show all", "Undo"). It acts; something that navigates is an `<a href>`, which is the only thing that underlines.

## API

`import { TextButton } from "./components/text-button"`.

```tsx
<p>
  Saved 2 minutes ago. <TextButton onClick={undo}>Undo</TextButton>
</p>
```

- `tone`: `"neutral" | "primary" | "destructive"`, default `"neutral"`. Rest ink and hover ink, each the next step of the same Radix text role: neutral `--gray-11` then `--gray-12`, primary `--link` then `--link-hover`, destructive `--destructive-subtle-fg` then `--destructive-12`.
- `size`: `"inherit" | "xs" | "sm" | "base" | "lg"`, default `"inherit"`, which takes the font size and line of the text around it. The others set `text-xs` to `text-lg`.
- `is_loading`: in flight. The label becomes a turning 1em `LoaderCircle` and `loading_text` (default `"Working…"`; pass the action's own "…" form, "Archiving…"), in `--gray-11`, with no pointer events. The button takes `aria-busy` and `aria-disabled`, not `disabled`, so focus stays on it; the click (and a submit) is stopped.
- `is_done`: the work succeeded. Writes `data-done` and puts a check before `children`, in `--success-subtle-fg`; pass the done label ("Copied") as `children` and hold it 2000ms (`useDone` from the `input` item). No click lands while it shows. Announce the outcome in a `role="status"` region beside it; the button announces nothing itself.
- `disabled`: native `disabled`. `aria-disabled="true"` gives the same look (opacity .6, `not-allowed`) on a button that keeps focus and its pointer events, so a tooltip or a described-by line can say why; the component stops its click.
- `classes`: appended last. Other native button props pass through; `type` defaults to `"button"`.

States the button draws from its attributes: weight 600 in every state; hovered and pressed the hover ink, pressed also 1px down; no underline at rest, hovered or pressed. Hover only applies where the pointer can hover.

## Accessibility

- It is a `<button>`: Enter and Space act. Its name is its text.
- Focus shows the 2px `--ring` outline 2px outside.
- Hit area: a `::after` one line tall plus what `--ds-hit-target` needs (24px, 44px on a coarse pointer; the `variables` note), and at least that wide, centred on the label. The drawn box and the line it sits in keep their size. Where the areas of two neighbours meet, the later one takes the tap.
- An in-flight or done change is said by the caller's `role="status"` region.

## Theming

Reads `--gray-11`, `--gray-12`, `--link`, `--link-hover`, `--destructive-subtle-fg`, `--destructive-12`, `--success-subtle-fg` and `--ring`, which alias scale steps, so a theme or `.dark` recolors it. The corner of the focus ring is `--radius`.
