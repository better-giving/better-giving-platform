/**
 * one popup / option / status vocabulary for every select and combobox.
 *
 * what lives here is the shared shell; what stays at a call site is genuinely
 * per-host — the popup's width, and the scrollbar theming the embedded donation
 * form drives from its tenant accents.
 */

/**
 * the popup shell. it is drawn in place, in the top layer, and never taller
 * than the room beside its control.
 *
 * width is the host's: `w-(--anchor-width)` when the popup tracks its
 * control, a fixed track when it doesn't, or sized to its options (never
 * narrower than the control) under a compact select. so is the scrollbar — see
 * `popup_scrollbar_cls`.
 */
export const popup_cls =
  "z-floating max-h-[min(15rem,var(--available-height))] overflow-y-auto overscroll-contain rounded-card bg-popover text-gray-12 shadow-floating outline-none";

/** the app scrollbar for a popup list. */
export const popup_scrollbar_cls = "scrollbars";

/**
 * one option row.
 *
 * `data-selected` is the chosen row and `data-highlighted` the one the
 * keyboard or pointer is on. a select focuses that row, and its fill marks it,
 * so the ring is left to forced colors, which drop the fill. a row rests
 * transparent, hovers at the tint's step 4, and is selected at its step 5.
 */
export const option_cls =
  "flex items-center gap-2 px-4 py-2 text-sm hover:bg-secondary-hover data-highlighted:bg-secondary-hover data-selected:bg-secondary-active not-forced-colors:outline-none";

/** the line that replaces the option rows while a list is empty/loading/failed. */
export const status_cls = "px-4 py-2 text-sm text-gray-11";

/** one wording per status, across every popup. */
export const status_text = {
  loading: "Searching…",
  error: "Failed to load options",
  /** the list has rows, none of them match what was typed */
  no_match: (q: string) => `${q} not found`,
  /** the list itself is empty — nothing to choose from, nothing was typed */
  empty: "No options found",
} as const;

/** rows rendered from a filtered list before the rest are cut. */
export const RESULT_LIMIT = 10;
