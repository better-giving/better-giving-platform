import { describe, expect, test, vi } from "vitest";

const npo_get = vi.hoisted(() => vi.fn());
vi.mock("$/pg/queries/npo", () => ({ npo_get }));
vi.mock("$/pg/queries/supporter-campaign", () => ({
  sc_waiting_count: vi.fn(async () => 0),
}));
vi.mock("#/.server/auth", async () =>
  (await import("$/auth/test-utils")).make_auth_mock({
    user_ctx: true,
    middleware: true,
  })
);

import { admin_ctx, admin_layout_mdlwr, user_ctx } from "#/.server/auth";
import { loader, middleware } from "./route";

const NPO_ID = 11;

const load = () =>
  loader({
    request: new Request("https://app.test/admin/11/dashboard"),
    context: {
      get: (k: unknown) =>
        k === admin_ctx ? NPO_ID : k === user_ctx ? { id: "u-1" } : undefined,
    },
  } as any);

describe("npo admin layout wiring", () => {
  // wiring pin: the other tests call the middleware itself or stub it, and the
  // staff pair (`auth_mdlwr`, `admin_mdlwr`) here would lose the hosted and
  // held answers
  test("the layout is gated by the admin layout middleware alone", () => {
    expect(middleware).toEqual([admin_layout_mdlwr]);
  });
});

describe("npo admin layout loader", () => {
  // a returned Response reaches the route as its data, and `meta` reads
  // `endow.name` off the body text
  test("an npo that doesn't exist throws a 404 to the error boundary", async () => {
    npo_get.mockResolvedValue(undefined);

    await expect(load()).rejects.toMatchObject({ status: 404 });
  });

  test("a found npo's data names it for the frame", async () => {
    npo_get.mockResolvedValue({
      name: "Lantern",
      logo: "",
      allocation: {},
      payout_minimum: 0,
    });

    expect(await load()).toMatchObject({
      id: NPO_ID,
      endow: { name: "Lantern", payout_minimum: 0 },
    });
  });
});
