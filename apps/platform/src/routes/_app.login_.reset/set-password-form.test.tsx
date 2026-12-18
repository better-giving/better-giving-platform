import { createRoutesStub } from "react-router";
import { afterEach, describe, expect, test, vi } from "vitest";
import { cleanup, render } from "vitest-browser-react";
import { SetPasswordForm } from "./set-password-form";

afterEach(async () => {
  await cleanup();
});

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
    // posted with the new password, the pair Cloudflare's leak check reads
    expect(username?.name).toBe("username");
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
    expect(captured!.body).not.toContain("%22");
    expect(captured!.body).not.toMatch(/(?:^|&)email=/);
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
});
