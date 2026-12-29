# bare-icon-button

Registry item `bare-icon-button` (file: `components/bare-icon-button.tsx`). Needs the `tokens` item, the `tooltip` item (for the tip on hover and focus), `react`, `react-router`, `@ark-ui/react` (through `tooltip`) and `lucide-react`.

The glyph alone, with no container or padding: a row's "more", a close, a copy, a clear. Beside a ghost or icon `button`, it is the quieter rank, for controls that repeat on every row or sit inside a header.

## API

`import { BareIconButton } from "./components/bare-icon-button"`.

```tsx
<BareIconButton aria-label="Close" icon={<X />} onClick={close} />
<BareIconButton
  aria-label="More actions for Spring clean-up fund"
  aria-haspopup="menu"
  aria-expanded={open}
  icon={<Ellipsis />}
  size="sm"
/>
<BareIconButton aria-label="Edit address" icon={<Pencil />} to="address" />
```

- `aria-label` (required): the name, and the text of the tooltip the registry `tooltip` shows on hover and on keyboard focus. Name the row it acts on when it repeats per row ("More actions for <name>").
- `icon` (required): a lucide glyph element (`ellipsis`, `x`, `copy`, `star`, `check`, `funnel`, `panel-left`, ...), or a `split-donut`. It is drawn at the button's size whatever size the icon sets, and stays out of the accessible name.
- `to`: draws react-router's `Link` in place of the button, for a control that opens a page. `Link`'s other props pass through (`replace`, `state`, `preventScrollReset`, ...), and it has to be inside a router. `href` draws a plain `<a>` instead. Both keep the button's sizes, tooltip, click area, hover, press and focus. `is_loading`, `is_done`, `disabled`, `aria-disabled` and `type` are the button's only, and the types refuse them on a link.
- `size`: `"md" | "sm" | "xs-plus" | "xs"`, default `"md"`: a 20px glyph, 16px, 14px or 12px, fixed: a container's `--ds-icon` (the `variables` note), which resizes `bare-icon-button-css`'s `ds-icon-bare`, does not change them. `xs-plus` is for a glyph beside 14px text, such as a column's name, so the glyph is no taller than the text. `xs` is for a control inside a small part, such as a removable chip's x; the hit area is the same `--ds-hit-target` at every size.
- `is_active`: a setting is off its default, such as a column filter with values applied. It writes `data-active="true"`, not `aria-pressed`: the button opens something, it does not toggle. Say the state in `aria-label` ("Status filter: Failed").
- `is_loading`: in flight. The glyph becomes a spinning `LoaderCircle` and the button takes no pointer; it gets `aria-busy` and `aria-disabled`, not `disabled`, so focus stays, and the click is stopped. The glyph turns under `prefers-reduced-motion: reduce` too: no words beside it say that work is going on.
- `is_done`: the work succeeded ("Copied"): a check in `--success-subtle-fg`, `data-done`, no click. Hold it 2000ms (`useDone` from the `input` item), change `aria-label` to say the outcome if it should be heard on focus, and announce it in a `role="status"` region.
- `disabled`: native `disabled`. `aria-disabled="true"` gives the same look (opacity .6, `not-allowed`) on a button that keeps focus, so its tooltip still shows; the component stops its click.
- `tip`: default `true`. `false` draws no tooltip: for a button that takes focus as its surface opens, where the tip would hang over that surface's head (the `app-shell` drawer's close), or one whose surroundings already say its name (a filter chip's ×, beside the chip's text). Its glyph and `aria-label` still name it; every other bare icon button keeps the tip.
- `tip_side`: where the tip opens, `"block-end" | "inline-end"`, default `"block-end"`: under the button, 4px off, with its arrow. `"inline-end"` opens it level with the button, 8px past the inline end of the `<aside>` it sits in (8px past the button outside one), with no arrow: for an icon-only rail, whose tips sit past its edge (the `app-shell` toggle and the rail's search and New), and on the left under `dir="rtl"`.
- `classes`: appended last. The element's other native props pass through (`aria-expanded`, `aria-pressed`, `aria-haspopup`, `aria-controls`, `onClick`); `type` defaults to `"button"`.

States it draws from its attributes:

- Rest `--gray-11`; hovered and pressed `--gray-12`; pressed also 1px down.
- Held open: `aria-expanded={true}` while the menu or popover it controls is open: `--accent-11`, hovered too. Under forced colors, which drop the ink, a 2px `Highlight` outline 2px out marks it.
- Toggle: `aria-pressed={true}` takes `--accent-11` and fills the glyph (a filled star); `aria-pressed={false}` is the rest look.
- Active: `is_active` takes `--accent-11` and fills the glyph (a filled funnel), hovered and pressed too. Held open without it stays hollow `--accent-11`; held open while active stays filled.

## Accessibility

- A `<button>`, or with `to` or `href` a link, whose name is `aria-label`; the glyph is `aria-hidden`.
- Focus shows a 2px `--ring` outline 2px outside, on the 6px corner (`--radius`).
- Hit area: a `::after` `--ds-hit-target` square (24px, 44px on a coarse pointer; the `variables` note), centred on the glyph, which keeps its drawn size. Where two neighbours' areas meet, the later one takes the tap: on a touch screen keep 24px between 20px glyphs, 28px between 16px ones, 30px between 14px ones, 32px between 12px ones.
- A name wider than the screen wraps in its tooltip, 8px clear of each side. With `tip_side="inline-end"` it can still run off the side: keep the name short there.
- The tooltip opens on hover and focus and closes on Escape and blur (the `tooltip` note). A press on a link, or on a button that has an `onClick`, closes it and leaves none behind; a button with no action keeps the tooltip's press-to-open, the one way a touch user reads it; with `tip={false}` there is none. As a `Menu` trigger or inside a dialog's close trigger, the button carries that part's id and the tip still opens beside it.

## Theming

Reads `--gray-11`, `--gray-12`, `--accent-11`, `--success-subtle-fg`, `--ring` and `--radius`, which alias scale steps, so a theme or `.dark` recolors it. The tooltip is the `tooltip` item's shell: `--popover`, a hairline edge, `--shadow-floating`, the 12px corner.
