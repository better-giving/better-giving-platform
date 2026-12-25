import { bindPersistentLayer } from "@ui-sdk/core";

// the payment element's controller iframe is also named `__privateStripeFrame`
// and served from js.stripe.com. that name alone is not a challenge.
const CHALLENGE =
  /three-ds-2-challenge|three-d-secure|linked-accounts|financial-connections/i;

function is_challenge_frame(frame: HTMLIFrameElement): boolean {
  const fields = [
    frame.getAttribute("src"),
    frame.getAttribute("name"),
    frame.getAttribute("id"),
    frame.getAttribute("title"),
  ];
  return fields.some(
    (value) => value != null && value !== "" && CHALLENGE.test(value)
  );
}

function is_challenge_root(node: Element): boolean {
  if (node instanceof HTMLIFrameElement) return is_challenge_frame(node);
  for (const frame of node.querySelectorAll("iframe")) {
    if (is_challenge_frame(frame)) return true;
  }
  return false;
}

/**
 * while a dialog is open, a 3ds / financial-connections frame stripe
 * appends to `document.body` stays a body child. the dialog box is translated,
 * and that transform is the containing block for `position: fixed`, so moving
 * the frame into the dialog clips a viewport-sized overlay to the box.
 *
 * a claimed frame is a persistent layer: a press on it dismisses nothing, and
 * the dialog leaves it out of `inert`. `on_present` flips only when a matching
 * body child appears or leaves; the dialog uses that to ignore escape and
 * scrim clicks.
 */
export function watch_stripe_challenge(
  on_present: (present: boolean) => void
): () => void {
  const body = document.body;
  const held = new Map<Element, () => void>();
  let present = false;

  const publish = () => {
    const next = held.size > 0;
    if (next === present) return;
    present = next;
    on_present(next);
  };

  const release = (node: Element) => {
    held.get(node)?.();
    held.delete(node);
  };

  // the dialog wraps Tab inside itself. stopping every Tab before it gets
  // there leaves the browser's own order, so the frame appended after the
  // dialog is reachable. a keydown inside a cross-origin frame never arrives
  // here.
  const on_key = (event: KeyboardEvent) => {
    if (event.key === "Tab" && held.size > 0) event.stopPropagation();
  };
  window.addEventListener("keydown", on_key, true);

  const scan = () => {
    for (const node of [...held.keys()])
      if (node.parentElement !== body || !is_challenge_root(node))
        release(node);
    for (const child of body.children)
      if (!held.has(child) && is_challenge_root(child))
        held.set(child, bindPersistentLayer(child as HTMLElement));
    publish();
  };

  // childList sees a frame appended with its src already set. a src, name,
  // id, or title that lands afterwards is an attribute record — being added
  // is not itself a match.
  const observer = new MutationObserver(scan);
  observer.observe(body, {
    childList: true,
    subtree: true,
    attributes: true,
    attributeFilter: ["src", "name", "id", "title"],
  });
  scan();

  return () => {
    observer.disconnect();
    window.removeEventListener("keydown", on_key, true);
    for (const node of [...held.keys()]) release(node);
    publish();
  };
}
