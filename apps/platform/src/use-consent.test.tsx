import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { cleanup, render } from "vitest-browser-react";

const when_idle = vi.hoisted(() => vi.fn());

vi.mock("./when-idle", () => ({
  when_idle,
}));

import { useConsent } from "./use-consent";

function Harness({ enabled = true }: { enabled?: boolean }) {
  useConsent(enabled);
  return <div data-testid="consent-harness" />;
}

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
    for (const el of consent_links()) {
      if (!initial_links.has(el)) el.remove();
    }
    delete (window as { dataLayer?: unknown }).dataLayer;
    window.history.replaceState({}, "", "/");
  });

  it("loads cookie consent on ordinary routes when enabled", async () => {
    window.history.replaceState({}, "", "/marketplace");
    await render(<Harness enabled />);

    await vi.waitFor(() => expect(when_idle).toHaveBeenCalledOnce());
    const added = consent_links().filter((el) => !initial_links.has(el));
    expect(added).toHaveLength(2);
    expect(window.dataLayer).toEqual([]);
  });

  it("loads nothing when disabled", async () => {
    window.history.replaceState({}, "", "/marketplace");
    await render(<Harness enabled={false} />);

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
  ])("never loads third-party consent scripts on %s", async (path) => {
    window.history.replaceState({}, "", path);
    await render(<Harness enabled />);

    expect(when_idle).not.toHaveBeenCalled();
    const added = consent_links().filter((el) => !initial_links.has(el));
    expect(added).toHaveLength(0);
    expect(window.dataLayer).toBeUndefined();
  });
});
