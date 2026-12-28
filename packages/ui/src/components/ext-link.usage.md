# ext-link

Registry item `ext-link` (file: `components/ext-link.tsx`). Needs the `tokens` item, `react` and `lucide-react`.

An anchor to another site. It always opens a new tab, says so in its name, and draws a small external-link cue after its text. It has the look of the `tokens` item's `link` class, with the cue added.

## API

`import { ExtLink } from "./components/ext-link"`.

```tsx
<ExtLink href="https://example.org/privacy">Privacy policy</ExtLink>
```

- `href` (required): typed to `http://…` or `https://…`.
- `children`: a string or a node. A string keeps its last word with the cue (see Wrapping); a node is followed by U+2060 (word joiner) and the cue.
- `classes`: appended last.
- Other anchor props pass through (`id`, `onClick`, `aria-describedby`, `title`). The type omits `target`, `rel`, `className`, `download`, `aria-label` and `aria-labelledby`, so they cannot be set. `target="_blank"` and `rel="noopener noreferrer"` are written after the spread, in one place.
- `mailto:` and downloads are out of scope: they open no tab and take no cue. Use a plain `<a>`.

States, all from the one look: `--link` (step 11) at rest, with no underline; `--link-hover` (step 12) hovered, only where the pointer can hover, and pressed; an underline 2px off the text hovered and on keyboard focus. No visited ink, no disabled state, one variant, no press movement and no added hit area. The font is the text around it.

## Wrapping

For a string child the link splits at the last space: the lead text, a real space, then a `white-space: nowrap` span holding the last word, the cue and the hidden text. When the link wraps, the cue is always on the last line with its word and is never cut. The ring follows every line of a wrapped link. A label that is one unbroken string wider than its box is out of scope.

```html
<a href target="_blank" rel="noopener noreferrer">privacy <span>policy<svg aria-hidden="true" /><span class="sr-only">, opens in a new tab</span></span></a>
```

## The cue

Lucide's `external-link`, `currentColor`, `aria-hidden`, 1em square (never larger than the text), `.25em` after the word, hung `.125em` below the baseline. No padding, fill or circle.

## Accessibility

- The name is the link text, then the visually hidden text `, opens in a new tab` ("Privacy policy, opens in a new tab"). It is text, not `aria-label`, so voice control ("click privacy policy") and page translation keep working.
- One tab stop. The cue is hidden from assistive technology.
- Keyboard focus shows the underline and the 2px `--ring` outline 2px outside, with the `--radius` corner.

## Theming

Reads `--link`, `--link-hover`, `--ring` and `--radius`, which alias scale steps, so a theme or `.dark` recolors it.
