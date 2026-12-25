import { type MiddlewareFunction, RouterContextProvider } from "react-router";
import { describe, expect, test, vi } from "vitest";
import { doc_args } from "$/__tests__/fixtures/route-args";

vi.mock("#/.server/auth/auth", () => ({
  auth: { api: { getSession: vi.fn(async () => null) } },
}));

import { loader as login_loader } from "#/routes/_app.login/route";
import { middleware as dashboard_middleware } from "#/routes/dashboard/route";
import { middleware as allow_middleware } from "./route";

const ORIGIN = "https://app.example";

/** where a signed-out visit to `path` is sent, before any loader runs */
const sent_to = async (middleware: MiddlewareFunction[], path: string) => {
  const next = vi.fn();
  const thrown = await Promise.resolve(
    middleware[0](
      {
        ...doc_args(new Request(new URL(path, ORIGIN))),
        params: {},
        context: new RouterContextProvider(),
      } as any,
      next
    )
  ).catch((x: unknown) => x);
  expect(next).not.toHaveBeenCalled();
  return new URL((thrown as Response).headers.get("location") ?? "", ORIGIN);
};

describe("signed-out visitor", () => {
  test("opens login, which is handed the allow page with its whole query", async () => {
    const arrival =
      "/admin/connector/allow?client=claude&state=s.1~a_b-c&next=https%3A%2F%2Fevil.example%2F%3Fa%3D1%26b%3D2&redirect=%2F%2Fevil.example";

    const to = await sent_to(allow_middleware, arrival);

    expect(to.origin).toBe(ORIGIN);
    expect(to.pathname).toBe("/login");
    expect(await login_loader(doc_args(new Request(to)) as any)).toEqual({
      to: arrival,
    });
  });

  test("opens sign up from another protected page", async () => {
    const to = await sent_to(
      dashboard_middleware,
      "/dashboard?referrer=ABC123"
    );

    expect(to.pathname).toBe("/signup");
    expect(to.searchParams.get("redirect")).toBe("/dashboard?referrer=ABC123");
    // the root loader stores a referral from the page it lands on
    expect(to.searchParams.get("referrer")).toBe("ABC123");
  });
});
