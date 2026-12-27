import { userEvent } from "vitest/browser";

/** types dates into the focused segments of a date field, `mmddyyyy` each. a
 *  full segment hands focus to the next a frame later, so a key sent within
 *  that frame would land in the old one */
export async function type_digits(digits: string) {
  for (const digit of digits) {
    await userEvent.keyboard(digit);
    await new Promise((r) => requestAnimationFrame(() => setTimeout(r)));
  }
}
