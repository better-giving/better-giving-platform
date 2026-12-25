import type { MouseEvent } from "react";

/** jumps to the link's `#hash` without adding a history entry. with an entry the
 *  router didn't make, Back in safari would drop the hash but leave the picked
 *  app on screen. it is still the browser's own jump, which the panels need to
 *  become `:target` */
export function replace_hash(e: MouseEvent<HTMLAnchorElement>) {
  if (e.button !== 0 || e.metaKey || e.ctrlKey || e.shiftKey || e.altKey) {
    return;
  }
  e.preventDefault();
  window.location.replace(e.currentTarget.hash);
}
