import { useState } from "react";
import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";
import { cleanup, render } from "vitest-browser-react";
import { TURNSTILE_FIELD, TURNSTILE_SCRIPT_SRC } from "@/turnstile";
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
  for (const el of document.querySelectorAll(
    `script[src^="${TURNSTILE_SCRIPT_SRC.split("?")[0]}"]`
  )) {
    el.remove();
  }
});

describe("Turnstile component", () => {
  test("renders nothing when no site key is provided", async () => {
    const screen = await render(<Turnstile action="signup" />);
    expect(
      screen.container.querySelector(`input[name="${TURNSTILE_FIELD}"]`)
    ).toBeNull();
    expect(api_mock.render).not.toHaveBeenCalled();
  });

  test("renders interaction-only offscreen until interactive, disables duplicate response-field, and updates token on callbacks", async () => {
    const on_token = vi.fn();
    const screen = await render(
      <TurnstileProvider site_key="0xSITEKEY">
        <Turnstile action="signup" on_token={on_token} classes="mt-4" />
      </TurnstileProvider>
    );

    await vi.waitFor(() => expect(api_mock.render).toHaveBeenCalledTimes(1));
    expect(last_options).toMatchObject({
      sitekey: "0xSITEKEY",
      action: "signup",
      appearance: "interaction-only",
      size: "flexible",
      "refresh-expired": "auto",
      "response-field": false,
    });

    const box = screen.container.querySelector<HTMLDivElement>("div");
    expect(box?.getAttribute("aria-hidden")).toBe("true");
    expect(box?.className).toContain("size-0");

    last_options!["before-interactive-callback"]();
    await vi.waitFor(() => {
      expect(box?.getAttribute("aria-hidden")).toBeNull();
      expect(box?.className).toBe("mt-4");
    });

    last_options!.callback("tok_abc");
    await vi.waitFor(() => {
      const input = screen.container.querySelector<HTMLInputElement>(
        `input[name="${TURNSTILE_FIELD}"]`
      );
      expect(input?.value).toBe("tok_abc");
      expect(box?.getAttribute("aria-hidden")).toBe("true");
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

    last_options!.callback("tok_2");
    await vi.waitFor(() => expect(on_token).toHaveBeenLastCalledWith("tok_2"));
    last_options!["error-callback"]();
    await vi.waitFor(() => {
      const input = screen.container.querySelector<HTMLInputElement>(
        `input[name="${TURNSTILE_FIELD}"]`
      );
      expect(input?.value).toBe("");
    });

    last_options!.callback("tok_3");
    await vi.waitFor(() => expect(on_token).toHaveBeenLastCalledWith("tok_3"));
    last_options!["timeout-callback"]();
    await vi.waitFor(() => {
      const input = screen.container.querySelector<HTMLInputElement>(
        `input[name="${TURNSTILE_FIELD}"]`
      );
      expect(input?.value).toBe("");
    });
  });

  test("resets widget, clears hidden input and on_token when reset_key changes, and removes on unmount", async () => {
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

    await screen.getByRole("button", { name: "Reset", exact: true }).click();
    await vi.waitFor(() =>
      expect(api_mock.reset).toHaveBeenCalledWith("widget-1")
    );
    expect(on_token).toHaveBeenLastCalledWith("");
    const input = screen.container.querySelector<HTMLInputElement>(
      `input[name="${TURNSTILE_FIELD}"]`
    );
    expect(input?.value).toBe("");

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

    await screen.getByRole("button", { name: "Activate", exact: true }).click();
    await vi.waitFor(() => expect(api_mock.render).toHaveBeenCalledTimes(1));
    expect(last_options).toMatchObject({
      action: "newsletter",
      theme: "dark",
    });
  });

  test("injects script tag, cleans up on load error, and retries on reset_key change", async () => {
    window.turnstile = undefined;
    const orig_append = document.head.appendChild.bind(document.head);
    const scripts: HTMLScriptElement[] = [];
    const append_spy = vi
      .spyOn(document.head, "appendChild")
      .mockImplementation(<T extends Node>(node: T): T => {
        if (
          node instanceof HTMLScriptElement &&
          node.src === TURNSTILE_SCRIPT_SRC
        ) {
          // Avoid hitting the network in test; let the test drive load/error events.
          const fake = document.createElement("script");
          fake.setAttribute("src", TURNSTILE_SCRIPT_SRC);
          scripts.push(node);
          return node;
        }
        return orig_append(node);
      });

    try {
      function Harness() {
        const [reset_key, set_reset] = useState(0);
        return (
          <TurnstileProvider site_key="0xSITEKEY">
            <Turnstile action="signup" reset_key={reset_key} />
            <button type="button" onClick={() => set_reset((n) => n + 1)}>
              Retry
            </button>
          </TurnstileProvider>
        );
      }

      const screen = await render(<Harness />);
      await vi.waitFor(() => expect(scripts).toHaveLength(1));

      // First script load fails
      scripts[0]!.dispatchEvent(new Event("error"));
      await vi.waitFor(() => expect(api_mock.render).not.toHaveBeenCalled());

      // Retry via reset_key triggers a fresh script tag
      await screen.getByRole("button", { name: "Retry", exact: true }).click();
      await vi.waitFor(() => expect(scripts).toHaveLength(2));

      window.turnstile = api_mock;
      scripts[1]!.dispatchEvent(new Event("load"));
      await vi.waitFor(() => expect(api_mock.render).toHaveBeenCalledTimes(1));
    } finally {
      append_spy.mockRestore();
    }
  });
});
