# tooltip

Registry item `tooltip` (files: `components/tooltip.tsx`, `components/popup.ts`, `helpers/theme-host.ts`). Needs the `tokens` item, `react` and `@ark-ui/react`.

## API

`import { Tooltip, Content, Arrow } from "./components/tooltip"`.

```tsx
<Tooltip tip={<Content>Refunds take 3 days</Content>}>
  <button type="button">Refunds</button>
</Tooltip>
```

- `tip` (required): a `Content` element holding the tip. `Content` takes the shared popup shell (floating fill, 12px corner, shadow, padding); extra `className` is appended for width or type size, never for a fill or an edge.
- `children`: one element. A button, link or input is the trigger itself; anything else (an icon, a span) is wrapped in a button named by its own text, or "More info" when it has none.
- `trigger`: `"child"` makes a component that renders its own button or link the trigger (it must spread the props it gets onto that element); `"wrap"` forces the wrapper. Default is `"child"` for native focusable elements, `"wrap"` otherwise.
- `side`: `"block-end" | "inline-end"`, default `"block-end"`: the tip under the trigger, 4px off, with its arrow. `"inline-end"` puts it level with the trigger, 8px past the inline end of the `<aside>` the trigger sits in (8px past the trigger outside one), with no arrow. It suits an icon-only rail's tips. It reads the direction when the tip opens and again when a `dir`, `style` or `class` changes while it is open: a `dir` on a child trigger wins, else the direction of the trigger's parent. Under `dir="rtl"` the tip sits on the left.
- `close_on_press`: default `false`. Set it on a trigger that acts when pressed (a button that does something): a press closes the tip, and it stays shut until the pointer comes back. By default a press opens the tip, which is how a touch user, with no hover, reads the tip of a trigger that only informs. `bare-icon-button` sets it for a link, and for a button with an `onClick`.
- The tip anchors to the child trigger's own `id`. When a child button has `aria-haspopup="menu"` and `aria-expanded="true"`, the tip stays hidden even if the pointer returns to the button. The button stays mounted so it can regain focus when the menu closes.
- `Arrow` is accepted inside `Content` and renders nothing; the arrow is drawn by `Tooltip`.
- `popup_anim` and `popup_shell` (from `./popup`) are the shared motion and shell strings for other anchored popups.

## In a portal

The tip renders in a portal, in the nearest element above the trigger that sets a theme (`data-theme`, `.dark` or `.light`) or is an open modal dialog (`aria-modal="true"`), else at the end of `<body>`, and positioned `fixed`, so a tip beside a trigger in a themed area keeps that area's look, and an `overflow: hidden` area does not clip it. `helpers/theme-host.ts` does the lookup, for the `menu`, `nav-list` and `select` items too. A box of your own around a trigger with a `transform`, `translate` or `scale` becomes the tip's containing block and can clip it.

## Accessibility

Opens on hover and keyboard focus, closes on Escape and blur. In a dialog, Escape closes only the tip when focus or a press opened it; the next Escape closes the dialog. A tip opened only by hover leaves the key alone, so one Escape closes the tip and the dialog together. The key a tip uses does not reach your own key handlers. With the plain-CSS `tooltip-css` it does reach them, with `event.defaultPrevented` set. The wrapped trigger is described by a hidden copy of the tip text, so the description exists while the tip is closed. Do not put a wrapped child inside an `<a>` or `<button>`; the component warns in development.

## Theming

Fill is `--popover`, a 1px `--hairline` edge (the arrow tip draws it on its two outer sides, over the tip's base), shadow `--shadow-floating`, corner `--radius-card`, layer `z-floating`, set on the positioner as well, so a tip opened in a dialog, sheet or drawer paints over it. Every floating surface carries the edge, so none is told from the page by its shadow alone. These are roles over scale steps, so a theme or `.dark` recolors the tip.
