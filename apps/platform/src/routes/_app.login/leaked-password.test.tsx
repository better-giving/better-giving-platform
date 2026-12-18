import { createRoutesStub, type ActionFunctionArgs } from "react-router";
import { afterEach, describe, expect, test, vi } from "vitest";
import { cleanup, render } from "vitest-browser-react";
import { cf_block, cf_challenge } from "#/__tests__/fixtures/cf-challenge";

// ./route defines its server loader and action alongside Page; stub server deps
// so only the client side evaluates in browser mode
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

import Page, { clientAction } from "./route";

afterEach(async () => {
  await cleanup();
});

/** the login page whose `.data` submit Cloudflare answers with `thrown` */
async function submit_answered_with(thrown: () => unknown) {
  const Stub = createRoutesStub([
    {
      path: "/login",
      Component: Page as any,
      loader: () => ({ to: "/marketplace", site_domain: "better.giving" }),
      HydrateFallback: () => null,
      action: (args: ActionFunctionArgs) =>
        clientAction({
          ...args,
          serverAction: async () => {
            throw thrown();
          },
        } as any),
      ErrorBoundary: () => <p>error boundary</p>,
    },
  ]);
  const screen = await render(<Stub initialEntries={["/login"]} />);
  await screen
    .getByLabelText("Email", { exact: true })
    .fill("donor@example.com");
  await screen.getByLabelText("Password", { exact: true }).fill("12345678");
  await screen.getByRole("button", { name: "Log in", exact: true }).click();
  return screen;
}

describe("/login clientAction passes through what it does not handle", () => {
  const args = (serverAction: () => Promise<unknown>) =>
    ({ request: new Request("http://localhost/login"), serverAction }) as any;

  test("resolves to what serverAction resolves", async () => {
    const data = { ok: true };
    await expect(clientAction(args(async () => data))).resolves.toBe(data);
  });

  test.each([
    ["a cf block", cf_block()],
    ["a redirect", new Response(null, { status: 302 })],
    ["a plain Error", new Error("boom")],
  ])("rethrows the same instance for %s", async (_, thrown) => {
    await expect(
      clientAction(
        args(async () => {
          throw thrown;
        })
      )
    ).rejects.toBe(thrown);
  });
});

describe("/login challenged for a leaked password", () => {
  test("keeps the form and asks for a password reset", async () => {
    const screen = await submit_answered_with(cf_challenge);

    const notice = screen.getByRole("alert");
    await expect
      .element(notice)
      .toMatchTextContent(
        "This email and password appeared in a known data breach, so we stopped this login to keep your account safe."
      );
    await expect.element(notice).toHaveFocus();
    await expect
      .element(screen.getByRole("link", { name: "Reset your password" }))
      .toHaveAttribute("href", "/login/reset?redirect=%2Fmarketplace");
    await expect
      .element(screen.getByLabelText("Email", { exact: true }))
      .toHaveValue("donor@example.com");
  });

  test("a 403 that is not a challenge still reaches the error boundary", async () => {
    const screen = await submit_answered_with(cf_block);

    await expect.element(screen.getByText("error boundary")).toBeVisible();
    expect(screen.getByText("known data breach").query()).toBeNull();
  });
});
