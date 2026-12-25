/**
 * the open/close motion every anchored popup runs — tooltip, hovercard, the
 * shared select/combo/multi-combo shell, and the app's own popups through the
 * barrel. one spelling: a popup that animates spends this, not a respelling.
 *
 * a part here says its state in `data-open` and `data-closed`; the
 * `data-state` pair is for an app's own popup on another library. no part
 * writes both. a closed popup is `hidden` or has left the page, so nothing of
 * it animates.
 *
 * a popup its owner unmounts at once on close runs the enter half alone.
 *
 * `prefers-reduced-motion` needs nothing here — the guard is on the speed
 * ladder in `styles/theme.css`, which `--animate-popup-in|out` spend.
 */
export const popup_anim =
  "origin-(--transform-origin) data-[state=open]:animate-popup-in data-[state=closed]:animate-popup-out data-open:animate-popup-in data-closed:animate-popup-out";

/**
 * the page's own text, for a popup drawn in place. it sits inside its
 * trigger's parent, so it would inherit that parent's text: a heading's size
 * and weight, a table header's capitals, a `nowrap`. `:where()` weighs
 * nothing, so any class the caller adds wins.
 */
export const popup_text =
  "[:where(&)]:font-body [:where(&)]:text-base [:where(&)]:font-normal [:where(&)]:not-italic [:where(&)]:normal-case [:where(&)]:tracking-[0em] [:where(&)]:normal-nums [:where(&)]:text-start [:where(&)]:text-pretty [:where(&)]:whitespace-normal";

/**
 * the content shell for a tooltip or hovercard. `select` and `toaster` carry
 * theirs inside their own components; this one is shared by two.
 *
 * the floating fill on the page ink: `bg-popover` (step 1) + `rounded-card`,
 * with a 1px `--hairline` edge, so the layer is told from what it covers by
 * its edge as well as by `shadow-floating` (with `z-floating`, the ledger's
 * `floating` elevation row). the tooltip's arrow takes the same fill and
 * draws the same edge on its two outer sides (tooltip.tsx).
 *
 * the inset is the shell's (`packages/brand/design-system.md` → *A shell owns
 * its padding and radius*). a caller passes its width cap, type size and
 * alignment; never a padding, a fill or an edge. `shell-conformance` sweeps
 * for a respelling.
 */
export const popup_shell =
  "bg-popover text-gray-12 border border-hairline shadow-floating rounded-card p-4 z-floating";
