import { createRoutesStub } from "react-router";
import { afterEach, describe, expect, test, vi } from "vitest";
import { cleanup, render } from "vitest-browser-react";

// ./route defines its server loader and action alongside Page; stub server deps
// so only the form wiring evaluates in browser mode
vi.mock("#/.server/auth", () => ({
  auth: {},
  get_session: vi.fn(),
  request_password_reset: vi.fn(),
}));
vi.mock("#/.server/auth/login-link", () => ({
  check_email_url: vi.fn(),
  request_login_link: vi.fn(),
}));
vi.mock("#/.server/auth/sign-in", () => ({
  is_sign_in_throttled: vi.fn(),
}));
vi.mock("#/.server/toast", () => ({ dataWithError: vi.fn() }));
vi.mock("drizzle-orm", () => ({ eq: vi.fn() }));
vi.mock("$/env", () => ({ site_domain: "better.giving" }));
vi.mock("$/pg/db", () => ({ db: {} }));
vi.mock("$/pg/queries/user", () => ({ user_npos: vi.fn() }));
vi.mock("$/pg/schema/auth", () => ({ account: {}, user: {} }));
vi.mock("$/turnstile", () => ({
  read_turnstile_token: vi.fn(),
  TURNSTILE_ERROR_MSG: "Security check failed. Try again.",
  verify_turnstile: vi.fn(),
}));

import Page from "./route";

afterEach(async () => {
  await cleanup();
});

describe("/login submit encoding", () => {
  test("posts application/x-www-form-urlencoded with plain username and password", async () => {
    let captured: { content_type: string | null; body: string } | undefined;
    const Stub = createRoutesStub([
      {
        path: "/login",
        Component: Page as any,
        loader: () => ({ to: "/marketplace", site_domain: "better.giving" }),
        HydrateFallback: () => null,
        action: async ({ request }) => {
          captured = {
            content_type: request.headers.get("content-type"),
            body: await request.text(),
          };
          return null;
        },
      },
    ]);
    const screen = await render(<Stub initialEntries={["/login"]} />);

    await screen
      .getByLabelText("Email", { exact: true })
      .fill("donor@example.com");
    await screen.getByLabelText("Password", { exact: true }).fill("12345678");
    await screen.getByRole("button", { name: "Log in", exact: true }).click();

    await vi.waitFor(() => expect(captured).toBeDefined());
    expect(captured!.content_type).toMatch(
      /^application\/x-www-form-urlencoded\b/
    );
    const params = new URLSearchParams(captured!.body);
    expect(Array.from(params.entries())).toHaveLength(2);
    expect(Object.fromEntries(params)).toEqual({
      username: "donor@example.com",
      password: "12345678",
    });
  });

  test("surfaces validation errors on the renamed username field", async () => {
    const Stub = createRoutesStub([
      {
        path: "/login",
        Component: Page as any,
        loader: () => ({ to: "/marketplace", site_domain: "better.giving" }),
        HydrateFallback: () => null,
      },
    ]);
    const screen = await render(<Stub initialEntries={["/login"]} />);

    await screen.getByLabelText("Email", { exact: true }).fill("not-an-email");
    await screen.getByLabelText("Password", { exact: true }).fill("12345678");
    await screen.getByRole("button", { name: "Log in", exact: true }).click();

    await expect
      .element(screen.getByText("invalid email format", { exact: true }))
      .toBeVisible();
  });
});
