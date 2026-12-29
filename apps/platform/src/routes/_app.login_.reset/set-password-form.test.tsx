import {
  type ActionFunctionArgs,
  createRoutesStub,
  UNSAFE_ErrorResponseImpl as ErrorResponseImpl,
} from "react-router";
import { afterEach, describe, expect, test, vi } from "vitest";
import { cleanup, render } from "vitest-browser-react";
import { cf_block, cf_challenge } from "#/__tests__/fixtures/cf-challenge";
import { TurnstileProvider, type TurnstileApi } from "#/components/turnstile";
import { RATE_LIMIT_MSG } from "#/helpers/rate-limit";
import { Expired } from "./expired";
import { InitForm } from "./init-form";
import { clientAction } from "./route";
import { SetPasswordForm } from "./set-password-form";

// ./route re-exports the server loader and action from ./api
vi.mock("./api", () => ({ PRIVATE: {}, action: vi.fn(), loader: vi.fn() }));

afterEach(async () => {
  await cleanup();
  window.turnstile = undefined;
});

const too_many_429 = () =>
  new ErrorResponseImpl(
    429,
    "Too Many Requests",
    "Too many requests. Try again in 60 seconds."
  );

describe("SetPasswordForm", () => {
  test("asks the password manager for a new password saved under the account", async () => {
    const Stub = createRoutesStub([
      {
        path: "/login/reset",
        Component: () => <SetPasswordForm email="d@example.com" token="tok" />,
      },
    ]);
    const screen = await render(<Stub initialEntries={["/login/reset"]} />);

    for (const label of ["New Password", "Confirm New Password"]) {
      await expect
        .element(screen.getByLabelText(label, { exact: true }))
        .toHaveAttribute("autocomplete", "new-password");
    }

    // a manager reads the account off a visible-type field, never a hidden one
    const username = screen.container.querySelector<HTMLInputElement>(
      'input[autocomplete="username"]'
    );
    expect(username?.type).toBe("text");
    expect(username?.value).toBe("d@example.com");
  });

  test("posts application/x-www-form-urlencoded with plain username, password, token, and intent", async () => {
    let captured: { content_type: string | null; body: string } | undefined;
    const Stub = createRoutesStub([
      {
        path: "/login/reset",
        Component: () => <SetPasswordForm email="d@example.com" token="tok" />,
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
    const screen = await render(<Stub initialEntries={["/login/reset"]} />);

    await screen
      .getByLabelText("New Password", { exact: true })
      .fill("ValidPass1!");
    await screen
      .getByLabelText("Confirm New Password", { exact: true })
      .fill("ValidPass1!");
    await screen.getByRole("button", { name: "Confirm", exact: true }).click();

    await vi.waitFor(() => expect(captured).toBeDefined());
    expect(captured!.content_type).toMatch(
      /^application\/x-www-form-urlencoded\b/
    );
    const params = new URLSearchParams(captured!.body);
    expect(Array.from(params.entries())).toHaveLength(5);
    expect(Object.fromEntries(params)).toEqual({
      token: "tok",
      username: "d@example.com",
      password: "ValidPass1!",
      password_confirmation: "ValidPass1!",
      intent: "confirm",
    });
  });

  test("a new password Cloudflare challenges as leaked asks for a different one", async () => {
    const Stub = createRoutesStub([
      {
        path: "/login/reset",
        Component: () => <SetPasswordForm email="d@example.com" token="tok" />,
        HydrateFallback: () => null,
        action: (args: ActionFunctionArgs) =>
          clientAction({
            ...args,
            serverAction: async () => {
              throw cf_challenge();
            },
          } as any),
        ErrorBoundary: () => <p>error boundary</p>,
      },
    ]);
    const screen = await render(<Stub initialEntries={["/login/reset"]} />);

    await screen
      .getByLabelText("New Password", { exact: true })
      .fill("ValidPass1!");
    await screen
      .getByLabelText("Confirm New Password", { exact: true })
      .fill("ValidPass1!");
    await screen.getByRole("button", { name: "Confirm", exact: true }).click();

    await expect
      .element(
        screen.getByText("found in a known data breach, choose a different one")
      )
      .toBeVisible();
  });

  test("keeps typed passwords and shows a wait-a-minute notice on 429", async () => {
    const Stub = createRoutesStub([
      {
        path: "/login/reset",
        Component: () => <SetPasswordForm email="d@example.com" token="tok" />,
        HydrateFallback: () => null,
        action: (args: ActionFunctionArgs) =>
          clientAction({
            ...args,
            serverAction: async () => {
              throw too_many_429();
            },
          } as any),
        ErrorBoundary: () => <p>error boundary</p>,
      },
    ]);
    const screen = await render(<Stub initialEntries={["/login/reset"]} />);

    await screen
      .getByLabelText("New Password", { exact: true })
      .fill("ValidPass1!");
    await screen
      .getByLabelText("Confirm New Password", { exact: true })
      .fill("ValidPass1!");
    await screen.getByRole("button", { name: "Confirm", exact: true }).click();

    const notice = screen.getByRole("alert");
    await expect.element(notice).toHaveTextContent(RATE_LIMIT_MSG);
    await expect.element(notice).toHaveFocus();
    await expect
      .element(screen.getByLabelText("New Password", { exact: true }))
      .toHaveValue("ValidPass1!");
    await expect
      .element(screen.getByLabelText("Confirm New Password", { exact: true }))
      .toHaveValue("ValidPass1!");
  });
});

describe("/login/reset init and expired forms", () => {
  test("InitForm keeps typed email and shows wait-a-minute notice on 429", async () => {
    const Stub = createRoutesStub([
      {
        path: "/login/reset",
        Component: () => <InitForm to="/marketplace" />,
        HydrateFallback: () => null,
        action: (args: ActionFunctionArgs) =>
          clientAction({
            ...args,
            serverAction: async () => {
              throw too_many_429();
            },
          } as any),
        ErrorBoundary: () => <p>error boundary</p>,
      },
    ]);
    const screen = await render(<Stub initialEntries={["/login/reset"]} />);

    await screen.getByPlaceholder("Email address").fill("d@example.com");
    await screen
      .getByRole("button", { name: "Send Code", exact: true })
      .click();

    const notice = screen.getByRole("alert");
    await expect.element(notice).toHaveTextContent(RATE_LIMIT_MSG);
    await expect.element(notice).toHaveFocus();
    await expect
      .element(screen.getByPlaceholder("Email address"))
      .toHaveValue("d@example.com");
  });

  test("InitForm and Expired block submit until Turnstile mints a token and recover from error", async () => {
    type RenderOpts = Parameters<TurnstileApi["render"]>[1];
    let opts: RenderOpts | undefined;
    const reset = vi.fn();
    window.turnstile = {
      render: vi.fn((_el, o) => {
        opts = o;
        return "w-reset";
      }),
      reset,
      remove: vi.fn(),
    };

    const InitStub = createRoutesStub([
      {
        path: "/login/reset",
        Component: () => <InitForm to="/marketplace" />,
        HydrateFallback: () => null,
      },
    ]);
    const init_screen = await render(
      <TurnstileProvider site_key="0xTEST">
        <InitStub initialEntries={["/login/reset"]} />
      </TurnstileProvider>
    );

    const send_btn = init_screen.getByRole("button", {
      name: "Send Code",
      exact: true,
    });
    await vi.waitFor(() => expect(opts).toBeDefined());
    await expect.element(send_btn).toBeDisabled();

    opts!["error-callback"]();
    await expect
      .element(init_screen.getByRole("alert"))
      .toMatchTextContent("Security check failed.");
    await init_screen
      .getByRole("button", { name: "Try again", exact: true })
      .click();
    await vi.waitFor(() => expect(reset).toHaveBeenCalledWith("w-reset"));

    opts!.callback("tok_init");
    await expect.element(send_btn).toBeEnabled();

    await cleanup();
    opts = undefined;

    const ExpiredStub = createRoutesStub([
      {
        path: "/login/reset",
        Component: () => <Expired email="d@example.com" to="/marketplace" />,
        HydrateFallback: () => null,
        action: (args: ActionFunctionArgs) =>
          clientAction({
            ...args,
            serverAction: async () => {
              throw too_many_429();
            },
          } as any),
      },
    ]);
    const exp_screen = await render(
      <TurnstileProvider site_key="0xTEST">
        <ExpiredStub initialEntries={["/login/reset"]} />
      </TurnstileProvider>
    );

    const resend_btn = exp_screen.getByRole("button", {
      name: "Resend reset email",
      exact: true,
    });
    await vi.waitFor(() => expect(opts).toBeDefined());
    await expect.element(resend_btn).toBeDisabled();

    opts!.callback("tok_exp");
    await expect.element(resend_btn).toBeEnabled();
    await resend_btn.click();

    await expect
      .element(exp_screen.getByRole("alert"))
      .toHaveTextContent(RATE_LIMIT_MSG);
    await expect.element(resend_btn).toBeDisabled();
  });
});

describe("/login/reset clientAction passes through what it does not handle", () => {
  const args = (serverAction: () => Promise<unknown>) =>
    ({
      request: new Request("http://localhost/login/reset"),
      serverAction,
    }) as any;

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
