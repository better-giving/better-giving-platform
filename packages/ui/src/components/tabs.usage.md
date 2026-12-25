# tabs

Registry item `tabs` (file: `components/tabs.tsx`). Needs the `tokens` item, `react`, `@ui-sdk/react` and `@ui-sdk/core`.

## API

`import { Tabs, TabList, Tab, TabPanel } from "./components/tabs"`.

```tsx
<Tabs defaultValue="monthly">
  <TabList aria-label="Billing">
    <Tab value="monthly">Monthly</Tab>
    <Tab value="yearly">Yearly</Tab>
  </TabList>
  <TabPanel value="monthly">...</TabPanel>
  <TabPanel value="yearly">...</TabPanel>
</Tabs>
```

- `Tabs`: uncontrolled with `defaultValue`; controlled with `value` and `onValueChange` (receives `{ value }`). With neither, or with `null`, no tab is selected.
  - `orientation`: the arrow keys that move between tabs, left and right with `"horizontal"` (default) or up and down with `"vertical"`. It does not change the layout.
  - `activationMode`: `"automatic"` (default) selects a tab when an arrow key reaches it; with `"manual"` the arrow key moves focus and Enter or Space selects.
  - `loopFocus`: on by default, so an arrow key goes on from the last tab to the first. `false` stops it at the ends.
- `TabList`: name it with `aria-label` or `aria-labelledby`. `size`: `"md"` (default, 38px tall at 14px / 600) or `"sm"` (30px at 12px / 600, padded 6px 12px). `stretch`: the tabs share the list's width in equal columns. `scroll`: the row scrolls sideways when the tabs run out of room. `stretch` and `scroll` exclude each other in the types; if both reach the DOM, scroll wins and the tabs hug their labels. `size` works with either. A tab has no size of its own: it follows its list.
- `Tab`: `value` (required), `disabled`.
- `TabPanel`: `value` of the tab that shows it. Every panel stays in the page, hidden, so what was typed in one is still there after a look at another. `keepMounted={false}` takes a panel out while its tab is not selected, and what was typed in it goes too.
- Every part takes `classes`, appended last. On a `scroll` list it lands on the wrapper, the outermost element, so list-layout classes (gap, justify, border) do nothing there, and a margin class overrides the wrapper's negative margins.

## Accessibility

The parts are UI SDK's, with roles `tablist`, `tab` and `tabpanel`, `aria-selected`, `aria-controls` and one tab stop for the row: the selected tab, or the first enabled one when none is selected. Arrow keys move between tabs and skip disabled ones, Home and End jump, and left and right swap on a right-to-left page; each panel is named by its tab. A disabled tab has `aria-disabled`, not the native `disabled`. Focus shows a 2px `--ring` outline.

- Every tab's hit area is `--ds-hit-target` tall and at least that wide, centered on the tab (`::after`, as `button` does): 44px on a coarse pointer, with the drawn size unchanged.
- A scrolling row puts the selected tab in view when it mounts (centered, no animation, and again once the label fonts have landed and widened the tabs) and whenever the selection changes (the nearest edge), and End scrolls the last tab into view; `scroll-padding-inline` is the fade's 28px, so a focused tab stops clear of the faded edge. Smooth scrolling only where the reader has not asked for reduced motion. A row that fits does nothing.
- Under forced colors the selected tab's underline is `Highlight` and the others' `Canvas`, so the selection survives with the colors gone, and the list's hairline stays one unbroken line. The scroll fade is off there.

## Layout

By default `TabList` neither wraps nor scrolls, and the tabs hug their labels. Choose how the row meets a narrow screen:

- `stretch`: the tabs fill the list's width in equal columns (8px inline padding); a long label wraps and balances, never truncates, and each underline spans its column. Use it for two or three short, equal-weight tabs.
- `scroll`: the row keeps each tab's width and scrolls sideways, under a 28px fade on whichever side has more tabs (none when the row fits; mirrored on a right-to-left page; none where the browser has no scroll-driven animation). The list sits in a wrapper that is padded 4px (more above and below on a coarse pointer, to hold the larger hit area) and takes it back with negative margins, so the focus ring is drawn whole and the row lines up with its neighbors. If `Tabs` sits in a grid or flex item, give that item `min-inline-0`, or the row widens it to its tabs and nothing scrolls. Use it for many tabs.
- Neither: keep the labels short.

```tsx
<TabList aria-label="Print" size="sm" scroll>
  <Tab value="link">Link</Tab>
  <Tab value="poster">Poster</Tab>
</TabList>
```

## From the Ark UI version

This version runs on UI SDK, not Ark UI. These Ark options are gone, because UI SDK has no match for them or the item covers them:

- On `Tabs`: `ids`, `lazyMount` and `unmountOnExit` (use `keepMounted={false}` on a panel), `deselectable`, `composite`, `navigate`, `onFocusChange` and `translations`.
- On every part: `asChild`.

A selector on Ark's `data-scope` or `data-part` finds nothing now: use the role, or `data-slot` (`tabs-list`, `tabs-tab`, `tabs-panel`).

A disabled tab has `aria-disabled` and `data-disabled`, not the native `disabled`, so a `:disabled` selector and a `disabled:` class match nothing. Use `data-disabled:` in `classes`.

A panel is now a tab stop only when nothing in it takes focus.

## Theming

The selected tab uses `border-primary` and `text-accent-11`; the rest use `text-gray-11`, pressed `bg-gray-3`; the list edge is `border-hairline`. A scrolling row's scrollbar is the thin `--ring` thumb on a `--gray-6` track (the tokens' `scrollbars`), none on a coarse pointer. Everything is a scale step or role, so a theme or `.dark` recolors the set. The plain-CSS twin is `tabs-css`.
