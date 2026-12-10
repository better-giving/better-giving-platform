/** why a campaign can't be featured: the action refuses with these, and a
 * star that can't be pressed names them */
export const FEATURE_REFUSAL = {
  own: "Only supporter campaigns can be featured.",
  closed: "A closed campaign can't be featured.",
  ended: "An ended campaign can't be featured.",
  draft: "A draft campaign can't be featured.",
} as const;
