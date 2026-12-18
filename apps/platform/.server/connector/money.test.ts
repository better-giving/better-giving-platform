import { afterEach, describe, expect, test, vi } from "vitest";

const env_over = vi.hoisted(() => ({
  server: "https://server.example",
  vite: "https://vite.example",
}));

vi.mock("../env", async (io) => {
  const real = await io<typeof import("../env")>();
  return {
    ...real,
    get base_url() {
      return env_over.server;
    },
  };
});

vi.mock("#/constants/env", async (io) => {
  const real = await io<typeof import("#/constants/env")>();
  return {
    ...real,
    get base_url() {
      return env_over.vite;
    },
  };
});

const { absolute } = await import("./money");

describe("absolute", () => {
  afterEach(() => {
    env_over.server = "https://server.example";
    env_over.vite = "https://vite.example";
  });

  test("builds urls from $/env BASE_URL rather than #/constants/env VITE_BASE_URL", () => {
    expect(absolute("/admin/42/dashboard/payouts")).toBe(
      "https://server.example/admin/42/dashboard/payouts"
    );
  });

  test("adds a leading slash and trims trailing slashes on base_url", () => {
    env_over.server = "https://server.example///";
    expect(absolute("photo-upload?token=abc")).toBe(
      "https://server.example/photo-upload?token=abc"
    );
  });
});
