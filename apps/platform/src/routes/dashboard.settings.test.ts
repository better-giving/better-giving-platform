import { describe, expect, it } from "vitest";
import { loader } from "./dashboard.settings";

describe("old /dashboard/settings link", () => {
  it("301s to the donor dashboard instead of a 404", () => {
    const res = loader();
    expect(res.status).toBe(301);
    expect(res.headers.get("location")).toBe("/dashboard");
    expect(res.headers.get("cache-control")).toBe(
      "public, max-age=3600, s-maxage=86400"
    );
  });
});
