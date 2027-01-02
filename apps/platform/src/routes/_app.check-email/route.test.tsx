import { afterEach, describe, expect, it, vi } from "vitest";
import { cleanup, render } from "vitest-browser-react";

// the screen is what's under test; its loader/action pull the server auth
// surface in, which has no business in a component test.
vi.mock("./api", () => ({ loader: vi.fn(), action: vi.fn() }));

import { createRoutesStub } from "react-router";
import { TurnstileProvider } from "#/components/turnstile";
import { TURNSTILE_FIELD } from "@/turnstile";
import Page from "./route";

const EMAIL = "lead@example.org";
const REDIRECT = "/register/abc123/2";

afterEach(async () => {
  await cleanup();
  window.turnstile = undefined;
});

async function screen_for(
  stale: boolean,
  action: (args: { request: Request }) => unknown = () => ({
    time_remaining: 30,
  })
) {
  const Stub = createRoutesStub([
    {
      path: "/check-email",
      Component: Page as any,
      loader: () => ({ email: EMAIL, redirect_to: REDIRECT, stale }),
      action,
      HydrateFallback: () => null,
    },
  ]);
  return render(<Stub initialEntries={["/check-email"]} />);
}

describe("check-email", () => {
  it("throttles the expired-link resend the same as the normal one, and says it sent", async () => {
    const screen = await screen_for(true);

    const btn = screen.getByRole("button", { name: /send a new link/i });
    // nothing was mailed on arrival here — the link they clicked was dead
    await expect.element(btn).toBeEnabled();

    await btn.click();

    await expect.element(screen.getByRole("status")).toBeVisible();
    await expect.element(btn).toBeDisabled();
    await expect.element(screen.getByText(/available again in/i)).toBeVisible();
  });

  it("posts the address and the return page with the resend", async () => {
    const posted: Record<string, unknown>[] = [];
    const screen = await screen_for(true, async ({ request }) => {
      posted.push(Object.fromEntries(await request.formData()));
      return { time_remaining: 30 };
    });

    await screen.getByRole("button", { name: /send a new link/i }).click();

    await expect.element(screen.getByRole("status")).toBeVisible();
    expect(posted).toEqual([
      expect.objectContaining({ email: EMAIL, redirect: REDIRECT }),
    ]);
  });

  it("shows the address in full and offers a way out of a typo", async () => {
    const screen = await screen_for(false);

    await expect.element(screen.getByText(EMAIL)).toBeVisible();
    await expect.element(screen.getByText(/wrong address\?/i)).toBeVisible();
    await expect
      .element(screen.getByRole("link", { name: "Start over", exact: true }))
      .toHaveAttribute("href", "/signup");
  });

  it("posts the Turnstile token, resets on security refusal, and keeps resend retryable", async () => {
    let cb: ((t: string) => void) | undefined;
    let seq = 0;
    const reset = vi.fn(() => cb?.(`tok_${++seq}`));
    window.turnstile = {
      render: vi.fn((_el, opts) => {
        cb = opts.callback;
        cb?.(`tok_${++seq}`);
        return "w-check";
      }),
      reset,
      remove: vi.fn(),
    };

    const tokens: string[] = [];
    const Stub = createRoutesStub([
      {
        path: "/check-email",
        Component: Page as any,
        loader: () => ({ email: EMAIL, redirect_to: REDIRECT, stale: true }),
        action: async ({ request }) => {
          const fd = await request.formData();
          tokens.push(fd.get(TURNSTILE_FIELD)?.toString() ?? "");
          return tokens.length === 1
            ? { error: "Security check failed. Try again." }
            : { time_remaining: 30 };
        },
        HydrateFallback: () => null,
      },
    ]);
    const screen = await render(
      <TurnstileProvider site_key="0xTEST">
        <Stub initialEntries={["/check-email"]} />
      </TurnstileProvider>
    );

    const btn = screen.getByRole("button", { name: /send a new link/i });
    await vi.waitFor(() => expect(seq).toBe(1));

    await btn.click();
    await expect
      .element(screen.getByRole("alert"))
      .toHaveTextContent("Security check failed. Try again.");
    await vi.waitFor(() => expect(reset).toHaveBeenCalledWith("w-check"));
    await expect.element(btn).toBeEnabled();

    await btn.click();
    await expect.element(screen.getByRole("status")).toBeVisible();
    expect(tokens).toEqual(["tok_1", "tok_2"]);
  });
});
