# breadcrumb

Registry item `breadcrumb` (file: `components/breadcrumb.tsx`). Needs the `tokens` item, `react`, `react-router` and `lucide-react`.

The trail of pages above this one. The `top-bar` item's `Crumbs` is a thin wrapper over it, and the `page-header` item draws its trail through that, so every trail in the app is this one at the same size.

## API

`import { Breadcrumb, type Crumb } from "./components/breadcrumb"`.

```tsx
<Breadcrumb items={[{ label: "Campaigns", to: "/campaigns" }, { label: "Spring clean-up fund" }]} />

<Breadcrumb
  items={[{ label: "Campaigns", to: "/campaigns" }]}
  heading={<h1 aria-current="page">Spring clean-up fund</h1>}
/>
```

- `items`: `Crumb[]`, each `{ label, to }` (a react-router `Link`, needs a router above it), `{ label, href }` (a plain `<a>`) or `{ label }` (plain text). The last is the current page.
- `heading`: the current page's heading, drawn as the last item (below). `items` then holds only the pages above.
- `label`: the `<nav>`'s name. Default "Breadcrumb".
- `classes`: appended last, on the `<nav>`.

A `<nav aria-label="Breadcrumb">` holding an `<ol>`. Every part is 14px (`text-sm`): links in `--gray-11`, `--gray-12` hovered or pressed (a 0.97 scale), 4px either side of a 14px (`size-3.5`) `chevron-right` in `--gray-11`, mirrored in a right-to-left page. An icon beside text is never larger than the text, so the chevron stays 14px.

The current page is plain text in `--gray-12` at 600 with `aria-current="page"`, cut with an ellipsis when the row runs out of room while the ancestors keep their full labels. The `<ol>` clips for that ellipsis and is padded 4px (with a -4px margin, so nothing moves), so a link's 2px `--ring` outline is drawn whole.

With `heading` the trail is a page's title: pass the page's own `h1` with `aria-current="page"` on it, and a status beside it if the page has one. It is drawn at 14px, weight 600, in the body face and `--gray-12`, with none of the current crumb's ellipsis or nowrap, and the parents are 8px from their chevrons. The row aligns on first baselines and wraps instead of clipping, and nothing folds at any width: the heading's item has an 8rem basis, so a long name wraps, hanging under its own first word, and drops under the parents only when less than that is left on their line. A parent keeps its width on the first line and never truncates; one wider than the line wraps inside its link, and a name with no break points (a slug) breaks anywhere, so the page never scrolls sideways. A parent with no link is plain text. With `heading` and no `items` the trail is the heading alone.

## Accessibility

- A `navigation` landmark named by `label`; the current page is marked `aria-current="page"` (with `heading`, the page's `h1` carries it).
- Focus shows the 2px `--ring` outline 2px out on every link.

## Theming

Reads `--gray-11`, `--gray-12` and `--ring`, which alias scale steps, so a theme or `.dark` recolors it.
