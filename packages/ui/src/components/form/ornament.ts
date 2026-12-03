/**
 * hit areas for an interactive ornament sitting inside a field's box — the
 * drawer chevron, the clear X, the show-password eye.
 *
 * the glyph is 16-20px, which is under WCAG 2.2 SC 2.5.8's 24px floor, and the
 * spacing exception can't rescue it: the ornament sits ON TOP of the input,
 * which is itself a target. so the hit area is the field's full-height edge
 * rather than a box grown around the glyph — the lane's padding lands the
 * glyph's inner edge exactly where a `right-*`/`left-*` offset would,
 * `items-center` over `inset-y-0` exactly where `top-1/2 -translate-y-1/2`
 * would. same pixel, a target the field's full height.
 *
 * lives beside the field languages rather than in `components/select` because
 * the shape is a field's, not a select's — the password eye and the standalone
 * npo combobox are neither.
 */

/**
 * the outermost trailing lane. the clear X takes this one when a control
 * offers both, so the destructive action is the one under the thumb.
 */
export const ornament_end_cls =
  "absolute inset-y-0 right-0 px-2.5 flex items-center";

/**
 * the second trailing lane, inboard of `ornament_end_cls`.
 *
 * `end-10` clears the widest lane a field draws (10 + 20px glyph + 10), so the
 * two sit side by side instead of stacking on one edge. a control drawing one
 * lane reserves `pe-10` on its input, both `pr-20`, which holds this lane's
 * 20px glyph at `end-10` (80).
 */
export const ornament_end_inboard_cls =
  "absolute inset-y-0 end-10 px-2.5 flex items-center";

/**
 * the trailing 20px-glyph lane — the password eye, mirroring the lock. the
 * text reserve is `ps-10`/`pe-10` (40px), not `Input`'s 38px — 9.5 is off the
 * spacing ladder outside registry files — so the lane (10 + 20 + 10) abuts the
 * text instead of covering where a click should place the caret.
 */
export const ornament_end_field_cls =
  "absolute inset-y-0 end-0 px-2.5 flex items-center";

/** the leading-edge mirror of `ornament_end_field_cls` — the country flag. */
export const ornament_start_cls =
  "absolute inset-y-0 start-0 px-2.5 flex items-center";

/**
 * the exception: a control that GROWS can't use a full-height lane, because
 * full height is the whole tag block and the glyph would float mid-control.
 * so this is an explicit 28px box pinned to the first row instead — over the
 * 24px floor, and centering a 20px glyph in it reproduces `right-2 top-3` to
 * the pixel.
 */
export const ornament_row_cls =
  "absolute right-1 top-2 shrink-0 size-7 flex items-center justify-center";
