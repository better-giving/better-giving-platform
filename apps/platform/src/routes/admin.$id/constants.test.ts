import { describe, expect, it } from "vitest";
import { linkGroups } from "./constants";

describe("admin sidebar", () => {
  // pin: only Dashboard and Campaigns carry `end: true`, so nested routes
  // (e.g. /admin/:id/campaigns/new) keep the parent nav link clickable.
  it("keeps Campaigns clickable under a campaign route and leaves the other ends", () => {
    const titles = linkGroups
      .flatMap((group) => group.links)
      .filter((item) => item.end)
      .map((item) => item.title);
    // membership, not sidebar order — a reorder is not an exact-match change
    expect(new Set(titles)).toEqual(new Set(["Dashboard", "Campaigns"]));
  });
});
