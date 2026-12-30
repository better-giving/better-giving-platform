import { renderToString } from "react-dom/server";
import {
  type ActionFunctionArgs,
  createRoutesStub,
  UNSAFE_ErrorResponseImpl as ErrorResponseImpl,
} from "react-router";
import { afterEach, describe, expect, test, vi } from "vitest";
import { cleanup, render } from "vitest-browser-react";
import { userEvent } from "vitest/browser";
import { cf_block, cf_challenge } from "#/__tests__/fixtures/cf-challenge";
import { TurnstileProvider, type TurnstileApi } from "#/components/turnstile";
import { TURNSTILE_FIELD } from "@/turnstile";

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
  window.turnstile = undefined;
});

/** the login page whose `.data` submit Cloudflare answers with `thrown` */
async function submit_answered_with(thrown: () => unknown) {
  const loader = vi.fn(() => ({ to: "/marketplace" }));
  const Stub = createRoutesStub([
    {
      path: "/login",
      Component: Page as any,
      loader,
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
  return Object.assign(screen, { loader });
}

describe("/login clientAction passes through what it does not handle", () => {
  const args = (serverAction: () => Promise<unknown>) =>
    ({ request: new Request("http://localhost/login"), serverAction }) as any;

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

describe("/login rate limit (429)", () => {
  test("keeps typed inputs and shows a wait-a-minute notice on 429", async () => {
    const screen = await submit_answered_with(
      () =>
        new ErrorResponseImpl(
          429,
          "Too Many Requests",
          "Too many requests. Try again in 60 seconds."
        )
    );

    const notice = screen.getByRole("alert");
    await expect
      .element(notice)
      .toHaveTextContent("Too many attempts. Wait a minute and try again.");
    await expect.element(notice).toHaveFocus();
    expect(screen.loader).toHaveBeenCalledTimes(1);
    await expect
      .element(screen.getByLabelText("Email", { exact: true }))
      .toHaveValue("donor@example.com");
    await expect
      .element(screen.getByLabelText("Password", { exact: true }))
      .toHaveValue("12345678");
  });
});

describe("/login Turnstile submit guard", () => {
  test.each([
    { site_key: "0xTEST", disabled: true },
    { site_key: undefined, disabled: false },
  ])(
    "before hydration, Log in has disabled=$disabled with site key $site_key",
    ({ site_key, disabled }) => {
      const Stub = createRoutesStub([
        { id: "login", path: "/login", Component: Page },
      ]);
      const html = renderToString(
        <TurnstileProvider site_key={site_key}>
          <Stub
            initialEntries={["/login"]}
            hydrationData={{ loaderData: { login: { to: "/marketplace" } } }}
          />
        </TurnstileProvider>
      );
      const doc = new DOMParser().parseFromString(html, "text/html");
      const submit = [...doc.querySelectorAll("button")].find(
        (button) => button.type === "submit" && button.textContent === "Log in"
      );
      expect(submit?.disabled).toBe(disabled);
    }
  );

  test("blocks submit until token, re-blocks on refusal reset, preserves input focus on error, and deduplicates server failure", async () => {
    type RenderOpts = Parameters<TurnstileApi["render"]>[1];
    let opts: RenderOpts | undefined;
    const reset = vi.fn();
    window.turnstile = {
      render: vi.fn((_el, o) => {
        opts = o;
        return "w-login";
      }),
      reset,
      remove: vi.fn(),
    };

    const tokens: FormDataEntryValue[] = [];
    const refuse = async ({ request }: ActionFunctionArgs) => {
      tokens.push((await request.formData()).get(TURNSTILE_FIELD) ?? "");
      return {
        receivedValues: {},
        errors: {
          root: {
            server: {
              type: "value",
              message: "Security check failed. Try again.",
            },
          },
        },
      };
    };

    const Stub = createRoutesStub([
      {
        path: "/login",
        Component: Page as any,
        loader: () => ({ to: "/marketplace" }),
        HydrateFallback: () => null,
        action: (args: ActionFunctionArgs) =>
          clientAction({
            ...args,
            serverAction: () => refuse(args),
          } as Parameters<typeof clientAction>[0]),
      },
    ]);

    const screen = await render(
      <TurnstileProvider site_key="0xTEST">
        <Stub initialEntries={["/login"]} />
      </TurnstileProvider>
    );

    const submit = screen.getByRole("button", { name: "Log in", exact: true });
    await vi.waitFor(() => expect(opts).toBeDefined());
    await expect.element(submit).toHaveAttribute("aria-disabled", "true");
    await expect
      .element(screen.getByText("Checking your browser…", { exact: true }))
      .toBeVisible();

    const email = screen.getByLabelText("Email", { exact: true });
    const password = screen.getByLabelText("Password", { exact: true });
    await email.fill("donor@example.com");
    await password.fill("12345678");
    const button = submit.element() as HTMLButtonElement;
    button.click();
    await password.click();
    await userEvent.keyboard("{Enter}");
    button.form!.requestSubmit();

    await email.click();

    opts!["error-callback"]();
    const err_alert = screen.getByRole("alert");
    await expect
      .element(err_alert)
      .toMatchTextContent("Security check failed.");
    await expect.element(email).toHaveFocus();
    await expect.element(submit).toHaveAttribute("aria-disabled", "true");
    await expect
      .element(submit)
      .toHaveAttribute("aria-describedby", err_alert.element().id);

    await screen
      .getByRole("button", { name: "Try again", exact: true })
      .click();
    await vi.waitFor(() => expect(reset).toHaveBeenCalledWith("w-login"));
    await expect.element(submit).toHaveFocus();

    opts!.callback("tok_login_1");
    await expect.element(submit).not.toHaveAttribute("aria-disabled");

    await submit.click();
    await expect
      .element(screen.getByRole("alert"))
      .toHaveTextContent("Security check failed. Try again.");
    expect(tokens).toEqual(["tok_login_1"]);
    await expect.element(submit).toHaveAttribute("aria-disabled", "true");
    button.form!.requestSubmit();

    opts!["error-callback"]();
    await expect
      .element(screen.getByRole("button", { name: "Try again", exact: true }))
      .toBeVisible();
    expect(
      screen.getByText("Security check failed. Try again.").query()
    ).toBeNull();
    await expect.element(screen.getByRole("alert")).toHaveFocus();

    await screen
      .getByRole("button", { name: "Try again", exact: true })
      .click();
    expect(screen.getByRole("alert").query()).toBeNull();

    opts!.callback("tok_login_2");
    await expect.element(submit).not.toHaveAttribute("aria-disabled");
    expect(screen.getByRole("alert").query()).toBeNull();
    await submit.click();
    await expect
      .element(screen.getByRole("alert"))
      .toHaveTextContent("Security check failed. Try again.");
    expect(tokens).toEqual(["tok_login_1", "tok_login_2"]);
  });
});
