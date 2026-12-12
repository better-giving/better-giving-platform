import { FileDropzone } from "@better-giving/ui";
import { ListCheck, Wallet } from "lucide-react";
import type { ReactNode } from "react";
import { createRoutesStub, redirect } from "react-router";
import { afterEach, describe, expect, test, vi } from "vitest";
import { page, userEvent } from "vitest/browser";
import { cleanup, render } from "vitest-browser-react";
import { reset_viewport } from "#/__tests__/fixtures/viewport";
import { ImgEditor } from "#/components/img-editor";
import { NestedHeader } from "#/components/nested-header";
import { BankCodeStep } from "#/routes/admin.$id.banking.new/code-step";
import Banking, {
  shouldRevalidate,
} from "#/routes/admin.$id.banking.new/route";
import { DashboardFrame } from "./frame";
import type { LinkGroup } from "./links";

// the bank page's server half pulls in the database; its component is what runs here
vi.mock("#/routes/admin.$id.banking.new/api", () => ({
  action: vi.fn(),
  loader: vi.fn(),
}));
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

function stub(brand?: ReactNode, rail = false, title?: ReactNode) {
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
          title={title}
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

async function frame_at(
  path: string,
  brand?: ReactNode,
  rail = false,
  title?: ReactNode
) {
  const Stub = stub(brand, rail, title);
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

describe("dashboard frame account menu for a person signed in through a site", () => {
  test("no donor Dashboard item, and Log out is still there", async () => {
    await page.viewport(1440, 900);
    const Stub = createRoutesStub([
      {
        path: "/admin/:id",
        Component: () => (
          <DashboardFrame
            linkGroups={link_groups}
            rootRoute="/admin/:id/"
            account={account}
            rail={false}
            site_session
          />
        ),
        children: [{ path: "banking", Component: () => <h1>Banking</h1> }],
      },
    ]);
    const screen = await render(<Stub initialEntries={["/admin/1/banking"]} />);

    await screen.getByRole("button", { name: /Amara Lindqvist/ }).click();
    await expect
      .element(screen.getByRole("menuitem", { name: "Log out" }))
      .toBeVisible();
    await expect
      .element(screen.getByRole("menuitem", { name: "Dashboard" }))
      .not.toBeInTheDocument();
  });
});

describe("dashboard frame on a phone: a nested page", () => {
  test("the bar names the section of an `end` link, which the sidebar does not mark", async () => {
    await page.viewport(390, 844);
    const screen = await frame_at("/admin/5/campaigns/new");
    await expect
      .element(screen.getByRole("banner").getByText("Campaigns"))
      .toBeVisible();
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
    "a page with no title draws no bar at %ipx: the page starts at the top",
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

  test("a page with a title keeps the bar at 1440", async () => {
    await page.viewport(1440, 900);
    const screen = await frame_at("/admin/1/banking", undefined, false, "Acme");
    await expect
      .element(screen.getByRole("banner").getByText("Acme"))
      .toBeVisible();
  });

  test("a titled page gets no phone title at 375: the section name stands in only without one", async () => {
    await page.viewport(375, 800);
    const screen = await frame_at("/admin/1/banking", undefined, false, "Acme");
    const banner = screen.getByRole("banner");
    await expect.element(banner.getByText("Acme")).toBeVisible();
    await expect.element(banner.getByText("Banking")).not.toBeInTheDocument();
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
  // the frame cancels the shared fields' own `scroll-mt-24` from md, because
  // the bar scrolls with the page there; the phone's bar is the only sticky one.
  // the owners are rendered, so renaming their offset fails here
  const scroll_mt = (width: number) =>
    test(`ImgEditor's and FileDropzone's 24 offset is ${width < 768 ? "kept" : "dropped"} at ${width}px`, async () => {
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
      for (const root of roots) {
        expect(root).not.toBeNull();
        expect(getComputedStyle(root as Element).scrollMarginTop).toBe(
          width < 768 ? "96px" : "0px"
        );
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

type CodeAnswer = {
  state?: "ok" | "wrong" | "expired" | "too_many" | "none";
  sent?: boolean;
  failed?: boolean;
  wait_s?: number;
};

/** `answer` returns the verify answer; a "send" intent always answers sent */
const mount_code_step = async (answer: () => CodeAnswer) => {
  let loads = 0;
  const Stub = createRoutesStub([
    {
      path: "/",
      // the real route reloads its loader after every post; a slow reload keeps
      // the fetcher busy after its answer has arrived
      loader: async () => {
        if (loads++ > 0) await new Promise((r) => setTimeout(r, 400));
        return null;
      },
      Component: () => (
        <BankCodeStep
          step={{ state: "ask", wait_s: 0, email: "marisol@lanternstreet.org" }}
        />
      ),
      action: async ({ request }) => {
        const form = await request.formData();
        return form.get("intent") === "send"
          ? { sent: true, wait_s: 30 }
          : answer();
      },
    },
  ]);
  const screen = await render(<Stub initialEntries={["/"]} />);
  return { screen, code: screen.getByLabelText("Code") };
};

const EXPIRED = "That code has expired. We emailed you a new one.";
const TOO_MANY = "Too many wrong codes. Send a new code to try again.";

describe("the bank code step", () => {
  test("the fifth wrong code clears the field and locks it, leaving only Send a new code", async () => {
    await page.viewport(1440, 900);
    const { screen, code } = await mount_code_step(() => ({
      state: "too_many",
    }));
    await expect
      .element(screen.getByText("Enter the code we emailed you"))
      .toBeVisible();

    await code.fill("482913");
    await screen.getByRole("button", { name: "Continue" }).click();

    await expect.element(code).toBeDisabled();
    await expect.element(code).toHaveValue("");
    await expect.element(screen.getByText(TOO_MANY)).toBeVisible();
    await expect
      .element(screen.getByRole("button", { name: "Continue" }))
      .not.toBeInTheDocument();
    await expect
      .element(screen.getByRole("button", { name: "Send a new code" }))
      .toBeVisible();
  });

  test("focus is on Send a new code after the fifth wrong code", async () => {
    await page.viewport(1440, 900);
    const { screen, code } = await mount_code_step(() => ({
      state: "too_many",
    }));
    await code.fill("482913");
    await screen.getByRole("button", { name: "Continue" }).click();

    await expect
      .element(screen.getByRole("button", { name: "Send a new code" }))
      .toHaveFocus();
  });

  test("Send a new code unlocks a locked field: enabled, empty, Continue back", async () => {
    await page.viewport(1440, 900);
    const { screen, code } = await mount_code_step(() => ({
      state: "too_many",
    }));
    await code.fill("482913");
    await screen.getByRole("button", { name: "Continue" }).click();
    await expect.element(code).toBeDisabled();

    await screen.getByRole("button", { name: "Send a new code" }).click();

    await expect.element(code).toBeEnabled();
    await expect.element(code).toHaveValue("");
    await expect
      .element(screen.getByRole("button", { name: "Continue" }))
      .toBeVisible();
    await expect.element(screen.getByText(TOO_MANY)).not.toBeInTheDocument();
  });

  test("a wrong code keeps what was typed; an expired one clears it and starts the wait", async () => {
    await page.viewport(1440, 900);
    let answer: CodeAnswer = { state: "wrong" };
    const { screen, code } = await mount_code_step(() => answer);

    await code.fill("482913");
    await screen.getByRole("button", { name: "Continue" }).click();
    await expect
      .element(screen.getByText("That code is wrong. Check it and try again."))
      .toBeVisible();
    await expect.element(code).toHaveValue("482913");

    answer = { state: "expired", wait_s: 30 };
    await screen.getByRole("button", { name: "Continue" }).click();
    await expect.element(screen.getByText(EXPIRED)).toBeVisible();
    await expect.element(code).toHaveValue("");
    // the real action answers an expired code with the new send's wait
    await expect
      .element(screen.getByText(/Available again in 00:(30|29)/))
      .toBeVisible();
    await expect
      .element(screen.getByRole("button", { name: "Send a new code" }))
      .toBeDisabled();
  });

  test("an expired code clears the field while the input keeps focus", async () => {
    await page.viewport(1440, 900);
    const { screen, code } = await mount_code_step(() => ({
      state: "expired",
      wait_s: 30,
    }));

    await userEvent.type(code, "482913{Enter}");

    await expect.element(screen.getByText(EXPIRED)).toBeVisible();
    await expect.element(code).toHaveValue("");
    await expect.element(code).toHaveFocus();
  });

  test("two expired answers in a row each clear the field", async () => {
    await page.viewport(1440, 900);
    const { screen, code } = await mount_code_step(() => ({
      state: "expired",
      wait_s: 30,
    }));

    await code.fill("111111");
    await screen.getByRole("button", { name: "Continue" }).click();
    await expect.element(screen.getByText(EXPIRED)).toBeVisible();
    await expect.element(code).toHaveValue("");

    await code.fill("222222");
    await expect.element(code).toHaveValue("222222");
    await screen.getByRole("button", { name: "Continue" }).click();
    await expect.element(code).toHaveValue("");
  });
});

describe("the code page's loader and what it finishes", () => {
  const at = (path: string) => new URL(`https://app.test${path}`);
  const ask = (formAction: string | undefined) =>
    shouldRevalidate({
      formAction,
      currentUrl: at("/admin/7/banking/new?finish=x"),
      defaultShouldRevalidate: true,
    } as never);

  test("does not rerun for a Set Default or a Delete it finished: no new code is mailed", () => {
    expect(ask("/admin/7/banking/30000001")).toBe(false);
    expect(ask("/admin/7/banking/30000001/delete")).toBe(false);
  });

  test("reruns for its own code form and bank submit, and for anything else", () => {
    expect(ask("/admin/7/banking/new")).toBe(true);
    expect(ask(undefined)).toBe(true);
  });
});

describe("finishing what the code step interrupted", () => {
  const sent: string[] = [];
  const mount = (loaderData: {
    step: { state: "ask"; wait_s: number; email: string } | null;
    finish?: string | null;
  }) => {
    sent.length = 0;
    const Stub = createRoutesStub([
      {
        path: "/admin/:id/banking/new",
        Component: () => <Banking loaderData={loaderData} />,
      },
      {
        path: "/admin/:id/banking/:bank_id",
        action: async ({ request }) => {
          sent.push(`${request.method} default`);
          return null;
        },
      },
      {
        path: "/admin/:id/banking/:bank_id/delete",
        action: async ({ request }) => {
          sent.push(`${request.method} delete`);
          return redirect("/admin/1/banking");
        },
      },
      { path: "/admin/:id/banking", Component: () => <p>the banking page</p> },
    ]);
    return render(<Stub initialEntries={["/admin/1/banking/new"]} />);
  };
  const asked = { state: "ask" as const, wait_s: 0, email: "m@l.org" };

  test("a Delete is sent once the code is in, and the person lands on the banking page", async () => {
    const screen = await mount({ step: null, finish: "delete:30000001" });
    await expect.element(screen.getByText("the banking page")).toBeVisible();
    expect(sent).toEqual(["DELETE delete"]);
  });

  test("a Set Default likewise, and only once", async () => {
    const screen = await mount({ step: null, finish: "default:30000001" });
    await expect.element(screen.getByText("the banking page")).toBeVisible();
    expect(sent).toEqual(["POST default"]);
  });

  test("while the code step is still showing, nothing is sent", async () => {
    const screen = await mount({ step: asked, finish: "delete:30000001" });
    await expect
      .element(screen.getByText("Enter the code we emailed you"))
      .toBeVisible();
    await new Promise((r) => setTimeout(r, 400));
    expect(sent).toEqual([]);
  });

  test("with nothing to finish, the add-account form shows as before", async () => {
    const screen = await mount({ step: null, finish: null });
    await expect
      .element(screen.getByText("Add bank account").first())
      .toBeVisible();
    expect(sent).toEqual([]);
  });
});
