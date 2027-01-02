import { afterEach, describe, expect, test, vi } from "vitest";
import { doc_args } from "$/__tests__/fixtures/route-args";
import { loader } from "./[robots.txt]";

const fetch_robots = async (url: string) => {
  const res = (await loader({
    ...doc_args(new Request(url)),
    params: {},
    context: {},
  } as any)) as Response;
  return { status: res.status, body: await res.text() };
};

afterEach(() => {
  vi.unstubAllEnvs();
});

describe("robots.txt", () => {
  test("allows crawling and advertises the sitemap by default", async () => {
    const { status, body } = await fetch_robots(
      "https://better.giving/robots.txt"
    );
    expect(status).toBe(200);
    expect(body).toContain("Allow: /");
    expect(body).toContain("Disallow: /admin/");
    expect(body).not.toMatch(/^Disallow:\s*\/\s*$/m);
    expect(body).toContain("Sitemap: https://better.giving/sitemap.xml");
  });

  test("omits the sitemap without adding Disallow: / when ROBOTS_NOINDEX=on", async () => {
    vi.stubEnv("ROBOTS_NOINDEX", "on");
    const { status, body } = await fetch_robots(
      "https://better-giving.dev/robots.txt"
    );
    expect(status).toBe(200);
    expect(body).toContain("Allow: /");
    expect(body).toContain("Disallow: /admin/");
    expect(body).not.toMatch(/^Disallow:\s*\/\s*$/m);
    expect(body).not.toContain("Sitemap:");
  });
});
