import { afterEach, describe, expect, test, vi } from "vitest";
import { doc_args } from "#/__tests__/fixtures/route-args";

const site_exists_mock = vi.hoisted(() => vi.fn());

vi.mock("$/pg/db", () => ({ db: {} }));
vi.mock("$/site-auth/flow", () => ({
  site_exists: site_exists_mock,
}));

afterEach(() => {
  vi.unstubAllEnvs();
  vi.resetModules();
  site_exists_mock.mockReset();
});

const post = async (action: typeof import("./route").action, site: string) => {
  const form = new FormData();
  form.set("site", site);
  return action(
    doc_args(
      new Request("https://app.test/login/site", {
        method: "POST",
        body: form,
      })
    ) as never
  );
};

describe("/login/site with configured SITE_DOMAIN", () => {
  test("loader exposes SITE_DOMAIN and action strips that domain suffix", async () => {
    vi.stubEnv("SITE_DOMAIN", "better-giving.dev");
    vi.resetModules();
    const { action, loader } = await import("./route");

    expect(loader()).toEqual({ site_domain: "better-giving.dev" });

    site_exists_mock.mockImplementation(async (_db, label: string) =>
      label === "demo" ? "demo" : null
    );

    for (const typed of [
      "demo",
      " Demo.better-giving.dev ",
      "https://demo.better-giving.dev/",
    ]) {
      const res = (await post(action, typed)) as Response;
      expect(res.headers.get("location")).toBe("/auth/site/demo");
    }

    const wrong_domain = (await post(action, "demo.better.giving")) as {
      error?: string;
      site?: string;
    };
    expect(wrong_domain.error).toBe(
      "No hosted site has that address. Check it and try again."
    );
    expect(wrong_domain.site).toBe("demo.better.giving");
  });
});
