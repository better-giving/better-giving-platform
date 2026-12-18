import { describe, expect, it } from "vitest";
import { linkGroups } from "./constants";

describe("admin sidebar", () => {
  // exact-match `end` keeps the parent nav link clickable on nested routes
  // (e.g. /admin/:id/campaigns/new)
  it("keeps Campaigns clickable under a campaign route and leaves the other ends", () => {
    const titles = linkGroups
      .flatMap((group) => group.links)
      .filter((item) => item.end)
      .map((item) => item.title);
    // membership, not sidebar order — a reorder is not an exact-match change
    expect(new Set(titles)).toEqual(new Set(["Dashboard", "Campaigns"]));
  });
});
