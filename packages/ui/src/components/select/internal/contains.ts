import { matchRanges } from "@ui-sdk/core/text-match";

/** the comboboxes' default match, whatever the case or accents. */
export const contains = (text: string, q: string) =>
  matchRanges(text, q, "contains").length > 0;
