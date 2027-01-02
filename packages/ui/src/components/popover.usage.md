# popover

Registry item `popover` (files: `components/popover.tsx`, `helpers/theme-host.ts`). Needs the `tokens` item, the `tooltip` item (for the shared popup shell and motion in `components/popup.ts`), `react` and `@ark-ui/react`.

A click-opened anchored popover for structured read-only details (a table row breakdown, a payment routing summary) or short interactive content. For a hover hint use `tooltip`, for a list of actions use `menu`, and for a modal flow use `dialog` or `sheet`.

## API

`import { Popover } from "./components/popover"`.

```tsx
<Popover
  trigger={
    <BareIconButton
      aria-label="Allocation details for $485.20: Grants 25%, Savings 50%, Reserves 25%"
      icon={<SplitDonut shares={[25, 50, 25]} />}
      size="xs-plus"
      tip={false}
    />
  }
  aria-label="Allocation breakdown"
>
  <dl className="grid grid-cols-[minmax(0,max-content)_max-content_max-content] gap-y-2 text-sm">
    <div className="col-span-full grid grid-cols-subgrid items-center-safe">
      <dt className="whitespace-nowrap text-gray-12">Grants</dt>
      <dd className="ps-4 text-end font-display text-xs text-gray-11 tabular-nums">25%</dd>
      <dd className="ps-3 text-end font-display font-semibold text-gray-12 tabular-nums">$121.30</dd>
    </div>
  </dl>
</Popover>
```

- `trigger` (required): one element that spreads the props it gets onto its `<button>`: a `BareIconButton` (pass `tip={false}` so no hover tooltip competes with the click popover), a `Button`, or a native `<button type="button">`. It gets `aria-haspopup="dialog"`, `aria-expanded` and `aria-controls`. A bare icon button draws its held-open look while `aria-expanded="true"` (monochrome glyphs tint to `--accent-11`; `SplitDonut` keeps its arc inks).
- `children` (required): the popover body.
- `placement`: `"bottom" | "bottom-start" | "bottom-end" | "top" | "top-start" | "top-end"`, default `"bottom"`. Opens 4px past its 10px arrow (9px from the trigger), flips above when room runs out below, and clamps 16px clear of the viewport edges.
- `open`, `defaultOpen` and `onOpenChange(open)`: controlled or uncontrolled open state.
- `title`: optional visible heading rendered in `ArkPopover.Title` (`text-sm font-semibold text-gray-12`) and wired to `aria-labelledby`.
- `aria-label` and `aria-labelledby`: accessible name for the popover dialog when there is no visible `title`. When none of `title`, `aria-label` or `aria-labelledby` is passed, the trigger names the dialog.
- `classes`: appended last on the panel for width cap or type size; never for a padding, fill or edge.
- `ref`: the trigger button.

## Look

- Shares the floating popup shell (`popup_shell`): `--popover` fill, `--gray-12` text, a 1px `--hairline` edge, `--shadow-floating`, `--radius-card` (12px) corners, 16px padding and `z-floating`.
- Anchored 10px square arrow rotated 45° on the edge facing the trigger, filled in `--popover` with a 1px `--hairline` on its two outer sides and kept 12px clear of the rounded corners.
- Clamps 16px clear of viewport edges on narrow screens (at most the viewport width less 32px).
- Motion is the shared popup motion (`popup_anim`): fades and scales in from `0.95` over `--duration-fast` easing out, and leaves the same way. Instant under `prefers-reduced-motion`.

## In a portal

The popover always renders in a portal, inside the nearest element above the trigger that sets a theme (`data-theme`, `.dark` or `.light`) or is an open modal dialog (`aria-modal="true"`), else at the end of `<body>`, positioned `fixed`. An ancestor with `overflow-x: auto` (such as `TableScroll`) or `overflow: hidden` never clips it, and a themed area's popover keeps that area's tokens. A box around the trigger with a `transform`, `translate` or `scale` becomes its containing block and can clip it.

## Accessibility

- The panel is a non-modal `role="dialog"`, named by `title`, `aria-labelledby`, `aria-label` or its trigger.
- Click, Enter or Space on the trigger toggles the popover and updates `aria-expanded`.
- Clicking outside or pressing Escape closes it and returns focus to the trigger (clicking another focusable control lets that control keep focus). Inside a modal `Dialog`, the first Escape closes only the popover and the next closes the dialog.
- While open, the panel takes pointer events so readers can read, select or interact with its content without closing it.

## Theming

Reads `--popover`, `--gray-12`, `--hairline`, `--shadow-floating`, `--radius-card` and `--duration-fast` from `tokens`, so `data-theme`, `.dark` and `.light` recolor it. For plain-CSS apps without Tailwind or React, use `popover-css`.
