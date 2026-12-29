import {
  type ActionFunctionArgs,
  createRoutesStub,
  UNSAFE_ErrorResponseImpl as ErrorResponseImpl,
} from "react-router";
import { afterEach, describe, expect, test, vi } from "vitest";
import { cleanup, render } from "vitest-browser-react";
import { TurnstileProvider, type TurnstileApi } from "#/components/turnstile";
import { RATE_LIMIT_MSG } from "#/helpers/rate-limit";
import { TURNSTILE_FIELD } from "@/turnstile";

// the route module re-exports its server loader/action, which pull the whole
// auth + nodemailer tree into the browser bundle. the stub supplies both, so
// only the component under test has to evaluate.
vi.mock("./api", () => ({ action: vi.fn() }));
vi.mock("../_app.signup/loader", () => ({ loader: vi.fn() }));

import SignupPage, { clientAction, meta } from "./route";

type RenderOpts = Parameters<TurnstileApi["render"]>[1];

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
  test.each([
    ["/register/abc", "Terms of Use (Nonprofits)", "/terms-of-use-npo"],
    [
      "/dashboard/referrals",
      "Terms of Use (Referrals)",
      "/terms-of-use-referrals",
    ],
    ["/marketplace", "Terms of Use (Donors)", "/terms-of-use"],
  ])("%s → %s", async (to, title, expected_href) => {
    const screen = await render_signup(to);

    await expect
      .element(screen.getByRole("link", { name: title, exact: true }))
      .toHaveAttribute("href", expected_href);
  });
});

describe("signup meta", () => {
  test("returns default meta when loaderData is absent on error responses", () => {
    expect(meta({ loaderData: undefined } as any)).toEqual([
      { title: "Sign Up - Better Giving" },
      { name: "robots", content: "noindex" },
    ]);
  });

  test("returns referral meta when loaderData targets referrals", () => {
    expect(meta({ loaderData: "/dashboard/referrals" } as any)).toContainEqual({
      title: "Sign Up Referral | Better Giving",
    });
  });
});

describe("signup rate limit (429)", () => {
  test("keeps typed inputs and shows a wait-a-minute notice on 429", async () => {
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
    await expect.element(notice).toHaveTextContent(RATE_LIMIT_MSG);
    await expect.element(notice).toHaveFocus();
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
        action: async ({ request }) => {
          const fd = await request.formData();
          tokens.push(fd.get(TURNSTILE_FIELD)?.toString() ?? "");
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
      },
    ]);

    const screen = await render(
      <TurnstileProvider site_key="0xTEST">
        <Stub initialEntries={["/signup"]} />
      </TurnstileProvider>
    );

    const submit = screen.getByRole("button", { name: "Sign Up", exact: true });
    await vi.waitFor(() => expect(opts).toBeDefined());
    await expect.element(submit).toBeDisabled();
    await expect.element(submit).toHaveAttribute("aria-busy", "true");

    await fill_signup(screen);
    opts!.callback("tok_1");
    await expect.element(submit).toBeEnabled();
    await expect.element(submit).not.toHaveAttribute("aria-busy");

    await submit.click();
    await expect
      .element(screen.getByText("Enter your real first name."))
      .toBeVisible();
    await vi.waitFor(() => expect(reset).toHaveBeenCalledWith("w-signup"));
    expect(tokens).toEqual(['"tok_1"']);

    // stays disabled while the reset token is still pending
    await expect.element(submit).toBeDisabled();
    await expect.element(submit).toHaveAttribute("aria-busy", "true");

    opts!.callback("tok_2");
    await expect.element(submit).toBeEnabled();
    await submit.click();
    await vi.waitFor(() => expect(tokens).toHaveLength(2));
    expect(tokens[1]).toBe('"tok_2"');
  });

  test("shows a plain retryable notice on Turnstile error without stealing input focus", async () => {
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
    await expect.element(submit).toBeDisabled();

    await screen
      .getByRole("button", { name: "Try again", exact: true })
      .click();
    await vi.waitFor(() => expect(reset).toHaveBeenCalledWith("w-signup-err"));
    expect(screen.getByRole("alert").query()).toBeNull();
    await expect.element(submit).toBeDisabled();

    opts!.callback("tok_recovered");
    await expect.element(submit).toBeEnabled();
  });
});
