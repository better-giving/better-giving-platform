# dialog

Registry item `dialog` (files: `components/modal.tsx`, `stripe-challenge.ts`, `helpers/body-portal.tsx`, `dialog-focus.ts`, `dialog-name.ts`, `ejected-focus.ts`, `modal-box.ts`). Needs the `tokens` item, `react`, `react-dom`, `@ui-sdk/react` and `@ui-sdk/core`.

## API

`import { Modal } from "./components/modal"`. A controlled modal dialog on UI SDK.

- `open` (required), `onClose` (required, called when the dialog asks to close).
- `size`: one of the `modal_box` tiers, default `"sm"`:
  - `panel` 448px, `sm` 512px, `md` 672px, `lg` 768px: centered boxes with a 90% (of the viewport's width) cap on small screens. They are centered by `inset-0 inset-bs-(--ds-dialog-top) inset-be-[calc(100dvh*var(--ds-view-lift,0.2)+var(--ds-dialog-top))] m-auto block-fit`, never a transform, so a menu opened inside one floats over its edge instead of being clipped by its scroll. `--ds-dialog-top` is a 24px top gap, more under a device notch (`max(--spacing(6),env(safe-area-inset-top,0px))`): the box centers in the band from that gap below the top to `--ds-view-lift` (0.2) of the viewport's height plus the same gap up from the bottom, so its middle sits at 40% of the viewport. Its height is capped at the band (the viewport minus the lift and twice the gap), 90dvh at most, so a tall box stops the gap below the top and scrolls inside.
  - `sheet` 480px dialog that becomes a full-viewport sheet below the `sm` breakpoint.
  - `donate`: deprecated alias of `sheet` with the same box; use `sheet`.
  - `"none"`: no geometry, only the stacking context; bring your own position and size through `classes`.
- `title`: the accessible name, read to screen readers only. Without it the dialog is named by its first heading.
- `busy`: holds the dialog open against Escape and outside clicks, for example while submitting.
- `onExitComplete`: fired after the close animation, as the content unmounts.
- `returnFocusFallback`, `initialFocusEl`: focus control (where focus returns when the opener is gone; what focuses on open).
- `adoptStripeChallenge`: off by default; keeps a body-level third-party challenge frame usable above the dialog.
- `classes`: appended to the content box. It carries `data-open` or `data-closed`.

Content is the children; put a `DialogClose` (from `@ui-sdk/react/dialog`) or your own controls inside.

`ModalFoot` (`import { ModalFoot } from "./components/modal"`) is the footer of the content: it sits 24px under it and holds the buttons at the end of the row, the secondary first and the primary last. Under 640px, where the box is 90% wide (about 289px of content at 375; the sheet fills the viewport), they stack at full width in the same order, so the primary is at the bottom. `classes` is appended to the footer.

```tsx
<Modal open={open} onClose={close} size="panel">
  <div className="rounded-card bg-popover p-6 text-gray-12">
    <h2 className="font-display text-lg font-bold">Remove this payout account?</h2>
    <p className="text-sm text-gray-11">Payouts stop until you add another account.</p>
    <ModalFoot>
      <Button variant="secondary" onClick={close}>Cancel</Button>
      <Button variant="destructive" onClick={remove}>Remove account</Button>
    </ModalFoot>
  </div>
</Modal>
```

The React box is always modal, so it has none of `dialog-css`'s preview scrim: it draws its own.

## Accessibility

Focus is trapped while open and returns to the opener on close (or to the fallback). Escape and outside click close it unless `busy`. Motion collapses under `prefers-reduced-motion` through the speed ladder.

## Theming

The box has geometry, elevation (`--shadow-floating` and a 1px `--hairline` edge; the `sheet` size draws the edge only from `sm`, where it stops filling the viewport) and stacking only: it paints no background. Give the content its own surface, for example `bg-popover rounded-card p-6`. On the sheet size use `min-h-0 flex-1 overflow-y-auto scrollbars rounded-card max-sm:rounded-none bg-popover p-6`: the surface fills the sheet and scrolls its own height with the thin scrollbar, and goes square below `sm`, where the sheet is the whole viewport and a corner would show the backdrop. The backdrop is `--overlay` (the page ink at 30% in light, black at 60% in dark). Corners are `--radius-card`.

## Migrating from the Ark UI version

This version runs on UI SDK, not Ark UI. `Modal`'s props and looks are the same. These change in an app:

- An Ark `Dialog.CloseTrigger`, `Dialog.Title` or `Dialog.Description` in the content throws when the dialog opens. Use `DialogClose`, `DialogTitle` and `DialogDescription` from `@ui-sdk/react/dialog`, or a button that calls your own close.
- `data-[state=open]:` and `data-[state=closed]:` in `classes` match nothing. Use `data-open:` and `data-closed:`. The drawer of the Ark UI `app-shell` has the old ones and stops sliding: update it with this item.
- A selector on `data-scope="dialog"` or `data-part` finds nothing. Use `[role="dialog"]`, or `data-slot`: `dialog-content` and `dialog-backdrop`.
- A press on a toast or on an Ark popup drawn in `<body>` counts as a press outside and closes the dialog. Keep such an element with the dialog by calling `bindPersistentLayer(element)` from `@ui-sdk/core` while it is mounted.
- `name_from_heading` writes `aria-labelledby` on the element itself and returns a cleanup. Render no `aria-labelledby` of your own next to it.
