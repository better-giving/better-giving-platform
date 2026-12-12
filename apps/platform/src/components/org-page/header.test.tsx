import { clear_toasts, Toaster } from "@better-giving/ui";
import { useState } from "react";
import { MemoryRouter, useLocation } from "react-router";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { page } from "vitest/browser";
import { cleanup, render } from "vitest-browser-react";
import { reset_viewport } from "#/__tests__/fixtures/viewport";
import { DonateButton } from "./donate";
import { OrgHeader } from "./header";

const user_mock = vi.hoisted(() => ({ current: null as unknown }));
const toggle_bookmark = vi.hoisted(() => vi.fn());
vi.mock("#/hooks/use-user", () => ({
  use_user: () => ({ user: user_mock.current, toggle_bookmark }),
}));

function Where() {
  const { pathname, search } = useLocation();
  return <output data-testid="where">{pathname + search}</output>;
}

// the toaster's store is module-global: a toast raised by one test is still
// queued when the next mounts a Toaster, and shows up there beside its own
beforeEach(() => {
  clear_toasts();
});

afterEach(async () => {
  toggle_bookmark.mockReset();
  await cleanup();
  clear_toasts();
  vi.unstubAllGlobals();
  user_mock.current = null;
  window.scrollTo(0, 0);
  await reset_viewport();
});

const header = (name = "Acme Relief") => (
  <MemoryRouter>
    <OrgHeader
      name={name}
      to="/org/acme"
      bookmark={{ id: 7, name }}
      share={{ recipientName: name, url: "https://x/org/acme" }}
      donate_to="/donate/7"
    />
  </MemoryRouter>
);

describe("org header", () => {
  it("draws Share and Favorite as bare glyphs no taller than the name, in one ink, signed in or not", async () => {
    await page.viewport(1280, 900);
    // signed out it takes the viewer to log in, signed in it toggles
    for (const [user, name] of [
      [{ bookmarks: [] }, "Favorite Acme Relief"],
      [null, "Log in to save your favorites"],
    ] as const) {
      user_mock.current = user;
      const screen = await render(header());
      const fav = screen.getByRole("button", { name, exact: true });
      await expect.element(fav).toBeVisible();
      const share = screen.getByRole("button", { name: "Share", exact: true });
      const glyph = (el: Element) => el.querySelector("svg") as SVGElement;
      const name_size = Number.parseFloat(
        getComputedStyle(
          screen.getByText("Acme Relief", { exact: true }).element()
        ).fontSize
      );
      for (const el of [share.element(), fav.element()]) {
        const box = glyph(el).getBoundingClientRect();
        expect(box.height).toBeLessThanOrEqual(name_size);
        expect(box.width).toBeLessThanOrEqual(name_size);
        // the bare glyph: no fill behind it
        expect(getComputedStyle(el).backgroundColor).toBe("rgba(0, 0, 0, 0)");
      }
      expect(getComputedStyle(glyph(fav.element())).color).toBe(
        getComputedStyle(glyph(share.element())).color
      );
      // the brand primary, read off a token probe, and the share icon's three nodes
      const probe = document.createElement("span");
      probe.style.color = "var(--primary)";
      document.body.append(probe);
      const primary = getComputedStyle(probe).color;
      probe.remove();
      expect(getComputedStyle(glyph(share.element())).color).toBe(primary);
      expect(glyph(share.element()).querySelectorAll("circle")).toHaveLength(3);
      await cleanup();
    }
  });

  it.each([1280, 375])(
    "keeps Share and Favorite's 16px glyphs 28px apart, so their touch targets don't meet, at %i",
    async (w) => {
      await page.viewport(w, 800);
      const screen = await render(header());
      const share = screen.getByRole("button", { name: "Share", exact: true });
      const fav = screen.getByRole("button", {
        name: "Log in to save your favorites",
      });
      await expect.element(fav).toBeVisible();
      const glyph = (el: Element) =>
        (el.querySelector("svg") as SVGElement).getBoundingClientRect();
      const gap = glyph(fav.element()).left - glyph(share.element()).right;
      expect(gap).toBeCloseTo(28, 0);
    }
  );

  it("sends a signed-out viewer to log in, then back to the page", async () => {
    const screen = await render(
      <MemoryRouter initialEntries={["/org/acme?x=1"]}>
        <OrgHeader
          name="Acme Relief"
          to="/org/acme"
          bookmark={{ id: 7, name: "Acme Relief" }}
          donate_to="/donate/7"
        />
        <Where />
      </MemoryRouter>
    );

    await screen
      .getByRole("button", {
        name: "Log in to save your favorites",
        exact: true,
      })
      .click();

    await expect
      .element(screen.getByTestId("where"))
      .toHaveTextContent("/login?redirect=%2Forg%2Facme%3Fx%3D1");
    expect(toggle_bookmark).not.toHaveBeenCalled();
  });

  it("toggles the favorite for a signed-in viewer, naming the org in both states", async () => {
    user_mock.current = { bookmarks: [] };
    const screen = await render(header());

    await screen
      .getByRole("button", { name: "Favorite Acme Relief", exact: true })
      .click();

    expect(toggle_bookmark).toHaveBeenCalledWith(
      { id: 7, name: "Acme Relief" },
      { bookmarks: [] }
    );
    await cleanup();
    user_mock.current = { bookmarks: [{ id: 7 }] };
    const saved = await render(header());
    await expect
      .element(
        saved.getByRole("button", { name: "Favorite Acme Relief", exact: true })
      )
      .toHaveAttribute("aria-pressed", "true");
  });

  it.each([1280, 375])(
    "keeps the icons' 44px touch targets off the name and Donate at %i",
    async (w) => {
      await page.viewport(w, 800);
      const screen = await render(header("Acme"));
      const share = screen.getByRole("button", { name: "Share", exact: true });
      await expect.element(share).toBeVisible();
      const glyph = (el: Element) =>
        (el.querySelector("svg") as SVGElement).getBoundingClientRect();
      const reach = (44 - 16) / 2;
      const name = screen
        .getByRole("link", { name: "Acme", exact: true })
        .element()
        .getBoundingClientRect();
      const donate = screen
        .getByRole("link", { name: "Donate" })
        .element()
        .getBoundingClientRect();
      const fav = screen
        .getByRole("button", { name: "Log in to save your favorites" })
        .element();
      expect(glyph(share.element()).left - name.right).toBeGreaterThanOrEqual(
        reach
      );
      // Donate is later in the DOM, so a 2px meeting still gives it the tap
      expect(donate.left - glyph(fav).right).toBeGreaterThanOrEqual(reach - 2);
    }
  );

  it("holds the favorite while a save is in flight, and frees it after a failure", async () => {
    user_mock.current = { bookmarks: [] };
    let fail!: (e: Error) => void;
    toggle_bookmark.mockImplementationOnce(
      () => new Promise((_, reject) => (fail = reject))
    );
    const screen = await render(header());
    const fav = screen.getByRole("button", {
      name: "Favorite Acme Relief",
      exact: true,
    });

    await fav.click();
    await expect.element(fav).toHaveAttribute("aria-busy", "true");
    // a second press while it waits asks for nothing more
    await fav.click({ force: true });
    expect(toggle_bookmark).toHaveBeenCalledOnce();

    fail(new Error("offline"));
    await expect.element(fav).not.toHaveAttribute("aria-busy", "true");
  });

  it("says a favorite didn't save when the server turns it down", async () => {
    user_mock.current = { bookmarks: [] };
    // an HTTP error resolves rather than throws: the hook answers false
    toggle_bookmark.mockResolvedValueOnce(false);
    const screen = await render(<Toaster>{header()}</Toaster>);
    const fav = screen.getByRole("button", {
      name: "Favorite Acme Relief",
      exact: true,
    });

    await fav.click();
    await expect
      .element(
        screen.getByText(
          "Couldn't save Acme Relief to your favorites. Try again.",
          { exact: true }
        )
      )
      .toBeVisible();
    await expect.element(fav).not.toHaveAttribute("aria-busy", "true");
  });

  it("says a favorite didn't come off when the request throws", async () => {
    user_mock.current = { bookmarks: [{ id: 7, name: "Acme Relief" }] };
    toggle_bookmark.mockRejectedValueOnce(new Error("offline"));
    const screen = await render(<Toaster>{header()}</Toaster>);

    await screen
      .getByRole("button", { name: "Favorite Acme Relief", exact: true })
      .click();
    await expect
      .element(
        screen.getByText(
          "Couldn't remove Acme Relief from your favorites. Try again.",
          { exact: true }
        )
      )
      .toBeVisible();
  });

  it("names the favorite while the viewer is still loading, and holds it", async () => {
    user_mock.current = "loading";
    const screen = await render(header());
    const fav = screen.getByRole("button", {
      name: "Favorite Acme Relief",
      exact: true,
    });
    await expect.element(fav).toHaveAttribute("aria-disabled", "true");
    // a press while the viewer loads saves nothing
    await fav.click({ force: true });
    expect(toggle_bookmark).not.toHaveBeenCalled();
  });

  it("draws no icon group when the page has neither Share nor Favorite", async () => {
    await page.viewport(1280, 800);
    const screen = await render(
      <MemoryRouter>
        <OrgHeader name="Acme Relief" to="/org/acme" donate_to="/donate/7" />
      </MemoryRouter>
    );
    const donate = screen.getByRole("link", { name: "Donate" });
    await expect.element(donate).toBeVisible();
    expect(screen.getByRole("button", { name: "Share" }).query()).toBeNull();
    // Donate keeps the bar's edge: only the name and Donate's box are in it
    const bar = donate.element().closest(".page") as HTMLElement;
    expect(bar.children).toHaveLength(2);
  });

  it("leads with the monogram when the org has no logo", async () => {
    const screen = await render(header());
    const home = screen.getByRole("link", { name: "Acme Relief" });
    await expect.element(home).toBeVisible();
    const mark = home.element().querySelector("[data-monogram]");
    expect(mark).toHaveTextContent("A");
    expect(mark).toHaveAttribute("aria-hidden", "true");
  });

  it("narrows Donate's side padding on a phone", async () => {
    const inset = async (width: number) => {
      await page.viewport(width, 800);
      const screen = await render(header());
      const donate = screen.getByRole("link", { name: "Donate" });
      await expect.element(donate).toBeVisible();
      const { paddingLeft, paddingRight } = getComputedStyle(donate.element());
      await cleanup();
      return [paddingLeft, paddingRight];
    };
    expect(await inset(375)).toEqual(["16px", "16px"]);
    expect(await inset(640)).toEqual(["24px", "24px"]);
  });

  it("observes the header once per mount, across re-renders, and lets go on unmount", async () => {
    await page.viewport(1280, 900);
    const counts = { made: 0, disconnected: 0 };
    const Real = globalThis.IntersectionObserver;
    vi.stubGlobal(
      "IntersectionObserver",
      class extends Real {
        constructor(...args: ConstructorParameters<typeof Real>) {
          super(...args);
          counts.made++;
        }
        disconnect() {
          counts.disconnected++;
          super.disconnect();
        }
      }
    );
    const screen = await render(header());
    await expect.element(screen.getByRole("banner")).toBeVisible();
    await screen.rerender(header("Acme Relief International"));
    await expect
      .element(screen.getByRole("link", { name: "Acme Relief International" }))
      .toBeVisible();
    expect(counts).toEqual({ made: 1, disconnected: 0 });
    await screen.unmount();
    expect(counts).toEqual({ made: 1, disconnected: 1 });
  });

  describe("the Better Giving page's logo bar", () => {
    /** an IntersectionObserver the test reports through by hand */
    function stub_observer() {
      const watched: { cb: IntersectionObserverCallback; el: Element }[] = [];
      vi.stubGlobal(
        "IntersectionObserver",
        class {
          constructor(private cb: IntersectionObserverCallback) {}
          observe(el: Element) {
            watched.push({ cb: this.cb, el });
          }
          disconnect() {}
          unobserve() {}
          takeRecords() {
            return [];
          }
        }
      );
      /** reports the element as in or out of view to whoever watches it */
      return (el: Element, in_view: boolean) => {
        for (const w of watched.filter((w) => w.el === el)) {
          w.cb(
            [
              {
                target: el,
                isIntersecting: in_view,
                intersectionRatio: in_view ? 1 : 0,
              } as IntersectionObserverEntry,
            ],
            {} as IntersectionObserver
          );
        }
      };
    }

    function BgPage() {
      const [hero_donate, set_hero_donate] = useState<HTMLElement | null>(null);
      return (
        <MemoryRouter>
          <OrgHeader
            name="Acme Relief"
            to="/org/acme"
            donate_to="/donate/7"
            donate_after={hero_donate}
            variant="logo"
          />
          <main>
            <h1>Acme Relief</h1>
            <DonateButton to="/donate/7" size="lg" ref={set_hero_donate} />
          </main>
        </MemoryRouter>
      );
    }

    it("shows the logo from first paint, as a link home named for the org, with no name in the bar, scrolled or not", async () => {
      await page.viewport(1280, 900);
      const report = stub_observer();
      const screen = await render(<BgPage />);
      const bar = screen.getByRole("banner");
      const home = bar.getByRole("link", { name: "Acme Relief, home" });
      // at first paint, before any observer has reported
      await expect.element(home).toBeVisible();
      expect(home.element()).toHaveAttribute("href", "/org/acme");
      expect(home.element().querySelector("[data-monogram]")).not.toBeNull();
      const mark = home.element().firstElementChild as HTMLElement;
      expect(mark.getBoundingClientRect().width).toBe(40);
      // the link is a 44px target around the 40px mark
      expect(
        home.element().getBoundingClientRect().height
      ).toBeGreaterThanOrEqual(44);
      expect(
        home.element().getBoundingClientRect().width
      ).toBeGreaterThanOrEqual(44);
      expect(home.element()).toHaveAttribute("aria-current", "page");
      // Donate waits: none in the bar once the hero's Donate is reported in view
      const hero_in = screen.getByRole("main").getByRole("link", {
        name: "Donate",
      });
      report(hero_in.element(), true);
      expect(bar.getByRole("link", { name: "Donate" }).query()).toBeNull();
      expect(bar.element().textContent).not.toContain("Acme Relief");
      expect(
        bar.getByRole("heading", { name: "Acme Relief" }).query()
      ).toBeNull();

      // the hero's Donate leaves the view: the bar gains Donate, never a name
      const hero = screen.getByRole("main").getByRole("link", {
        name: "Donate",
      });
      report(hero.element(), false);
      await expect
        .element(bar.getByRole("link", { name: "Donate" }))
        .toBeVisible();
      expect(bar.element().textContent).not.toContain("Acme Relief");
      await expect.element(home).toBeVisible();
    });

    it("keeps the small mark and the name on the campaign and program pages", async () => {
      await page.viewport(1280, 900);
      stub_observer();
      const screen = await render(header());
      const home = screen
        .getByRole("banner")
        .getByRole("link", { name: "Acme Relief" });
      await expect.element(home).toBeVisible();
      expect(
        home.element().firstElementChild?.getBoundingClientRect().width
      ).toBe(28);
    });
  });

  describe("Donate once the hero's Donate has scrolled away", () => {
    /** a hero Donate the header watches, with enough page to scroll it off */
    function Page() {
      const [hero_donate, set_hero_donate] = useState<HTMLElement | null>(null);
      return (
        <MemoryRouter>
          <OrgHeader
            name="Acme Relief"
            to="/org/acme"
            donate_to="/donate/7"
            donate_after={hero_donate}
          />
          <main className="h-[300dvh]">
            <DonateButton to="/donate/7" size="lg" ref={set_hero_donate} />
          </main>
        </MemoryRouter>
      );
    }

    it("stays out of the header while the hero's Donate is in view, and comes in after", async () => {
      await page.viewport(1280, 900);
      const screen = await render(<Page />);
      const in_header = screen
        .getByRole("banner")
        .getByRole("link", { name: "Donate" });
      const hero = screen.getByRole("main").getByRole("link", {
        name: "Donate",
      });
      await expect.element(hero).toBeVisible();
      await expect.element(in_header).not.toBeInTheDocument();

      // just under the pinned header is out of view too
      const top = hero.element().getBoundingClientRect().top;
      window.scrollTo(0, top);
      await expect.element(in_header).toBeVisible();
      await expect.element(in_header).toHaveAttribute("href", "/donate/7");

      window.scrollTo(0, 0);
      await expect.element(in_header).not.toBeInTheDocument();
    });

    it("follows the same rule on a phone", async () => {
      await page.viewport(375, 800);
      const screen = await render(<Page />);
      const in_header = screen
        .getByRole("banner")
        .getByRole("link", { name: "Donate" });
      await expect
        .element(screen.getByRole("main").getByRole("link", { name: "Donate" }))
        .toBeVisible();
      await expect.element(in_header).not.toBeInTheDocument();
      window.scrollTo(0, 2000);
      await expect.element(in_header).toBeVisible();
    });

    it("runs an in-page Donate as a button under the same rule", async () => {
      await page.viewport(1280, 900);
      const on_donate = vi.fn();
      function InPage() {
        const [hero, set_hero] = useState<HTMLElement | null>(null);
        return (
          <MemoryRouter>
            <OrgHeader
              name="Acme Relief"
              to="/org/acme"
              on_donate={on_donate}
              donate_after={hero}
            />
            <main className="h-[300dvh]">
              <span ref={set_hero}>hero donate</span>
            </main>
          </MemoryRouter>
        );
      }
      const screen = await render(<InPage />);
      const banner = screen.getByRole("banner");
      const in_header = banner.getByRole("button", { name: "Donate" });
      await expect.element(screen.getByText("hero donate")).toBeVisible();
      await expect.element(in_header).not.toBeInTheDocument();
      window.scrollTo(0, 2000);
      await expect.element(in_header).toBeVisible();
      expect(banner.getByRole("link", { name: "Donate" }).query()).toBeNull();
      await expect
        .element(in_header)
        .toHaveAttribute("aria-haspopup", "dialog");
      await in_header.click();
      expect(on_donate).toHaveBeenCalledOnce();
    });

    interface IHidden {
      from_lg?: boolean;
    }
    /** a hero Donate with no box, so never in view */
    function Hidden({ from_lg = false }: IHidden) {
      const [hero, set_hero] = useState<HTMLElement | null>(null);
      return (
        <MemoryRouter>
          <OrgHeader
            name="Acme Relief"
            to="/org/acme"
            donate_to="/donate/7"
            donate_from_lg={from_lg}
            donate_after={hero}
          />
          <main>
            <DonateButton to="/donate/7" ref={set_hero} classes="hidden" />
          </main>
        </MemoryRouter>
      );
    }

    it("counts a hero Donate with no box as away", async () => {
      await page.viewport(1280, 900);
      const screen = await render(<Hidden />);
      await expect
        .element(
          screen.getByRole("banner").getByRole("link", { name: "Donate" })
        )
        .toBeVisible();
    });

    it("keeps a from-lg Donate out below lg, though the hero's Donate is away", async () => {
      await page.viewport(1280, 900);
      const screen = await render(<Hidden from_lg />);
      const in_header = screen
        .getByRole("banner")
        .getByRole("link", { name: "Donate" });
      // shown at lg first, so its absence below is the width alone
      await expect.element(in_header).toBeVisible();
      await page.viewport(375, 800);
      await expect.element(in_header).not.toBeInTheDocument();
      await page.viewport(1024, 800);
      await expect.element(in_header).toBeVisible();
    });
  });
});
