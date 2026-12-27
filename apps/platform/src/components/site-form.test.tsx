import { describe, expect, test, vi } from "vitest";
import { render } from "vitest-browser-react";
import { SiteForm } from "./site-form";

const HOST = "https://charity.example";

const mount = async (site = "https://whales.invalid") => {
  // the runner's page frames this one, as a nonprofit's website would
  const to_host = vi
    .spyOn(window.parent, "postMessage")
    .mockImplementation(() => {});
  const screen = await render(
    <SiteForm
      url={`${site}/forms/frm_a`}
      embed_id="old-1"
      name="Whales"
      host_origin={HOST}
    />
  );
  const frame = screen
    .getByTitle("Donate to Whales")
    .element() as HTMLIFrameElement;
  const says = (
    data: object,
    from: { source: Window | null; origin: string } = {
      source: frame.contentWindow,
      origin: site,
    }
  ) =>
    window.dispatchEvent(
      new MessageEvent("message", {
        ...from,
        data: { form_id: "old-1", ...data },
      })
    );
  // the starting height, sent before the site says anything
  to_host.mockClear();
  return { frame, says, to_host };
};

describe("the hosted site's form on an old embed address", () => {
  test("tells the site who frames it and which embed it is, and lets it take Apple Pay and Google Pay", async () => {
    const { frame } = await mount();

    const sp = new URL(frame.src).searchParams;
    expect(sp.get("parent_origin")).toBe(window.location.origin);
    expect(sp.get("embed")).toBe("old-1");
    expect(frame.allow).toContain("payment");
  });

  test("takes the height the site says, and passes it on", async () => {
    const { frame, says, to_host } = await mount();

    says({ type: "resize", height: 731 });

    await vi.waitFor(() => expect(frame.offsetHeight).toBe(731));
    // the placeholder is gone, so a donor's click reaches the form
    await vi.waitFor(() => {
      const r = frame.getBoundingClientRect();
      expect(
        document.elementFromPoint(r.x + r.width / 2, r.y + r.height / 2)
      ).toBe(frame);
    });
    expect(to_host).toHaveBeenCalledExactlyOnceWith(
      { type: "resize", height: 731, form_id: "old-1" },
      HOST
    );
  });

  test("asks the nonprofit's page to go to the thank-you page, and answers the site when it does", async () => {
    // the browser lets a test watch only a frame of its own origin
    const { frame, says, to_host } = await mount(window.location.origin);
    const to_site = vi
      .spyOn(frame.contentWindow!, "postMessage")
      .mockImplementation(() => {});

    says({ type: "redirect", redirect_url: `${HOST}/thanks` });

    expect(to_host).toHaveBeenCalledExactlyOnceWith(
      { type: "redirect", redirect_url: `${HOST}/thanks`, form_id: "old-1" },
      HOST
    );
    expect(to_site).not.toHaveBeenCalled();

    says({ type: "redirect_ack" }, { source: window.parent, origin: HOST });

    expect(to_site).toHaveBeenCalledExactlyOnceWith(
      { type: "redirect_ack", form_id: "old-1" },
      window.location.origin
    );
  });

  test("drops a redirect from any page but the site's form", async () => {
    const { frame, says, to_host } = await mount();
    const redirect = { type: "redirect", redirect_url: "https://evil.example" };

    says(redirect, { source: window, origin: "https://whales.invalid" });
    says(redirect, {
      source: frame.contentWindow,
      origin: "https://evil.example",
    });

    expect(to_host).not.toHaveBeenCalled();
  });
});
