import { describe, expect, it } from "vitest";
import { resources } from "#/routes/_app.resources/data";
import { mental_health } from "#/routes/nonprofits.$slug/contexts/mental-health";
import { BLOB_STORE_HOST, STATIC_ORIGIN, static_url } from "./urls";

const ORIGIN = "https://cdn.better.giving";

describe("static_url", () => {
  it("serves an ordinary nested key from the static origin unchanged", () => {
    expect(STATIC_ORIGIN).toBe(ORIGIN);
    expect(static_url("partners/1.webp")).toBe(
      `${ORIGIN}/migrated/static/partners/1.webp`
    );
    expect(
      static_url("about-better-giving-HXqlfIWwctto66xyOTStih3rWj9Ajg")
    ).toBe(
      `${ORIGIN}/migrated/static/about-better-giving-HXqlfIWwctto66xyOTStih3rWj9Ajg`
    );
  });

  it("escapes the literal percent so the browser sends %2520 and %2526", () => {
    expect(static_url("F%20-%20Mental%20Health%20%26%20Crisis.webp")).toBe(
      `${ORIGIN}/migrated/static/F%2520-%2520Mental%2520Health%2520%2526%2520Crisis.webp`
    );
  });

  it("keeps the mental health hero on its original object path", () => {
    expect(mental_health.hero).toBe(
      `${ORIGIN}/migrated/static/F%2520-%2520Mental%2520Health%2520%2526%2520Crisis%2520Intervention.webp`
    );
    expect(new URL(mental_health.hero).pathname).toBe(
      "/migrated/static/F%2520-%2520Mental%2520Health%2520%2526%2520Crisis%2520Intervention.webp"
    );
  });

  it("leaves the legacy blob host as it was", () => {
    expect(BLOB_STORE_HOST).toBe(
      "cnfc6hjkztdschkg.public.blob.vercel-storage.com"
    );
    expect(mental_health.hero).not.toContain(BLOB_STORE_HOST);
  });
});

describe("resources", () => {
  it("serves every download from the static origin", () => {
    expect(resources).toHaveLength(10);
    for (const resource of resources) {
      expect(resource.url).toMatch(
        /^https:\/\/cdn\.better\.giving\/resources\/[a-z0-9-]+\.pdf$/
      );
    }
  });
});
