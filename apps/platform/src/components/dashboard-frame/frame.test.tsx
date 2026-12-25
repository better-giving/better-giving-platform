import { FileDropzone } from "@better-giving/ui";
import { ListCheck, Wallet } from "lucide-react";
import type { ReactNode } from "react";
import { createRoutesStub } from "react-router";
import { afterEach, describe, expect, test, vi } from "vitest";
import { cleanup, render } from "vitest-browser-react";
import { page } from "vitest/browser";
import { reset_viewport } from "#/__tests__/fixtures/viewport";
import { ImgEditor } from "#/components/img-editor";
import { NestedHeader } from "#/components/nested-header";
import { DashboardFrame } from "./frame";
import type { LinkGroup } from "./links";

vi.mock("#/hooks/use-session", () => ({
  use_session: () => ({
    session: undefined,
    is_loading: false,
    revalidate: vi.fn(),
  }),
}));

const link_groups: LinkGroup[] = [
  {
    links: [
      {
        title: "Programs",
        to: "programs",
        nests: ["program-editor"],
        icon: { fn: ListCheck },
      },
      { title: "Banking", to: "banking", icon: { fn: Wallet } },
      { title: "Campaigns", to: "campaigns", end: true, icon: { fn: Wallet } },
    ],
  },
];

const account = { name: "Amara Lindqvist", email: "amara@example.org" };

afterEach(async () => {
  await cleanup();
  await reset_viewport();
  // oxlint-disable-next-line unicorn/no-document-cookie -- clears the one cookie the frame writes
  document.cookie = "dashboard_rail=; Path=/; Max-Age=0";
});

function stub(brand?: ReactNode, rail = false) {
  return createRoutesStub([
    {
      path: "/admin/:id",
      Component: () => (
        <DashboardFrame
          linkGroups={link_groups}
          rootRoute="/admin/:id/"
          account={account}
          rail={rail}
          brand={brand}
        />
      ),
      children: [
        { path: "programs", Component: () => <h1>Programs page</h1> },
        { path: "program-editor/:pid", Component: () => <h1>Editor</h1> },
        { path: "banking", Component: () => <h1>Banking page</h1> },
        { path: "banking/new", Component: () => <h1>New bank</h1> },
        { path: "campaigns", Component: () => <h1>Campaigns page</h1> },
        { path: "campaigns/new", Component: () => <h1>New campaign</h1> },
      ],
    },
  ]);
}

async function frame_at(path: string, brand?: ReactNode, rail = false) {
  const Stub = stub(brand, rail);
  return render(<Stub initialEntries={[path]} />);
}

describe("dashboard frame", () => {
  // route focus looks for the first h1 inside `main`, and without one falls
  // back to the whole document — where the chrome's heading comes first
  test("the view renders inside the page's one main landmark, the chrome outside it", async () => {
    await page.viewport(1440, 900);
    const screen = await frame_at("/admin/1/banking");

    const heading = screen.getByRole("heading", { name: "Banking page" });
    await expect.element(heading).toBeVisible();
    expect(screen.getByRole("main").elements()).toHaveLength(1);
    const main = screen.getByRole("main").element();
    expect(main.contains(heading.element())).toBe(true);
    const header = document.querySelector("header");
    expect(header).not.toBeNull();
    expect(main.contains(header)).toBe(false);
    expect(main.contains(screen.getByRole("contentinfo").element())).toBe(
      false
    );
  });

  test("the sidebar names the product home and the account", async () => {
    await page.viewport(1440, 900);
    const screen = await frame_at("/admin/1/banking");

    await expect
      .element(screen.getByTitle("Go to Home page").first())
      .toBeInTheDocument();
    await expect
      .element(screen.getByRole("button", { name: /Amara Lindqvist/ }))
      .toBeVisible();
  });

  test("a brand takes the app mark's place in the sidebar head, and the bar holds none", async () => {
    await page.viewport(1440, 900);
    const screen = await frame_at(
      "/admin/1/banking",
      <button type="button">Switch organization</button>
    );

    const ctx = screen.getByRole("button", { name: "Switch organization" });
    await expect.element(ctx).toBeVisible();
    const el = ctx.element();
    expect(el.closest("aside")).not.toBeNull();
    // no bar at this width, and none that could hold it
    const header = document.querySelector("header");
    expect(header).not.toBeNull();
    expect(header?.contains(el)).toBe(false);
    expect(screen.getByTitle("Go to Home page").query()).toBeNull();
  });

  test("at phone width the brand heads the drawer, and a long one truncates without widening the page", async () => {
    await page.viewport(390, 844);
    const screen = await frame_at(
      "/admin/1/banking",
      <span className="flex w-full min-w-0 items-center">
        <span className="min-w-0 truncate">
          A Very Long Nonprofit Organization Name For The Greater Riverside Area
        </span>
      </span>
    );

    await screen.getByRole("button", { name: "Menu" }).click();
    const drawer = screen.getByRole("dialog", { name: "Menu" });
    await expect.element(drawer.getByText(/A Very Long/)).toBeVisible();
    const close = drawer.getByRole("button", { name: "Close menu" });
    await expect.element(close).toBeVisible();
    const long = drawer.getByText(/A Very Long/).element();
    expect(long.getBoundingClientRect().right).toBeLessThanOrEqual(
      close.element().getBoundingClientRect().left
    );
    await expect
      .poll(() => document.documentElement.scrollWidth)
      .toBeLessThanOrEqual(390);
  });
});

describe("dashboard frame marks the page's owning link", () => {
  test("a sidebar destination is the current page", async () => {
    await page.viewport(1440, 900);
    const screen = await frame_at("/admin/1/banking");
    await expect
      .element(screen.getByRole("link", { name: "Banking" }).first())
      .toHaveAttribute("aria-current", "page");
  });

  test("a page declared in `nests` marks the link that declares it", async () => {
    await page.viewport(1440, 900);
    const screen = await frame_at("/admin/1/program-editor/abc123");
    await expect
      .element(screen.getByRole("link", { name: "Programs" }).first())
      .toHaveAttribute("aria-current", "page");
    await expect
      .element(screen.getByRole("link", { name: "Banking" }).first())
      .not.toHaveAttribute("aria-current");
  });

  test("on a page nested under a link, that link is marked and leads back", async () => {
    await page.viewport(1440, 900);
    const screen = await frame_at("/admin/1/banking/new");
    const banking = screen.getByRole("link", { name: "Banking" }).first();
    await expect.element(banking).toHaveAttribute("aria-current", "page");

    await banking.click();
    await expect
      .element(screen.getByRole("heading", { name: "Banking page" }))
      .toBeVisible();
  });
});

describe("dashboard frame on a phone", () => {
  test("the menu button opens the drawer with the same links, and a link closes it", async () => {
    await page.viewport(390, 844);
    const screen = await frame_at("/admin/1/banking");

    await screen.getByRole("button", { name: "Menu" }).click();
    const drawer = screen.getByRole("dialog", { name: "Menu" });
    await expect.element(drawer).toBeVisible();
    await expect
      .element(drawer.getByRole("link", { name: "Programs" }))
      .toBeVisible();

    await drawer.getByRole("link", { name: "Programs" }).click();
    await expect
      .element(screen.getByRole("heading", { name: "Programs page" }))
      .toBeVisible();
    await expect
      .element(screen.getByRole("button", { name: "Menu" }))
      .toHaveAttribute("aria-expanded", "false");
    await expect.element(drawer).not.toBeInTheDocument();
  });
});

describe("dashboard frame account menu", () => {
  test("the menu offers Dashboard and Log out, and Log out posts to /logout", async () => {
    await page.viewport(1440, 900);
    const logout = vi.fn((_: { request: Request }) => null);
    const Stub = createRoutesStub([
      {
        path: "/admin/:id",
        Component: () => (
          <DashboardFrame
            linkGroups={link_groups}
            rootRoute="/admin/:id/"
            account={account}
            rail={false}
          />
        ),
        children: [{ path: "banking", Component: () => <h1>Banking</h1> }],
      },
      { path: "/logout", action: logout, Component: () => null },
    ]);
    const screen = await render(<Stub initialEntries={["/admin/1/banking"]} />);

    await screen.getByRole("button", { name: /Amara Lindqvist/ }).click();
    const dashboard = screen.getByRole("menuitem", { name: "Dashboard" });
    await expect.element(dashboard).toBeVisible();
    await expect.element(dashboard).toHaveAttribute("href", "/dashboard");
    await expect.element(screen.getByText("amara@example.org")).toBeVisible();
    await screen.getByRole("menuitem", { name: "Log out" }).click();
    await vi.waitFor(() => expect(logout).toHaveBeenCalledOnce());
    const [{ request }] = logout.mock.calls[0];
    expect(request.method).toBe("POST");
    expect(new URL(request.url).pathname).toBe("/logout");
  });
});

describe("dashboard frame on a phone: a nested page", () => {
  test("under an `end` link the bar names the section, and its row is marked as the page above", async () => {
    await page.viewport(390, 844);
    const screen = await frame_at("/admin/5/campaigns/new");
    await expect
      .element(screen.getByRole("banner").getByText("Campaigns"))
      .toBeVisible();
    await screen.getByRole("button", { name: "Menu" }).click();
    await expect
      .element(
        screen
          .getByRole("dialog", { name: "Menu" })
          .getByRole("link", { name: "Campaigns" })
      )
      .toHaveAttribute("aria-current", "true");
  });
});

describe("dashboard frame rail", () => {
  test("the toggle saves the choice in a cookie the loaders read back", async () => {
    await page.viewport(1440, 900);
    const screen = await frame_at("/admin/1/banking");
    await screen.getByRole("button", { name: "Collapse sidebar" }).click();
    expect(document.cookie).toContain("dashboard_rail=1");
    await screen.getByRole("button", { name: "Expand sidebar" }).click();
    expect(document.cookie).toContain("dashboard_rail=0");
  });

  test("a saved choice is the first render, not an animation from open", async () => {
    await page.viewport(1440, 900);
    const screen = await frame_at("/admin/1/banking", undefined, true);
    await expect
      .element(screen.getByRole("button", { name: "Expand sidebar" }))
      .toBeVisible();
  });
});

describe("dashboard frame's bar", () => {
  const bar = () => document.querySelector("header") as HTMLElement;

  test.for([1280, 1440])(
    "there is no bar at %ipx: the page starts at the top",
    async (w) => {
      await page.viewport(w, 900);
      const screen = await frame_at("/admin/1/banking");
      await expect
        .element(screen.getByRole("heading", { name: "Banking page" }))
        .toBeVisible();
      expect(screen.getByRole("banner").elements()).toHaveLength(0);
      expect(getComputedStyle(bar()).display).toBe("none");
      expect(
        screen.getByRole("main").element().getBoundingClientRect().top
      ).toBe(0);
    }
  );

  test("at 375 the bar names the section and holds the menu button", async () => {
    await page.viewport(375, 800);
    const screen = await frame_at("/admin/1/banking");
    const banner = screen.getByRole("banner");
    await expect
      .element(banner.getByRole("button", { name: "Menu" }))
      .toBeVisible();
    await expect.element(banner.getByText("Banking")).toBeVisible();
  });

  // the sidebar's links are in the page at 1440; a phone reaches them through
  // the drawer, whose own test covers the navigation
  test.for([1440])(
    "a dashboard navigation shows the frame's route-load line at the top of the page at %ipx",
    async (w) => {
      await page.viewport(w, 900);
      const Stub = createRoutesStub([
        {
          path: "/admin/:id",
          Component: () => (
            <DashboardFrame
              linkGroups={link_groups}
              rootRoute="/admin/:id/"
              account={account}
              rail={false}
            />
          ),
          children: [
            { path: "programs", Component: () => <h1>Programs page</h1> },
            {
              path: "banking",
              loader: () => new Promise((done) => setTimeout(done, 3000)),
              Component: () => <h1>Banking page</h1>,
            },
          ],
        },
      ]);
      const screen = await render(
        <Stub initialEntries={["/admin/1/programs"]} />
      );
      await screen.getByRole("link", { name: "Banking" }).first().click();
      const line = screen.getByRole("progressbar", { name: "Loading page" });
      await expect.element(line).toBeVisible();
      expect(line.element().getBoundingClientRect().top).toBe(0);
    }
  );
});

describe("dashboard frame's anchored landings", () => {
  // the page leaves room under the phone's bar, the only sticky one, so the
  // frame cancels the shared fields' own `scroll-mt-24` at every width: a
  // margin would add to that room. the owners are rendered, so renaming their
  // offset fails here
  const scroll_mt = (width: number) =>
    test(`a landing clears the bar, and ImgEditor and FileDropzone land where a heading does, at ${width}px`, async () => {
      await page.viewport(width, 900);
      const Stub = createRoutesStub([
        {
          path: "/admin/:id",
          Component: () => (
            <DashboardFrame
              linkGroups={link_groups}
              rootRoute="/admin/:id/"
              account={account}
              rail={false}
            />
          ),
          children: [
            {
              path: "banking",
              Component: () => (
                <>
                  {/* room to scroll each landing to the top */}
                  <div style={{ height: 2000 }} />
                  <h2>Section</h2>
                  <ImgEditor
                    value=""
                    on_change={vi.fn()}
                    on_undo={vi.fn()}
                    spec={{
                      type: ["image/png"],
                      aspect: [1, 1],
                      max_size: 5e6,
                    }}
                  />
                  <FileDropzone
                    dropzone_name="Supporting document"
                    value=""
                    onChange={vi.fn()}
                    specs={{ mbLimit: 6, mimeTypes: ["application/pdf"] }}
                    upload={vi.fn()}
                    report_error={vi.fn()}
                  />
                  <div style={{ height: 2000 }} />
                </>
              ),
            },
          ],
        },
      ]);
      const screen = await render(
        <Stub initialEntries={["/admin/1/banking"]} />
      );
      await expect.element(screen.getByText(/png/i).first()).toBeVisible();
      await expect.element(screen.getByText(/pdf/i).first()).toBeVisible();
      const roots = screen
        .getByText(/Valid types are/)
        .elements()
        .map((el) => el.closest(".scroll-mt-24"));
      expect(roots).toHaveLength(2);
      const landing = (el: Element) => {
        el.scrollIntoView({ block: "start" });
        return el.getBoundingClientRect().top;
      };
      const heading = landing(
        screen.getByRole("heading", { name: "Section" }).element()
      );
      // 0 from md, where the bar is display:none
      const bar = document.querySelector("header") as HTMLElement;
      expect(heading).toBeGreaterThanOrEqual(bar.offsetHeight);
      // no bar, so no room left above a landing
      if (width >= 768) expect(heading).toBeLessThanOrEqual(1);
      for (const root of roots) {
        expect(root).not.toBeNull();
        // the browser rounds the scroll, so a landing can be a fraction off
        const off = Math.abs(landing(root as Element) - heading);
        expect(off).toBeLessThanOrEqual(1);
      }
    });
  scroll_mt(375);
  scroll_mt(1440);
});

describe("dashboard frame on a phone: where you are", () => {
  test("the bar names the owning link, and there is no desktop bar", async () => {
    await page.viewport(390, 844);
    const phone = await frame_at("/admin/1/banking");
    await expect
      .element(phone.getByRole("banner").getByText("Banking"))
      .toBeVisible();
    await cleanup();
    await page.viewport(1440, 900);
    const wide = await frame_at("/admin/1/banking");
    expect(wide.getByRole("banner").elements()).toHaveLength(0);
  });
});

describe("dashboard frame's nested page trail", () => {
  const middle = (el: Element) => {
    const r = el.getBoundingClientRect();
    return r.top + r.height / 2;
  };
  const nested = (rail: boolean) => {
    const Stub = createRoutesStub([
      {
        path: "/admin/:id",
        Component: () => (
          <DashboardFrame
            linkGroups={link_groups}
            rootRoute="/admin/:id/"
            account={account}
            rail={rail}
            brand={<span>Org name</span>}
          />
        ),
        children: [
          {
            path: "banking/new",
            Component: () => (
              <div className="px-4 py-4 md:px-10 md:py-8">
                <NestedHeader
                  classes="mb-3"
                  parents={[{ label: "Banking", to: "/admin/1/banking" }]}
                  title="Add a bank account"
                />
                <p>Below</p>
              </div>
            ),
          },
        ],
      },
    ]);
    return render(<Stub initialEntries={["/admin/1/banking/new"]} />);
  };

  test.for<[string, number, boolean]>([
    ["open", 1440, false],
    ["open", 768, false],
    ["collapsed", 1440, true],
  ])(
    "the trail's text is on the sidebar head's line, %s sidebar at %i px",
    async ([, width, rail]) => {
      await page.viewport(width, 900);
      const screen = await nested(rail);
      const h1 = screen.getByRole("heading", { name: "Add a bank account" });
      await expect.element(h1).toBeVisible();
      // the open head shows the org name; the rail's head holds the toggle
      // alone, on the same line
      const mark = rail
        ? screen.getByRole("button", { name: "Expand sidebar" })
        : screen.getByText("Org name");
      // the head's middle is 32px; the mark's own box is within a pixel of it
      expect(middle(h1.element())).toBe(32);
      expect(Math.abs(middle(mark.element()) - 32)).toBeLessThanOrEqual(1);
    }
  );

  test("the page under the trail does not move, and the phone trail is not lifted", async () => {
    await page.viewport(1440, 900);
    const wide = await nested(false);
    await expect.element(wide.getByText("Below")).toBeVisible();
    // 32px gutter + 20px line + the caller's 12px gap
    expect(wide.getByText("Below").element().getBoundingClientRect().top).toBe(
      64
    );
    await cleanup();
    await page.viewport(390, 844);
    const phone = await nested(false);
    const h1 = phone.getByRole("heading", { name: "Add a bank account" });
    await expect.element(h1).toBeVisible();
    // the bar's 64px row, then the 16px gutter and half the 20px line
    expect(middle(h1.element())).toBeCloseTo(64 + 16 + 10, 0);
  });
});
