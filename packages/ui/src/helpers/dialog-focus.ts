const TABBABLE =
  "a[href], area[href], button, input:not([type=hidden]), select, textarea, summary, iframe, audio[controls], video[controls], [contenteditable]:not([contenteditable=false]), [tabindex]";

/** whether a keyboard would reach `el`: enabled, in the tab order, visible and
 *  not `inert`, and of a radio group the checked option, or any when none is */
export function in_tab_order(el: HTMLElement): boolean {
  if (
    el.matches(":disabled, [inert], [inert] *") ||
    el.tabIndex < 0 ||
    !el.checkVisibility({ visibilityProperty: true })
  )
    return false;
  if (!(el instanceof HTMLInputElement) || el.type !== "radio") return true;
  if (el.checked || !el.name) return true;
  const group = `input[type=radio][name="${CSS.escape(el.name)}"]:checked`;
  return !(el.form ?? el.ownerDocument).querySelector(group);
}

/**
 * moves focus into a dialog as it opens, for `DialogContent`'s `initialFocus`:
 * to `chosen` when it takes focus, else to what already has focus in the
 * dialog (an app's `autoFocus`), else to the first control a keyboard would
 * reach, else to the dialog itself. a text field it focuses is selected in
 * full; one the app focused keeps the app's own selection.
 *
 * `initialFocus` focuses and selects whatever it is given, so it gets an
 * element that can't take focus, and leaves things as they are here.
 */
export function focus_into(
  content: HTMLElement,
  chosen: HTMLElement | null | undefined
): HTMLElement {
  const doc = content.ownerDocument;
  const settled = doc.createElement("span");
  const held = doc.activeElement;
  const take = (el: HTMLElement) => {
    el.focus({ preventScroll: true });
    if (doc.activeElement !== el) return false;
    if (el instanceof HTMLInputElement) el.select();
    return true;
  };
  if (chosen && chosen !== held && take(chosen)) return settled;
  if (held !== content && content.contains(held)) return settled;
  const first = [...content.querySelectorAll<HTMLElement>(TABBABLE)].find(
    in_tab_order
  );
  if (!first || !take(first)) content.focus({ preventScroll: true });
  return settled;
}
