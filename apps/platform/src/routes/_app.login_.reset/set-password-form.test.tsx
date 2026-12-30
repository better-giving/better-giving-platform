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
import { read_turnstile_token } from "$/turnstile";
import { Expired } from "./expired";
import { InitForm } from "./init-form";
import Page, { clientAction } from "./route";
import { SetPasswordForm } from "./set-password-form";

// ./route re-exports the server loader and action from ./api
vi.mock("./api", () => ({ PRIVATE: {}, action: vi.fn(), loader: vi.fn() }));

const WAIT_A_MINUTE = "Too many attempts. Wait a minute and try again.";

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

function through_client_action(
  server_action: (args: ActionFunctionArgs) => Promise<unknown>
) {
  return (args: ActionFunctionArgs) =>
    clientAction({
      ...args,
      serverAction: () => server_action(args),
    } as Parameters<typeof clientAction>[0]);
}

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

  test("keeps passwords and focuses each 429 notice, then focuses the mismatched confirmation on retry", async () => {
    const loader = vi.fn(() => null);
    let attempts = 0;
    const Stub = createRoutesStub([
      {
        path: "/login/reset",
        Component: () => <SetPasswordForm email="d@example.com" token="tok" />,
        loader,
        HydrateFallback: () => null,
        action: through_client_action(async () => {
          if (++attempts <= 2) throw too_many_429();
          return {
            receivedValues: {},
            errors: {
              password_confirmation: {
                type: "value",
                message: "password mismatch",
              },
            },
          };
        }),
        ErrorBoundary: () => <p>error boundary</p>,
      },
    ]);
    const screen = await render(<Stub initialEntries={["/login/reset"]} />);

    const password = screen.getByLabelText("New Password", { exact: true });
    const confirmation = screen.getByLabelText("Confirm New Password", {
      exact: true,
    });
    const submit = screen.getByRole("button", { name: "Confirm", exact: true });
    const notice = screen.getByRole("alert");
    await password.fill("ValidPass1!");
    await confirmation.fill("ValidPass2!");
    for (let attempt = 1; attempt <= 2; attempt++) {
      await submit.click();
      await expect.element(notice).toHaveTextContent(WAIT_A_MINUTE);
      await expect.element(notice).toHaveFocus();
      expect(attempts).toBe(attempt);
    }
    expect(loader).toHaveBeenCalledTimes(1);
    await expect.element(password).toHaveValue("ValidPass1!");
    await expect.element(confirmation).toHaveValue("ValidPass2!");

    await submit.click();
    await expect.element(screen.getByText("password mismatch")).toBeVisible();
    await expect
      .element(screen.getByText(WAIT_A_MINUTE))
      .not.toBeInTheDocument();
    await expect.element(confirmation).toHaveFocus();
  });
});

describe("/login/reset init and expired forms", () => {
  for (const { label, step } of [
    { label: "Send reset link", step: { type: "init" } },
    {
      label: "Resend reset email",
      step: { type: "expired", email: "d@example.com" },
    },
  ]) {
    test.each([
      { site_key: "0xTEST", disabled: true },
      { site_key: undefined, disabled: false },
    ])(
      `before hydration, ${label} has disabled=$disabled with site key $site_key`,
      ({ site_key, disabled }) => {
        const Stub = createRoutesStub([
          { id: "reset", path: "/login/reset", Component: Page },
        ]);
        const loaderData = { reset: { redirect: "/marketplace", step } };
        const html = renderToString(
          <TurnstileProvider site_key={site_key}>
            <Stub
              initialEntries={["/login/reset"]}
              hydrationData={{ loaderData }}
            />
          </TurnstileProvider>
        );
        const doc = new DOMParser().parseFromString(html, "text/html");
        const submit = [...doc.querySelectorAll("button")].find(
          (button) => button.type === "submit" && button.textContent === label
        );
        expect(submit?.disabled).toBe(disabled);
      }
    );
  }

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
      .getByRole("button", { name: "Send reset link", exact: true })
      .click();

    const notice = screen.getByRole("alert");
    await expect.element(notice).toHaveTextContent(WAIT_A_MINUTE);
    await expect.element(notice).toHaveFocus();
    await expect
      .element(screen.getByPlaceholder("Email address"))
      .toHaveValue("d@example.com");
  });

  test("InitForm blocks submit until token, surfaces server Turnstile failure in FormNotice without blaming Email, and recovers on retry", async () => {
    type RenderOpts = Parameters<TurnstileApi["render"]>[1];
    let opts: RenderOpts | undefined;
    const reset = vi.fn();
    window.turnstile = {
      render: vi.fn((_el, o) => {
        opts = o;
        return "w-reset-init";
      }),
      reset,
      remove: vi.fn(),
    };

    const tokens: string[] = [];
    const refuse = async ({ request }: ActionFunctionArgs) => {
      tokens.push(read_turnstile_token(await request.formData()));
      return {
        receivedValues: { email: "d@example.com" },
        errors: {
          email: {
            type: "value",
            message: "Security check failed. Try again.",
          },
        },
      };
    };

    const Stub = createRoutesStub([
      {
        path: "/login/reset",
        Component: () => <InitForm to="/marketplace" />,
        HydrateFallback: () => null,
        action: through_client_action(refuse),
      },
    ]);
    const screen = await render(
      <TurnstileProvider site_key="0xTEST">
        <Stub initialEntries={["/login/reset"]} />
      </TurnstileProvider>
    );

    const send_btn = screen.getByRole("button", {
      name: "Send reset link",
      exact: true,
    });
    const email = screen.getByPlaceholder("Email address");
    await vi.waitFor(() => expect(opts).toBeDefined());
    await expect.element(send_btn).toHaveAttribute("aria-disabled", "true");
    await expect
      .element(screen.getByRole("status"))
      .toHaveTextContent("Checking your browser…");

    await email.fill("d@example.com");
    const button = send_btn.element() as HTMLButtonElement;
    button.click();
    await email.click();
    await userEvent.keyboard("{Enter}");
    button.form!.requestSubmit();

    opts!["error-callback"]();
    const err_alert = screen.getByRole("alert");
    await expect
      .element(err_alert)
      .toMatchTextContent("Security check failed.");
    await expect.element(email).toHaveFocus();
    await expect
      .element(send_btn)
      .toHaveAttribute("aria-describedby", err_alert.element().id);
    await screen
      .getByRole("button", { name: "Try again", exact: true })
      .click();
    await vi.waitFor(() => expect(reset).toHaveBeenCalledWith("w-reset-init"));
    await expect.element(send_btn).toHaveFocus();

    opts!.callback("tok_init_1");
    await expect.element(send_btn).not.toHaveAttribute("aria-disabled");

    await send_btn.click();
    const alert = screen.getByRole("alert");
    await expect
      .element(alert)
      .toHaveTextContent("Security check failed. Try again.");
    await expect.element(alert).toHaveFocus();
    await expect.element(send_btn).toHaveAttribute("aria-disabled", "true");
    expect(tokens).toEqual(["tok_init_1"]);
    button.form!.requestSubmit();

    opts!["error-callback"]();
    await expect
      .element(screen.getByRole("button", { name: "Try again", exact: true }))
      .toBeVisible();
    expect(
      screen.getByText("Security check failed. Try again.").query()
    ).toBeNull();
    await expect.element(alert).toHaveFocus();

    await screen
      .getByRole("button", { name: "Try again", exact: true })
      .click();
    expect(screen.getByRole("alert").query()).toBeNull();
    opts!.callback("tok_init_2");
    await expect.element(send_btn).not.toHaveAttribute("aria-disabled");
    expect(screen.getByRole("alert").query()).toBeNull();
    await send_btn.click();
    await expect
      .element(alert)
      .toHaveTextContent("Security check failed. Try again.");
    expect(tokens).toEqual(["tok_init_1", "tok_init_2"]);
  });

  test("InitForm renders non-Turnstile server email errors on the Email field and focuses it", async () => {
    const Stub = createRoutesStub([
      {
        path: "/login/reset",
        Component: () => <InitForm to="/marketplace" />,
        HydrateFallback: () => null,
        action: through_client_action(async () => ({
          receivedValues: { email: "d@example.com" },
          errors: {
            email: {
              type: "value",
              message: "Failed to send reset email",
            },
          },
        })),
      },
    ]);
    const screen = await render(<Stub initialEntries={["/login/reset"]} />);

    const email = screen.getByPlaceholder("Email address");
    await email.fill("d@example.com");
    await screen
      .getByRole("button", { name: "Send reset link", exact: true })
      .click();

    await expect
      .element(screen.getByText("Failed to send reset email"))
      .toBeVisible();
    expect(screen.getByRole("alert").query()).toBeNull();
    await expect.element(email).toHaveFocus();
  });

  test("Expired blocks submit until token, deduplicates Turnstile failures, and focuses 429 alert while re-blocking on reset", async () => {
    type RenderOpts = Parameters<TurnstileApi["render"]>[1];
    let opts: RenderOpts | undefined;
    const reset = vi.fn();
    window.turnstile = {
      render: vi.fn((_el, o) => {
        opts = o;
        return "w-reset-exp";
      }),
      reset,
      remove: vi.fn(),
    };

    const tokens: string[] = [];
    const refuse = async (args: ActionFunctionArgs) => {
      tokens.push(read_turnstile_token(await args.request.formData()));
      if (tokens.length > 1) throw too_many_429();
      return {
        receivedValues: { email: "d@example.com" },
        errors: {
          email: {
            type: "value",
            message: "Security check failed. Try again.",
          },
        },
      };
    };

    const Stub = createRoutesStub([
      {
        path: "/login/reset",
        Component: () => <Expired email="d@example.com" to="/marketplace" />,
        HydrateFallback: () => null,
        action: through_client_action(refuse),
      },
    ]);
    const screen = await render(
      <TurnstileProvider site_key="0xTEST">
        <Stub initialEntries={["/login/reset"]} />
      </TurnstileProvider>
    );

    const resend_btn = screen.getByRole("button", {
      name: "Resend reset email",
      exact: true,
    });
    await vi.waitFor(() => expect(opts).toBeDefined());
    await expect.element(resend_btn).toHaveAttribute("aria-disabled", "true");
    const button = resend_btn.element() as HTMLButtonElement;
    button.click();
    button.form!.requestSubmit();

    opts!["error-callback"]();
    const err_alert = screen.getByRole("alert");
    await expect
      .element(err_alert)
      .toMatchTextContent("Security check failed.");
    await expect
      .element(resend_btn)
      .toHaveAttribute("aria-describedby", err_alert.element().id);
    await screen
      .getByRole("button", { name: "Try again", exact: true })
      .click();
    await vi.waitFor(() => expect(reset).toHaveBeenCalledWith("w-reset-exp"));
    await expect.element(resend_btn).toHaveFocus();

    opts!.callback("tok_exp_1");
    await expect.element(resend_btn).not.toHaveAttribute("aria-disabled");
    await resend_btn.click();

    const alert = screen.getByRole("alert");
    await expect
      .element(alert)
      .toHaveTextContent("Security check failed. Try again.");
    await expect.element(alert).toHaveFocus();
    await expect.element(resend_btn).toHaveAttribute("aria-disabled", "true");
    expect(tokens).toEqual(["tok_exp_1"]);
    button.form!.requestSubmit();
    opts!["error-callback"]();
    await expect
      .element(screen.getByRole("button", { name: "Try again", exact: true }))
      .toBeVisible();
    expect(
      screen.getByText("Security check failed. Try again.").query()
    ).toBeNull();

    await screen
      .getByRole("button", { name: "Try again", exact: true })
      .click();
    opts!.callback("tok_exp_2");
    await expect.element(resend_btn).not.toHaveAttribute("aria-disabled");
    await resend_btn.click();

    await expect.element(alert).toHaveTextContent(WAIT_A_MINUTE);
    await expect.element(alert).toHaveFocus();
    await expect.element(resend_btn).toHaveAttribute("aria-disabled", "true");
    expect(tokens).toEqual(["tok_exp_1", "tok_exp_2"]);
  });
});

describe("/login/reset clientAction passes through what it does not handle", () => {
  const args = (serverAction: () => Promise<unknown>) =>
    ({
      request: new Request("http://localhost/login/reset"),
      serverAction,
    }) as any;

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
