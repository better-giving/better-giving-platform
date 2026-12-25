# tooltip

Registry item `tooltip` (files: `components/tooltip.tsx`, `components/popup.ts`). Needs the `tokens` item, `react`, `react-dom`, `@ui-sdk/react` and `@ui-sdk/core`.

The Ark UI version of this item also shipped `helpers/theme-host.ts`. If `update` lists that file as no longer shipped, delete it, unless your own code imports it.

`Content` no longer takes Ark's `asChild`: put your element inside it.

A selector on Ark's `data-scope`, `data-part` or `data-state` finds nothing now, with no type error. Use `[role="tooltip"]` or `data-slot="tooltip-content"`, with `data-open` and `data-closed`.

## API

`import { Tooltip, Content, Arrow } from "./components/tooltip"`.

```tsx
<Tooltip tip={<Content>Refunds take 3 days</Content>}>
  <button type="button">Refunds</button>
</Tooltip>
```

- `tip` (required): a `Content` element holding the tip. `Content` takes the shared popup shell (floating fill, 12px corner, shadow, padding); extra `className` is appended for width or type size, never for a fill or an edge.
- `children`: one element. A button, link or input is the trigger itself; anything else (an icon, a span) is wrapped in a button named by its own text, or "More info" when it has none.
- `trigger`: `"child"` makes a component that renders its own button or link the trigger (it must spread the props it gets onto that element, and is given `type="button"`: pass `type="submit"` to one that submits a form); `"wrap"` forces the wrapper. Default is `"child"` for native focusable elements, `"wrap"` otherwise.
- `side`: `"block-end" | "inline-end"`, default `"block-end"`: the tip under the trigger, 4px off, with its arrow. `"inline-end"` puts it level with the trigger, 8px past the inline end of the `<aside>` the trigger sits in (8px past the trigger outside one), with no arrow. It suits an icon-only rail's tips. Its side follows the `dir` on a child trigger, else the direction of the trigger's parent: under `dir="rtl"` the tip sits on the left.
- `close_on_press`: default `false`. Set it on a trigger that acts when pressed (a button that does something): a press closes the tip, and it stays shut until the pointer comes back. By default a press opens the tip, which is how a touch user, with no hover, reads the tip of a trigger that only informs. `bare-icon-button` sets it for a button with an `onClick`.
- A child trigger keeps its own `id`. When a child button has `aria-haspopup="menu"` and `aria-expanded="true"`, the tip stays hidden even if the pointer returns to the button. The button stays mounted so it can regain focus when the menu closes.
- `Arrow` is accepted inside `Content` and renders nothing; `Content` draws the arrow itself.
- `popup_anim` and `popup_shell` (from `./popup`) are the shared motion and shell strings for other anchored popups. `popup_text` sets the page's own text on a popup drawn inside its trigger's parent, so a heading's size or a table header's capitals do not reach it; any class you add wins over it.

## In place

The tip is drawn beside its trigger, in the browser's top layer: it takes the theme of the area it sits in, no `overflow: hidden` clips it, and it paints over a dialog, sheet or drawer. It follows its trigger as the page scrolls.

The tip is a `<span role="tooltip">` just before the trigger, in the page while closed too (`hidden`). So:

- A selector that counts the trigger's siblings counts the tip: `:first-child` and `label + button` miss the trigger, and `& > *` matches the tip too. Leave the tip out of a `*` with `:not([role="tooltip"])`, and space a row with `gap`. Tailwind's `space-y-*` and `divide-y` need nothing.
- A parent that sizes or styles every child styles the tip too: `*:w-full` stretches it, `*:whitespace-nowrap` stops it wrapping. Write `*:not-[[role=tooltip]]:w-full`.
- The `page-header` and `form-section` released with the Ark UI version style every child that way: update them with this item.
- In a test, find an open tip by its role (`getByRole("tooltip")`), which skips a closed one. A DOM query finds both.
- Inside a `<p>`, keep `Content` to text and inline elements: a `<p>` or `<div>` in it ends the paragraph in server markup.

## Accessibility

Opens on hover and keyboard focus, closes on Escape and blur, and stays open while the pointer rests on the tip itself, unless another trigger lies under it. The trigger is described by the tip, closed or open; a tip that repeats a child trigger's `aria-label` names it instead, so the words are read once. A child with its own `aria-describedby` keeps that description: a screen reader then reads the tip only when a press opens it. Do not put a wrapped child inside an `<a>` or `<button>`; the component warns in development.

Some cases to plan for:

- Focus opens the tip only after a key press the page itself heard. The first Tab into the page from the address bar opens none. The registry's menu, dialog and sheet hand focus back to the trigger without opening its tip, whether a key or a press closed them.
- In a dialog, Escape closes only the tip when focus or a press opened it; the next Escape closes the dialog. A tip opened only by hover leaves the key alone, so one Escape closes the tip and the dialog together. The key a tip uses does not reach your own key handlers, except a capture listener on `window`, which may hear it before `event.defaultPrevented` is set. With the plain-CSS `tooltip-css` it does reach them, with `event.defaultPrevented` set.
- In a heading or a link, an open tip's words are part of the heading's or link's name until it closes. Put the `Tooltip` beside a heading, not in it.
- A `dir` that changes while the tip is open takes effect at its next opening.
- A mouse press on a trigger that only informs, made before its tip has opened (within 50ms, or after Escape), keeps the tip open when the pointer leaves: the library counts it as opened by the press. A press elsewhere, Escape or moving focus closes it.
- A tip wider than the screen wraps to fit it.

## Theming

Fill is `--popover`, a 1px `--hairline` edge (the arrow tip draws it on its two outer sides, over the tip's base), shadow `--shadow-floating`, corner `--radius-card`, drawn in the top layer. Every floating surface carries the edge, so none is told from the page by its shadow alone. These are roles over scale steps, so a theme or `.dark` recolors the tip.

On a page whose `<meta property="csp-nonce">` has no `nonce` value, the library's own styles load after yours and override the tip's fill, edge and padding. Declare its layer first in your stylesheet: `@layer ui-sdk;`.
