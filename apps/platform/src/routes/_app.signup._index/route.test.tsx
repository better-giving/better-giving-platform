import { renderToString } from "react-dom/server";
import {
  type ActionFunctionArgs,
  createRoutesStub,
  UNSAFE_ErrorResponseImpl as ErrorResponseImpl,
} from "react-router";
import { afterEach, describe, expect, test, vi } from "vitest";
import { cleanup, render } from "vitest-browser-react";
import { userEvent } from "vitest/browser";
import { type TurnstileApi, TurnstileProvider } from "#/components/turnstile";
import { read_turnstile_token } from "$/turnstile";

// the route module re-exports its server loader/action, which pull the whole
// auth + nodemailer tree into the browser bundle. the stub supplies both, so
// only the component under test has to evaluate.
vi.mock("./api", () => ({ action: vi.fn() }));
vi.mock("../_app.signup/loader", () => ({ loader: vi.fn() }));

import SignupPage, { clientAction } from "./route";

type RenderOpts = Parameters<TurnstileApi["render"]>[1];

const WAIT_A_MINUTE = "Too many attempts. Wait a minute and try again.";

afterEach(async () => {
  await cleanup();
  window.turnstile = undefined;
});

/** the loader hands the page the `to` it will return to after signup, and that
 *  string is the only thing choosing which terms the acceptance line names. */
async function render_signup(to: string) {
  const Stub = createRoutesStub([
    { path: "/signup", Component: SignupPage as any, loader: () => to },
  ]);
  return render(<Stub initialEntries={["/signup"]} />);
}

async function fill_signup(screen: Awaited<ReturnType<typeof render>>) {
  await screen.getByPlaceholder("First Name").fill("Ada");
  await screen.getByPlaceholder("Last Name").fill("Lovelace");
  await screen.getByPlaceholder("Email address").fill("ada@example.org");
  await screen.getByPlaceholder("Confirm email").fill("ada@example.org");
}

describe("signup — the acceptance line links what it names", () => {
  // label and href both come from the context's own `terms` entry. a hardcoded
  // href means a nonprofit accepts a document it is never shown a route to.
  const nonprofit = ["Terms of Use (Nonprofits)", "/terms-of-use-npo"];
  const referral = ["Terms of Use (Referrals)", "/terms-of-use-referrals"];
  const donor = ["Terms of Use (Donors)", "/terms-of-use"];
  test.each([
    ["/register/abc", [nonprofit]],
    ["/dashboard/referrals", [referral]],
    ["/marketplace", [donor, nonprofit]],
  ] as const)("%s links the applicable terms", async (to, links) => {
    const screen = await render_signup(to);

    for (const [title, href] of links) {
      await expect
        .element(screen.getByRole("link", { name: title, exact: true }))
        .toHaveAttribute("href", href);
    }
    const terms = screen.getByRole("link", { name: /Terms of Use/ });
    expect(terms.elements()).toHaveLength(links.length);
  });
});

describe("signup rate limit (429)", () => {
  test("keeps typed inputs, skips loader revalidation, and shows a wait-a-minute notice on 429", async () => {
    const loader = vi.fn(() => "/register");
    const Stub = createRoutesStub([
      {
        path: "/signup",
        Component: SignupPage as any,
        loader,
        HydrateFallback: () => null,
        action: (args: ActionFunctionArgs) =>
          clientAction({
            ...args,
            serverAction: async () => {
              throw new ErrorResponseImpl(
                429,
                "Too Many Requests",
                "Too many requests. Try again in 60 seconds."
              );
            },
          } as any),
        ErrorBoundary: () => <p>error boundary</p>,
      },
    ]);
    const screen = await render(<Stub initialEntries={["/signup"]} />);
    await fill_signup(screen);
    await screen.getByRole("button", { name: "Sign Up", exact: true }).click();

    const notice = screen.getByRole("alert");
    await expect.element(notice).toHaveTextContent(WAIT_A_MINUTE);
    await expect.element(notice).toHaveFocus();
    expect(loader).toHaveBeenCalledTimes(1);
    await expect
      .element(screen.getByPlaceholder("First Name"))
      .toHaveValue("Ada");
    await expect
      .element(screen.getByPlaceholder("Last Name"))
      .toHaveValue("Lovelace");
    await expect
      .element(screen.getByPlaceholder("Email address"))
      .toHaveValue("ada@example.org");
    await expect
      .element(screen.getByPlaceholder("Confirm email"))
      .toHaveValue("ada@example.org");
  });

  test("rethrows non-429 errors to the error boundary", async () => {
    const Stub = createRoutesStub([
      {
        path: "/signup",
        Component: SignupPage as any,
        loader: () => "/register",
        HydrateFallback: () => null,
        action: (args: ActionFunctionArgs) =>
          clientAction({
            ...args,
            serverAction: async () => {
              throw new ErrorResponseImpl(500, "Server Error", "boom");
            },
          } as any),
        ErrorBoundary: () => <p>error boundary</p>,
      },
    ]);
    const screen = await render(<Stub initialEntries={["/signup"]} />);
    await fill_signup(screen);
    await screen.getByRole("button", { name: "Sign Up", exact: true }).click();

    await expect.element(screen.getByText("error boundary")).toBeVisible();
  });
});

describe("signup Turnstile submit guard", () => {
  test.each([
    { site_key: "0xTEST", disabled: true },
    { site_key: undefined, disabled: false },
  ])(
    "before hydration, Sign Up has disabled=$disabled with site key $site_key",
    ({ site_key, disabled }) => {
      const Stub = createRoutesStub([
        { path: "/signup", Component: SignupPage as any },
      ]);
      const html = renderToString(
        <TurnstileProvider site_key={site_key}>
          <Stub initialEntries={["/signup"]} />
        </TurnstileProvider>
      );
      const doc = new DOMParser().parseFromString(html, "text/html");
      const submit = [...doc.querySelectorAll("button")].find(
        (button) => button.textContent === "Sign Up"
      );
      expect(submit?.disabled).toBe(disabled);
    }
  );

  test("blocks submit until Turnstile mints a token and re-blocks while resetting after refusal", async () => {
    let opts: RenderOpts | undefined;
    const reset = vi.fn();
    window.turnstile = {
      render: vi.fn((_el, o) => {
        opts = o;
        return "w-signup";
      }),
      reset,
      remove: vi.fn(),
    };

    const tokens: string[] = [];
    const Stub = createRoutesStub([
      {
        path: "/signup",
        Component: SignupPage as any,
        loader: () => "/register",
        HydrateFallback: () => null,
        action: (args: ActionFunctionArgs) =>
          clientAction({
            ...args,
            serverAction: async () => {
              tokens.push(read_turnstile_token(await args.request.formData()));
              return {
                receivedValues: {},
                errors: {
                  first_name: {
                    type: "value",
                    message: "Enter your real first name.",
                  },
                },
              };
            },
          } as any),
      },
    ]);

    const screen = await render(
      <TurnstileProvider site_key="0xTEST">
        <Stub initialEntries={["/signup"]} />
      </TurnstileProvider>
    );

    const submit = screen.getByRole("button", { name: "Sign Up", exact: true });
    await vi.waitFor(() => expect(opts).toBeDefined());
    await expect.element(submit).toHaveAttribute("aria-disabled", "true");
    await expect
      .element(screen.getByText("Checking your browser…", { exact: true }))
      .toBeVisible();

    await fill_signup(screen);
    const button = submit.element() as HTMLButtonElement;
    button.click();
    await screen.getByPlaceholder("Confirm email").click();
    await userEvent.keyboard("{Enter}");
    button.form!.requestSubmit();

    opts!.callback("tok_1");
    await expect.element(submit).not.toHaveAttribute("aria-disabled");
    await expect
      .element(screen.getByText("Checking your browser…", { exact: true }))
      .not.toBeInTheDocument();

    await submit.click();
    await expect
      .element(screen.getByText("Enter your real first name."))
      .toBeVisible();
    await vi.waitFor(() => expect(reset).toHaveBeenCalledWith("w-signup"));
    expect(tokens).toEqual(["tok_1"]);

    await expect.element(submit).toHaveAttribute("aria-disabled", "true");
    await expect
      .element(screen.getByText("Checking your browser…", { exact: true }))
      .toBeVisible();
    button.click();
    button.form!.requestSubmit();

    opts!.callback("tok_2");
    await expect.element(submit).not.toHaveAttribute("aria-disabled");
    await submit.click();
    await vi.waitFor(() => expect(reset).toHaveBeenCalledTimes(2));
    expect(tokens).toEqual(["tok_1", "tok_2"]);
  });

  test("shows a plain retryable notice on Turnstile error without stealing input focus and moves focus to submit on retry", async () => {
    let opts: RenderOpts | undefined;
    const reset = vi.fn();
    window.turnstile = {
      render: vi.fn((_el, o) => {
        opts = o;
        return "w-signup-err";
      }),
      reset,
      remove: vi.fn(),
    };

    const Stub = createRoutesStub([
      {
        path: "/signup",
        Component: SignupPage as any,
        loader: () => "/register",
        HydrateFallback: () => null,
      },
    ]);

    const screen = await render(
      <TurnstileProvider site_key="0xTEST">
        <Stub initialEntries={["/signup"]} />
      </TurnstileProvider>
    );

    await vi.waitFor(() => expect(opts).toBeDefined());
    const email = screen.getByPlaceholder("Email address");
    await email.click();
    await expect.element(email).toHaveFocus();

    opts!["error-callback"]();

    const alert = screen.getByRole("alert");
    await expect.element(alert).toMatchTextContent("Security check failed.");
    await expect.element(email).toHaveFocus();
    const submit = screen.getByRole("button", { name: "Sign Up", exact: true });
    await expect.element(submit).toHaveAttribute("aria-disabled", "true");
    await expect
      .element(submit)
      .toHaveAttribute("aria-describedby", alert.element().id);

    await screen
      .getByRole("button", { name: "Try again", exact: true })
      .click();
    await vi.waitFor(() => expect(reset).toHaveBeenCalledWith("w-signup-err"));
    expect(screen.getByRole("alert").query()).toBeNull();
    await expect.element(submit).toHaveFocus();
    await expect.element(submit).toHaveAttribute("aria-disabled", "true");

    opts!.callback("tok_recovered");
    await expect.element(submit).not.toHaveAttribute("aria-disabled");
  });

  const modes = ["manual", "automatic"];
  test.each(modes)("clears the single refusal on %s recovery", async (mode) => {
    let opts: RenderOpts | undefined;
    const reset = vi.fn();
    window.turnstile = {
      render: vi.fn((_el, o) => {
        opts = o;
        return "w-signup-dedupe";
      }),
      reset,
      remove: vi.fn(),
    };

    const Stub = createRoutesStub([
      {
        path: "/signup",
        Component: SignupPage as any,
        loader: () => "/register",
        HydrateFallback: () => null,
        action: async () => ({
          receivedValues: {},
          errors: {
            root: {
              server: {
                type: "value",
                message: "Security check failed. Try again.",
              },
            },
          },
        }),
      },
    ]);

    const screen = await render(
      <TurnstileProvider site_key="0xTEST">
        <Stub initialEntries={["/signup"]} />
      </TurnstileProvider>
    );

    await vi.waitFor(() => expect(opts).toBeDefined());
    opts!.callback("tok_1");
    await fill_signup(screen);
    await screen.getByRole("button", { name: "Sign Up", exact: true }).click();

    const alert = screen.getByRole("alert");
    await expect
      .element(alert)
      .toHaveTextContent("Security check failed. Try again.");
    await expect.element(alert).toHaveFocus();

    opts!["error-callback"]();
    await expect
      .element(screen.getByRole("button", { name: "Try again", exact: true }))
      .toBeVisible();
    expect(
      screen.getByText("Security check failed.", { exact: true }).elements()
    ).toHaveLength(1);
    expect(
      screen.getByText("Security check failed. Try again.").query()
    ).toBeNull();
    await expect.element(alert).toHaveFocus();

    const submit = screen.getByRole("button", { name: "Sign Up", exact: true });
    const email = screen.getByPlaceholder("Email address");
    if (mode === "manual") {
      await screen
        .getByRole("button", { name: "Try again", exact: true })
        .click();
      expect(alert.query()).toBeNull();
      await expect.element(submit).toHaveFocus();
    } else {
      await email.click();
      await expect.element(email).toHaveFocus();
    }

    opts!.callback("tok_2");
    await expect.element(submit).not.toHaveAttribute("aria-disabled");
    expect(alert.query()).toBeNull();
    if (mode === "automatic") await expect.element(email).toHaveFocus();

    // subsequent submit clears retry dismissal so a new server Turnstile error surfaces
    await submit.click();
    await expect
      .element(screen.getByRole("alert"))
      .toHaveTextContent("Security check failed. Try again.");
    await expect.element(screen.getByRole("alert")).toHaveFocus();
  });
});
