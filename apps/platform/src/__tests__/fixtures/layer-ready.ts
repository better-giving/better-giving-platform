import { expect } from "vitest";

const next_frame = () =>
  new Promise<void>((r) => requestAnimationFrame(() => r()));

/**
 * a dialog takes Escape and outside presses as it opens, and makes the page
 * behind it inert after its first paint. a press before then can hit no
 * listener, so "the dialog stayed open" proves nothing. same wait as
 * `layer_ready` in packages/ui's modal.test.tsx.
 */
export async function layer_ready() {
  await expect
    .poll(() => document.querySelector("body > [inert]"))
    .not.toBeNull();
  await next_frame();
}

/** frames for a handler that would have closed the dialog to have run */
export async function settle_frames(n = 3) {
  for (let i = 0; i < n; i++) await next_frame();
}
