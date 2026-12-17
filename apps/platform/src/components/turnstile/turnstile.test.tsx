import { useState } from "react";
import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";
import { cleanup, render } from "vitest-browser-react";
import { TURNSTILE_FIELD } from "@/turnstile";
import {
  _reset_turnstile_loader,
  Turnstile,
  type TurnstileApi,
  TurnstileProvider,
} from "./turnstile";

type RenderCall = Parameters<TurnstileApi["render"]>;

let last_options: RenderCall[1] | undefined;
const api_mock = {
  render: vi.fn((_el: HTMLElement, opts: RenderCall[1]) => {
    last_options = opts;
    return "widget-1";
  }),
  reset: vi.fn(),
  remove: vi.fn(),
};

beforeEach(() => {
  last_options = undefined;
  api_mock.render.mockClear();
  api_mock.reset.mockClear();
  api_mock.remove.mockClear();
  _reset_turnstile_loader();
  window.turnstile = api_mock;
});

afterEach(async () => {
  await cleanup();
  window.turnstile = undefined;
});

describe("Turnstile component", () => {
  test("renders nothing when no site key is provided", async () => {
    const screen = await render(<Turnstile action="signup" />);
    expect(
      screen.container.querySelector(`input[name="${TURNSTILE_FIELD}"]`)
    ).toBeNull();
    expect(api_mock.render).not.toHaveBeenCalled();
  });

  test("renders in interaction-only mode, writes hidden input, and notifies on_token", async () => {
    const on_token = vi.fn();
    const screen = await render(
      <TurnstileProvider site_key="0xSITEKEY">
        <Turnstile action="signup" on_token={on_token} />
      </TurnstileProvider>
    );

    await vi.waitFor(() => expect(api_mock.render).toHaveBeenCalledTimes(1));
    expect(last_options).toMatchObject({
      sitekey: "0xSITEKEY",
      action: "signup",
      appearance: "interaction-only",
      size: "flexible",
      "refresh-expired": "auto",
    });

    last_options!.callback("tok_abc");
    await vi.waitFor(() => {
      const input = screen.container.querySelector<HTMLInputElement>(
        `input[name="${TURNSTILE_FIELD}"]`
      );
      expect(input?.value).toBe("tok_abc");
    });
    expect(on_token).toHaveBeenLastCalledWith("tok_abc");

    last_options!["expired-callback"]();
    await vi.waitFor(() => {
      const input = screen.container.querySelector<HTMLInputElement>(
        `input[name="${TURNSTILE_FIELD}"]`
      );
      expect(input?.value).toBe("");
    });
    expect(on_token).toHaveBeenLastCalledWith("");
  });

  test("resets widget and clears token when reset_key changes, and removes on unmount", async () => {
    const on_token = vi.fn();
    function Harness() {
      const [key, set_key] = useState(0);
      return (
        <TurnstileProvider site_key="0xSITEKEY">
          <Turnstile action="login" reset_key={key} on_token={on_token} />
          <button type="button" onClick={() => set_key((k) => k + 1)}>
            Reset
          </button>
        </TurnstileProvider>
      );
    }

    const screen = await render(<Harness />);
    await vi.waitFor(() => expect(api_mock.render).toHaveBeenCalledTimes(1));
    last_options!.callback("tok_first");
    await vi.waitFor(() =>
      expect(on_token).toHaveBeenLastCalledWith("tok_first")
    );

    await screen.getByRole("button", { name: "Reset" }).click();
    await vi.waitFor(() =>
      expect(api_mock.reset).toHaveBeenCalledWith("widget-1")
    );
    expect(on_token).toHaveBeenLastCalledWith("");

    await cleanup();
    expect(api_mock.remove).toHaveBeenCalledWith("widget-1");
  });

  test("defers rendering until active becomes true", async () => {
    function Harness() {
      const [active, set_active] = useState(false);
      return (
        <TurnstileProvider site_key="0xSITEKEY">
          <Turnstile action="newsletter" active={active} theme="dark" />
          <button type="button" onClick={() => set_active(true)}>
            Activate
          </button>
        </TurnstileProvider>
      );
    }

    const screen = await render(<Harness />);
    expect(api_mock.render).not.toHaveBeenCalled();

    await screen.getByRole("button", { name: "Activate" }).click();
    await vi.waitFor(() => expect(api_mock.render).toHaveBeenCalledTimes(1));
    expect(last_options).toMatchObject({
      action: "newsletter",
      theme: "dark",
    });
  });
});
