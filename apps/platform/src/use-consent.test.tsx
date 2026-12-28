import { createRoutesStub } from "react-router";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { cleanup, render } from "vitest-browser-react";

const when_idle = vi.hoisted(() => vi.fn());

vi.mock("./when-idle", () => ({
  when_idle,
}));

import { accept_earlier } from "#/__tests__/fixtures/accept-earlier";
import { open_donation_page, useConsent } from "./use-consent";

const harness = (enabled: boolean) => {
  function Harness() {
    useConsent(enabled);
    return <div data-testid="consent-harness" />;
  }
  const Stub = createRoutesStub([{ path: "*", Component: Harness }]);
  return <Stub />;
};

const consent_links = () =>
  Array.from(document.head.querySelectorAll('link[rel="stylesheet"]'));

describe("useConsent", () => {
  let initial_links: Set<Element>;

  beforeEach(() => {
    when_idle.mockReset();
    delete (window as { dataLayer?: unknown }).dataLayer;
    initial_links = new Set(consent_links());
  });

  afterEach(async () => {
    await cleanup();
    vi.restoreAllMocks();
    const { reset } = await import("vanilla-cookieconsent");
    reset(true);
    for (const el of consent_links()) {
      if (!initial_links.has(el)) el.remove();
    }
    delete (window as { dataLayer?: unknown }).dataLayer;
    window.history.replaceState({}, "", "/");
  });

  it("loads cookie consent on ordinary routes when enabled", async () => {
    window.history.replaceState({}, "", "/marketplace");
    await render(harness(true));

    await vi.waitFor(() => expect(when_idle).toHaveBeenCalledOnce());
    const added = consent_links().filter((el) => !initial_links.has(el));
    expect(added).toHaveLength(2);
    expect(window.dataLayer).toEqual([]);
  });

  it("loads nothing when disabled", async () => {
    window.history.replaceState({}, "", "/marketplace");
    await render(harness(false));

    expect(when_idle).not.toHaveBeenCalled();
    const added = consent_links().filter((el) => !initial_links.has(el));
    expect(added).toHaveLength(0);
    expect(window.dataLayer).toBeUndefined();
  });

  it.each([
    "/photo-upload?token=secret-photo-tok",
    "/Photo-Upload?token=secret-photo-tok",
    "/bank-confirm?token=secret-bank-tok",
    "/Bank-Confirm?token=secret-bank-tok",
    "/login/reset?type=set-password&token=secret-reset-tok",
    "/Login/Reset?type=set-password&token=secret-reset-tok",
    "/forms/7",
    "/donate-widget/7",
  ])("never loads third-party consent scripts on %s", async (path) => {
    window.history.replaceState({}, "", path);
    await render(harness(true));

    expect(when_idle).not.toHaveBeenCalled();
    const added = consent_links().filter((el) => !initial_links.has(el));
    expect(added).toHaveLength(0);
    expect(window.dataLayer).toBeUndefined();
  });

  // last in the file: the tools stay started for as long as its document lives
  it("starts an analytics-only answer's tools once, and counts them as started", async () => {
    when_idle.mockImplementation((fn: () => void) => fn());
    // the library does nothing in an automated browser
    vi.spyOn(Navigator.prototype, "webdriver", "get").mockReturnValue(false);
    const scripts: string[] = [];
    const append = document.head.appendChild.bind(document.head);
    vi.spyOn(document.head, "appendChild").mockImplementation((node) => {
      if (!(node instanceof HTMLScriptElement)) return append(node);
      scripts.push(node.getAttribute("src") ?? "");
      return node;
    });
    window.history.replaceState({}, "", "/marketplace");
    accept_earlier(["necessary", "analytics"]);

    await render(harness(true));
    await vi.waitFor(() => expect(scripts).toContain("/scripts/gtm-init.js"));

    // the root error page mounts the layout again
    await cleanup();
    await render(harness(true));
    await new Promise((done) => setTimeout(done, 100));
    expect(
      scripts.filter((src) => src === "/scripts/gtm-init.js")
    ).toHaveLength(1);
    expect(scripts).not.toContain("/scripts/meta-pixel.js");

    // the page load is stopped, or it would unload the test
    vi.spyOn(window, "stop").mockImplementation(() => {});
    const page_load = new Promise<void>((done) => {
      (window as any).navigation.addEventListener("navigate", (e: any) => {
        if (e.destination.sameDocument) return;
        e.preventDefault();
        done();
      });
    });
    const url = new URL("/donate/7", window.location.origin);
    const next = vi.fn(async () => {});
    void open_donation_page({ url, request: new Request(url) }, next);
    expect(next).not.toHaveBeenCalled();
    await page_load;
  });
});
