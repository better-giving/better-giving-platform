import { createRoutesStub, useLocation } from "react-router";
import { afterEach, describe, expect, it, vi } from "vitest";
import { cleanup, render } from "vitest-browser-react";
import { page, userEvent } from "vitest/browser";
import { layer_ready, settle_frames } from "#/__tests__/fixtures/layer-ready";
import { reset_viewport } from "#/__tests__/fixtures/viewport";

vi.mock("$/pg/db", () => ({ db: {} }));
vi.mock("#/.server/auth", () => ({
  admin_ctx: Symbol("admin"),
  user_ctx: Symbol("user"),
  auth_mdlwr: vi.fn(),
  admin_layout_mdlwr: vi.fn(),
  account_of: vi.fn(),
}));
vi.mock("#/.server/toast", async () => {
  const { redirect } = await import("react-router");
  return {
    redirectWithSuccess: (url: string) => redirect(url),
    dataWithSuccess: (data: unknown) => data,
    dataWithError: (data: unknown) => data,
  };
});
vi.mock("$/kit/queue", () => ({ enqueue: vi.fn() }));
vi.mock("#/hooks/use-session", () => ({
  use_session: () => ({
    session: undefined,
    is_loading: false,
    revalidate: vi.fn(),
  }),
}));

import EditPage from "../admin.$id.campaigns_.$campaign_id/route";
import NewPage from "../admin.$id.campaigns_.new/route";
import ReviewPage from "../admin.$id.campaigns_.review.$campaign_id/route";
import AdminLayout from "../admin.$id/route";
import type { IListedCampaign } from "./api";
import { CampaignForm, type ICampaignFormInit } from "./form";
import ListPage from "./route";

afterEach(async () => {
  await cleanup();
});

const init: ICampaignFormInit = {
  name: "Winter",
  slug: "winter",
  campaign_type: "",
  description_pt: "A story of the drive",
  banner: "",
  logo: "",
  videos: [],
  ends_at: null,
  target: undefined,
  increments: [],
  donate_methods: ["stripe"],
  donate_frequencies: ["one-time"],
  hide_bg_tip: true,
  program_id: null,
};

function form_page(
  status: "draft" | "live" | "ended" | null,
  extra?: { gift_count?: number; locked?: boolean; folded?: boolean }
) {
  let entered = false;
  let posted: unknown;
  const Stub = createRoutesStub([
    {
      path: "/admin/:id/campaigns/edit",
      Component: () => (
        <CampaignForm
          init={init}
          programs={[
            { id: "11111111-1111-4111-8111-111111111111", title: "Meals" },
          ]}
          locked={extra?.locked ?? false}
          status={status}
          gift_count={extra?.gift_count ?? 0}
          folded={extra?.folded ?? false}
          fallback_methods={["stripe"]}
          fallback_frequencies={["one-time"]}
          settings_donation_to="/admin/7/settings?tab=donation"
          link_base="https://x.test/org/acme/"
        />
      ),
      action: async ({ request }) => {
        // before await: a click that already submitted is visible while json() is pending
        entered = true;
        posted = await request.json();
        if (
          posted &&
          typeof posted === "object" &&
          "slug" in posted &&
          (posted as { slug?: string }).slug === "winter"
        ) {
          return {
            error: "That link is already used by another campaign.",
            field: "slug",
          };
        }
        return null;
      },
    },
    {
      path: "/admin/:id/settings",
      Component: () => <h1>Donation settings</h1>,
    },
  ]);
  return {
    posted: () => posted,
    entered: () => entered,
    Stub,
  };
}

async function render_form(
  status: "draft" | "live" | "ended" | null,
  extra?: { gift_count?: number; locked?: boolean; folded?: boolean }
) {
  const built = form_page(status, extra);
  const screen = await render(
    <built.Stub initialEntries={["/admin/7/campaigns/edit"]} />
  );
  return { screen, posted: built.posted, entered: built.entered };
}

function press(locator: { element: () => Element }) {
  (locator.element() as HTMLElement).click();
}

function SearchProbe() {
  return <output data-testid="url-search">{useLocation().search}</output>;
}

/** holds each post until the test lets it finish */
function held_action(answer: () => unknown) {
  const posts: Record<string, unknown>[] = [];
  let release = () => {};
  return {
    posts,
    release: () => release(),
    action: async ({ request }: { request: Request }) => {
      posts.push(Object.fromEntries(await request.formData()));
      await new Promise<void>((done) => {
        release = done;
      });
      return answer();
    },
  };
}

const FAILED = { errors: {}, failed: true };
const PIXEL =
  "data:image/gif;base64,R0lGODlhAQABAIAAAAAAAP///yH5BAEAAAAALAAAAAABAAEAAAIBRAA7";

describe("supporter campaigns", () => {
  const listed = (x: Partial<IListedCampaign>): IListedCampaign => ({
    id: "c1",
    name: "Run for reefs",
    supporter_name: "Ana Reyes",
    image: null,
    request_id: null,
    sent_at: null,
    has_changes: false,
    ends_at: null,
    raised: 40,
    goal: null,
    public_to: "/org/acme/reefs",
    ...x,
  });

  async function render_supporters(answer: () => unknown = () => null) {
    const held = held_action(answer);
    const Stub = createRoutesStub([
      {
        path: "/admin/:id/campaigns",
        HydrateFallback: () => null,
        Component: ListPage,
        loader: () => ({
          view: "supporters" as const,
          endow: {
            id: 7,
            slug: "acme",
            name: "Acme Fund",
            image: "",
            fund_opt_in: true,
            featured_campaign_id: null,
            featured_fund_id: null,
          },
          funds: [],
          to_review: [
            listed({
              id: "c2",
              name: "Bake sale",
              request_id: "r2",
              sent_at: "2026-12-14T00:00:00.000Z",
              has_changes: true,
            }),
            listed({
              id: "c5",
              name: "Book fair",
              request_id: "r5",
              sent_at: "2026-12-14T00:00:00.000Z",
            }),
          ],
          live: [listed({}), listed({ id: "c3", name: "Swim for reefs" })],
          ended: [listed({ id: "c4", name: "Walk for reefs" })],
          waiting: 1,
          user: { role: null },
        }),
        action: held.action,
      },
    ]);
    const screen = await render(
      <Stub initialEntries={["/admin/7/campaigns?tab=supporters"]} />
    );
    return { ...held, screen };
  }

  async function open_end(answer?: () => unknown) {
    const rendered = await render_supporters(answer);
    const { screen } = rendered;
    const opener = screen.getByRole("button", {
      name: "End campaign Run for reefs",
    });
    await expect.element(opener).toBeVisible();
    // a scripted click doesn't focus what it presses, as a real one does
    (opener.element() as HTMLElement).focus();
    press(opener);
    const dialog = screen.getByRole("dialog");
    await layer_ready();
    return {
      ...rendered,
      opener,
      dialog,
      field: dialog.getByRole("textbox", {
        name: "Message to Ana Reyes (optional)",
      }),
      cancel: dialog.getByRole("button", { name: "Cancel" }),
    };
  }

  it("lists each campaign by what can be done with it, and counts what waits", async () => {
    const { screen } = await render_supporters();
    await expect
      .element(screen.getByRole("tab", { name: "Supporter campaigns 1" }))
      .toBeVisible();
    const waiting = screen.getByRole("table", { name: "To review" });
    await expect
      .element(waiting.getByRole("link", { name: "Review Bake sale" }))
      .toHaveAttribute("href", "/admin/7/campaigns/review/c2?request=r2");
    for (const name of ["Bake sale", "Run for reefs", "Swim for reefs"]) {
      await expect
        .element(screen.getByRole("button", { name: `End campaign ${name}` }))
        .toBeVisible();
    }
    // a page never approved has nothing to end, and an ended one is over
    expect(
      screen.getByRole("button", { name: /^End campaign/ }).elements()
    ).toHaveLength(3);
    await expect
      .element(
        screen
          .getByRole("table", { name: "Ended" })
          .getByRole("link", { name: "View Walk for reefs" })
      )
      .toHaveAttribute("href", "/org/acme/reefs");
  });

  it("ends the campaign its row names, with the message", async () => {
    const { screen, posts, release, dialog, field, cancel, opener } =
      await open_end();
    await expect.element(field).toHaveFocus();
    await field.fill("Thank you, Ana");
    press(dialog.getByRole("button", { name: "End campaign" }));
    const pending = dialog.getByRole("button", { name: "Ending…" });
    await expect.element(pending).toBeDisabled();
    await expect.element(cancel).toBeDisabled();
    await vi.waitFor(() => {
      expect(posts).toEqual([
        { intent: "end", campaign_id: "c1", message: "Thank you, Ana" },
      ]);
    });
    release();
    await expect.element(screen.getByRole("dialog")).not.toBeInTheDocument();
    await expect.element(opener).toHaveFocus();
  });

  it("ends a live campaign whose changes wait", async () => {
    const { screen, posts, release } = await render_supporters();
    const opener = screen.getByRole("button", {
      name: "End campaign Bake sale",
    });
    await expect.element(opener).toBeVisible();
    press(opener);
    const dialog = screen.getByRole("dialog");
    await layer_ready();
    press(dialog.getByRole("button", { name: "End campaign" }));
    await vi.waitFor(() => {
      expect(posts).toEqual([
        { intent: "end", campaign_id: "c2", message: "" },
      ]);
    });
    release();
  });

  it("keeps the typed message when ending fails", async () => {
    const { release, posts, dialog, field } = await open_end(() => FAILED);
    await field.fill("Thank you, Ana");
    press(dialog.getByRole("button", { name: "End campaign" }));
    await vi.waitFor(() => expect(posts).toHaveLength(1));
    release();
    await expect
      .element(dialog.getByRole("button", { name: "End campaign" }))
      .toBeEnabled();
    await expect.element(field).toHaveValue("Thank you, Ana");
  });

  it("closes on a press outside only while the message is empty", async () => {
    const { screen, dialog, field, opener } = await open_end();
    const press_outside = () =>
      userEvent.click(document.documentElement, { position: { x: 4, y: 4 } });
    await field.fill("Thank you");
    await settle_frames();
    await press_outside();
    await settle_frames();
    await expect.element(dialog).toBeVisible();
    await expect.element(field).toHaveValue("Thank you");

    await field.fill("");
    await settle_frames();
    await press_outside();
    await expect.element(screen.getByRole("dialog")).not.toBeInTheDocument();
    await expect.element(opener).toHaveFocus();
  });

  it("closes on Escape with a message typed, and opens empty again", async () => {
    const { screen, field, opener } = await open_end();
    await field.fill("Thank you");
    await settle_frames();
    await userEvent.keyboard("{Escape}");
    await expect.element(screen.getByRole("dialog")).not.toBeInTheDocument();
    press(opener);
    await expect.element(field).toHaveValue("");
  });
});

describe("review page", () => {
  const supporter = { name: "Ana Reyes", email: "ana@x.test" };
  const base = {
    name: "Run for reefs",
    supporter,
    sent_at: "2026-12-14T00:00:00.000Z",
    is_live: false,
    view_to: null,
    latest_to: null,
    page: {
      npo: { name: "Acme Fund", logo: null, ein: null, website: null },
      image: null,
      story: JSON.stringify(
        Array.from({ length: 30 }, (_, i) => ({
          _type: "block",
          _key: `b${i}`,
          style: "normal",
          markDefs: [],
          children: [
            { _type: "span", _key: `s${i}`, text: `Line ${i}`, marks: [] },
          ],
        }))
      ),
      videos: [] as string[],
      goal: null,
      ends_at: null as string | null,
      increments: [] as { value: string; label: string }[],
      address: "x.test/org/acme/run-for-reefs",
    },
    changes: null,
    request: {
      id: "r1",
      kind: "campaign" as const,
      statement: "Approving puts this page live.",
    },
    notice: null,
  };

  async function render_review(
    data: unknown,
    answer: () => unknown = () => null
  ) {
    const held = held_action(answer);
    const Stub = createRoutesStub([
      {
        path: "/admin/:id/campaigns/review/:campaign_id",
        HydrateFallback: () => null,
        Component: ReviewPage,
        loader: () => data,
        action: held.action,
      },
    ]);
    const screen = await render(
      <Stub initialEntries={["/admin/7/campaigns/review/c1?request=r1"]} />
    );
    await expect
      .element(screen.getByRole("heading", { level: 1 }))
      .toBeVisible();
    return { ...held, screen };
  }

  it("holds both buttons while approving, and says why it couldn't", async () => {
    const problem = "Another campaign already uses this campaign link.";
    const { screen, posts, release } = await render_review(base, () => ({
      problem,
    }));
    // a screen reader hears only a line that was there before its text
    const status = screen.getByRole("status").filter({ hasNotText: /./ });
    await expect.poll(() => status.elements().length).toBe(2);
    press(screen.getByRole("button", { name: "Approve" }));
    await expect
      .element(screen.getByRole("button", { name: "Approving…" }))
      .toBeDisabled();
    await expect
      .element(screen.getByRole("button", { name: "Decline" }))
      .toBeDisabled();
    await vi.waitFor(() => {
      expect(posts).toEqual([
        { intent: "approve", request_id: "r1", message: "" },
      ]);
    });
    release();
    await expect.element(screen.getByText(problem)).toBeVisible();
    expect(status.elements()).toHaveLength(1);
    await expect
      .element(screen.getByRole("button", { name: "Approve" }))
      .toBeEnabled();
  });

  it("declines with the message, and keeps it when that fails", async () => {
    const { screen, posts, release } = await render_review(base, () => FAILED);
    press(screen.getByRole("button", { name: "Decline" }));
    const dialog = screen.getByRole("dialog");
    const field = dialog.getByRole("textbox");
    await expect.element(field).toHaveFocus();
    await field.fill("Please add a photo");
    press(dialog.getByRole("button", { name: "Decline" }));
    await vi.waitFor(() => {
      expect(posts).toEqual([
        { intent: "decline", request_id: "r1", message: "Please add a photo" },
      ]);
    });
    release();
    await expect
      .element(dialog.getByRole("button", { name: "Decline" }))
      .toBeEnabled();
    await expect.element(field).toHaveValue("Please add a photo");
  });

  it("shows a new page with its links and videos, and what it doesn't show beside it", async () => {
    const { screen } = await render_review({
      ...base,
      page: {
        ...base.page,
        image: PIXEL,
        story: JSON.stringify([
          {
            _type: "block",
            _key: "b",
            style: "normal",
            markDefs: [{ _type: "link", _key: "l", href: "https://reef.org/" }],
            children: [
              { _type: "span", _key: "s", text: "our partner", marks: ["l"] },
            ],
          },
        ]),
        videos: ["https://youtu.be/dQw4w9WgXcQ"],
        ends_at: "2099-01-31T00:00:00.000Z",
        increments: [{ value: "20", label: "One coral" }],
      },
    });
    const preview = screen.getByRole("region", { name: "Page preview" });
    const link = preview.getByRole("link", { name: "our partner" });
    await expect.element(link).toHaveAttribute("href", "https://reef.org/");
    await expect.element(link).toHaveAttribute("target", "_blank");
    await expect
      .element(link)
      .toHaveAttribute("rel", expect.stringContaining("noopener"));
    await expect
      .element(preview.getByTitle(/Run for reefs/))
      .toBeInTheDocument();
    await expect
      .element(preview.getByRole("img", { name: "Run for reefs" }))
      .toBeInTheDocument();
    await expect.element(screen.getByText("Jan 31, 2099")).toBeVisible();
    await expect.element(screen.getByText("$20")).toBeVisible();
    await expect.element(screen.getByText("One coral")).toBeVisible();
    await expect
      .element(screen.getByText("x.test/org/acme/run-for-reefs"))
      .toBeVisible();
  });

  it("shows changes in their own columns, marked, and approves them", async () => {
    const { screen, posts, release } = await render_review({
      ...base,
      is_live: true,
      page: null,
      changes: [
        {
          label: "Photo",
          from: { photo: PIXEL },
          to: { photo: PIXEL },
        },
        {
          label: "Goal",
          from: { lines: ["$4,000"] },
          to: { lines: ["$5,000"] },
        },
        {
          label: "Story",
          from: { lines: ["We plant coral."] },
          to: { lines: ["We plant seagrass."] },
        },
      ],
      request: { ...base.request, kind: "changes" },
    });
    const table = screen.getByRole("table");
    expect(
      table
        .getByRole("columnheader")
        .elements()
        .map((x) => x.textContent)
    ).toEqual(["Field", "Live now", "Proposed"]);
    // [live now, proposed], as read aloud
    const cells = (label: string) =>
      [
        ...(table
          .getByRole("rowheader", { name: label })
          .element()
          .closest("tr")
          ?.querySelectorAll("td") ?? []),
      ].map((x) => x.querySelector("p")?.textContent);
    expect(cells("Goal")).toEqual([
      "removed: $4,000 end removed",
      "added: $5,000 end added",
    ]);
    expect(cells("Story")).toEqual([
      "We plant removed: coral. end removed",
      "We plant added: seagrass. end added",
    ]);
    expect(
      table
        .getByRole("img")
        .elements()
        .map((x) => x.getAttribute("alt"))
    ).toEqual(["Current photo", "Proposed photo"]);

    press(screen.getByRole("button", { name: "Approve changes" }));
    await vi.waitFor(() => {
      expect(posts).toEqual([
        { intent: "approve", request_id: "r1", message: "" },
      ]);
    });
    release();
  });

  it("shows staff the page and who can answer it, with nothing to press", async () => {
    const notice = "Only an admin of Acme Fund can answer this.";
    const { screen } = await render_review({ ...base, request: null, notice });
    await expect.element(screen.getByText(notice)).toBeVisible();
    await expect
      .element(screen.getByRole("region", { name: "Page preview" }))
      .toBeVisible();
    expect(screen.getByRole("button").elements()).toHaveLength(0);
  });

  it("keeps Campaigns marked in the sidebar", async () => {
    await page.viewport(1440, 900);
    try {
      const Stub = createRoutesStub([
        {
          path: "/admin/:id",
          HydrateFallback: () => null,
          Component: AdminLayout as any,
          loader: () => ({
            account: { name: "Ines" },
            rail: false,
            waiting: 1,
            endow: { name: "Acme Fund" },
          }),
          children: [
            {
              path: "campaigns/review/:campaign_id",
              HydrateFallback: () => null,
              Component: ReviewPage,
              loader: () => base,
            },
          ],
        },
      ]);
      const screen = await render(
        <Stub initialEntries={["/admin/7/campaigns/review/c1"]} />
      );
      await expect
        .element(
          screen
            .getByRole("navigation")
            .getByRole("link", { name: /^Campaigns/ })
        )
        .toHaveAttribute("aria-current", "true");
    } finally {
      await reset_viewport();
    }
  });

  it("offers no answer to a request that no longer waits", async () => {
    const { screen } = await render_review({
      ...base,
      page: null,
      request: null,
      notice: "Ana Reyes withdrew this request.",
      latest_to: "/admin/7/campaigns/review/c1?request=r2",
    });
    await expect
      .element(screen.getByText("Ana Reyes withdrew this request."))
      .toBeVisible();
    await expect
      .element(screen.getByRole("link", { name: "See the latest request" }))
      .toHaveAttribute("href", "/admin/7/campaigns/review/c1?request=r2");
    expect(screen.getByRole("button").elements()).toHaveLength(0);
  });

  it("keeps the buttons on a phone's screen without covering the last line", async () => {
    await page.viewport(375, 700);
    try {
      const { screen } = await render_review(base);
      const approve = screen.getByRole("button", { name: "Approve" });
      expect(approve.element().getBoundingClientRect().bottom).toBeLessThan(
        701
      );
      window.scrollTo(0, document.documentElement.scrollHeight);
      await settle_frames();
      const preview = screen.getByRole("region", { name: "Page preview" });
      expect(
        preview.element().getBoundingClientRect().bottom
      ).toBeLessThanOrEqual(
        screen
          .getByText(base.request.statement)
          .element()
          .getBoundingClientRect().top
      );
    } finally {
      await reset_viewport();
    }
  });
});

describe("campaign list", () => {
  const endow = {
    id: 7,
    slug: "acme",
    name: "Acme Fund",
    image: "",
    contributions_total: 90,
    target: undefined,
  };

  function row_of(screen: { getByText: typeof page.getByText }, name: string) {
    return page.elementLocator(
      (
        screen.getByText(name, { exact: true }).element() as HTMLElement
      ).closest("li") as HTMLElement
    );
  }

  async function render_list(
    campaigns: unknown[],
    search = "",
    org_funds: unknown[] = []
  ) {
    const Stub = createRoutesStub([
      {
        path: "/admin/:id/campaigns",
        HydrateFallback: () => null,
        Component: (props) => (
          <>
            <ListPage {...props} />
            <SearchProbe />
          </>
        ),
        loader: ({ request }) => {
          const tab = new URL(request.url).searchParams.get("tab");
          if (tab === "supporters") {
            return {
              view: "supporters" as const,
              endow,
              funds: [],
              to_review: [],
              live: [],
              ended: [],
              waiting: 0,
              user: { role: null },
            };
          }
          return {
            view: "campaigns" as const,
            waiting: 0,
            endow,
            campaigns,
            org_funds,
          };
        },
      },
    ]);
    return render(<Stub initialEntries={[`/admin/7/campaigns${search}`]} />);
  }

  it("shows the empty state, no profile row, when there are no campaigns", async () => {
    const screen = await render_list([]);
    await expect
      .element(screen.getByRole("heading", { level: 1, name: "Campaigns" }))
      .toBeVisible();
    // one create action: the empty state's, not a second one in the header
    expect(
      screen.getByRole("link", { name: "New campaign" }).query()
    ).toBeNull();
    expect(
      screen
        .getByRole("tab")
        .elements()
        .map((el) => el.textContent)
    ).toEqual(["Your campaigns", "Supporter campaigns"]);
    await expect
      .element(screen.getByRole("tab", { name: "Your campaigns", exact: true }))
      .toHaveAttribute("aria-selected", "true");
    await expect.element(screen.getByText("No campaigns yet")).toBeVisible();
    expect(
      (
        screen
          .getByRole("link", { name: "Create campaign" })
          .element() as HTMLAnchorElement
      ).getAttribute("href")
    ).toBe("/admin/7/campaigns/new");
    expect(screen.getByRole("listitem").elements()).toHaveLength(0);
    expect(screen.getByText("Acme Fund", { exact: true }).query()).toBeNull();
    expect(screen.getByText("Profile", { exact: true }).query()).toBeNull();
    expect(
      screen.getByRole("heading", { name: "Supporter campaigns" }).query()
    ).toBeNull();
  });

  it("opens supporter campaigns on the other tab and treats an unknown tab as yours", async () => {
    const screen = await render_list([], "?tab=nope");
    await expect
      .element(screen.getByRole("tab", { name: "Your campaigns", exact: true }))
      .toHaveAttribute("aria-selected", "true");
    await expect
      .element(screen.getByText("No campaigns yet", { exact: true }))
      .toBeVisible();
    expect(
      screen.getByRole("heading", { name: "Supporter campaigns" }).query()
    ).toBeNull();

    await screen
      .getByRole("tab", { name: "Supporter campaigns", exact: true })
      .click();
    await expect
      .element(
        screen.getByRole("tab", { name: "Supporter campaigns", exact: true })
      )
      .toHaveAttribute("aria-selected", "true");
    await vi.waitFor(() => {
      expect(screen.getByTestId("url-search").element().textContent).toBe(
        "?tab=supporters"
      );
    });
    await expect
      .element(screen.getByText("No supporter campaigns yet", { exact: true }))
      .toBeVisible();
    expect(
      screen.getByText("No campaigns yet", { exact: true }).query()
    ).toBeNull();
    expect(
      screen.getByRole("link", { name: "New campaign" }).query()
    ).toBeNull();
    await expect
      .element(screen.getByRole("heading", { level: 1, name: "Campaigns" }))
      .toBeVisible();

    await screen
      .getByRole("tab", { name: "Your campaigns", exact: true })
      .click();
    await vi.waitFor(() => {
      expect(screen.getByTestId("url-search").element().textContent).toBe("");
    });
    await expect
      .element(screen.getByText("No campaigns yet", { exact: true }))
      .toBeVisible();
  });

  it("shows raised against a fixed goal and only raised without one", async () => {
    const screen = await render_list([
      {
        id: "c-goal",
        name: "Winter",
        slug: "winter",
        status: "live",
        status_label: "live",
        raised: 250,
        target: "1000",
        hero: "https://example.com/winter.png",
        ends_at: null,
      },
      {
        id: "c-smart",
        name: "Spring",
        slug: "spring",
        status: "live",
        status_label: "live",
        raised: 40,
        target: "smart",
        hero: null,
        ends_at: null,
      },
    ]);
    const winter = row_of(screen, "Winter");
    await expect.element(winter.getByRole("progressbar")).toBeVisible();
    await expect
      .element(winter.getByText("$250", { exact: true }))
      .toBeVisible();
    await expect
      .element(winter.getByText("$1,000", { exact: true }))
      .toBeVisible();
    await expect
      .element(winter.getByText("Goal", { exact: true }))
      .toBeVisible();

    const spring = row_of(screen, "Spring");
    await expect
      .element(spring.getByText("$40 Raised", { exact: true }))
      .toBeVisible();
    expect(spring.getByRole("progressbar").query()).toBeNull();
    expect(spring.getByText("Goal", { exact: true }).query()).toBeNull();
  });

  it("lists campaigns, without the profile, on Your campaigns", async () => {
    const screen = await render_list([
      {
        id: "c-live",
        name: "Winter",
        slug: "winter",
        status: "live",
        status_label: "ended",
        raised: 12,
        ends_at: "2020-01-02T00:00:00.000Z",
      },
      {
        id: "c-draft",
        name: "Spring",
        slug: "spring",
        status: "draft",
        status_label: "draft",
        raised: 1,
        ends_at: null,
      },
    ]);

    expect(screen.getByText("No campaigns yet").query()).toBeNull();
    expect(
      (
        screen
          .getByRole("link", { name: "New campaign" })
          .element() as HTMLAnchorElement
      ).getAttribute("href")
    ).toBe("/admin/7/campaigns/new");
    await expect
      .element(screen.getByRole("tab", { name: "Your campaigns", exact: true }))
      .toHaveAttribute("aria-selected", "true");

    const winter_name = screen.getByText("Winter", { exact: true });
    expect((winter_name.element() as HTMLElement).tagName).toBe("P");
    expect((winter_name.element() as HTMLElement).className).toContain(
      "font-semibold"
    );
    expect(
      screen.getByRole("link", { name: "Winter", exact: true }).query()
    ).toBeNull();
    const winter_row = (winter_name.element() as HTMLElement).closest("li");
    expect(
      (
        page
          .elementLocator(winter_row as HTMLElement)
          .getByRole("link", { name: "Edit Winter", exact: true })
          .element() as HTMLAnchorElement
      ).pathname
    ).toBe("/admin/7/campaigns/c-live");
    const winter = page.elementLocator(winter_row as HTMLElement);
    await expect
      .element(winter.getByText("Ended", { exact: true }))
      .toBeVisible();
    await expect
      .element(winter.getByText("$12 Raised", { exact: true }))
      .toBeVisible();
    await expect
      .element(winter.getByText("Ended Jan 2, 2020", { exact: true }))
      .toBeVisible();
    const winter_view = page
      .elementLocator(winter_row as HTMLElement)
      .getByRole("link", { name: "View Winter", exact: true });
    expect((winter_view.element() as HTMLAnchorElement).textContent).toBe(
      "View"
    );
    expect(
      (winter_view.element() as HTMLAnchorElement).getAttribute("href")
    ).toBe("/org/acme/winter");
    expect(
      (winter_view.element() as HTMLAnchorElement).getAttribute("target")
    ).toBe("_blank");
    expect(
      (winter_view.element() as HTMLAnchorElement).getAttribute("rel")
    ).toBe("noopener noreferrer");
    expect(
      screen.getByRole("link", { name: "/org/acme/spring" }).query()
    ).toBeNull();
    expect(
      screen.getByRole("link", { name: "Spring", exact: true }).query()
    ).toBeNull();
    const spring_row = (
      screen.getByText("Spring", { exact: true }).element() as HTMLElement
    ).closest("li");
    expect(
      (
        page
          .elementLocator(spring_row as HTMLElement)
          .getByRole("link", { name: "Edit Spring", exact: true })
          .element() as HTMLAnchorElement
      ).pathname
    ).toBe("/admin/7/campaigns/c-draft");

    const spring = page.elementLocator(spring_row as HTMLElement);
    await expect
      .element(spring.getByText("Draft", { exact: true }))
      .toBeVisible();
    await expect
      .element(spring.getByText("$1 Raised", { exact: true }))
      .toBeVisible();
    await expect
      .element(spring.getByText("No end date", { exact: true }))
      .toBeVisible();
    expect(
      page
        .elementLocator(spring_row as HTMLElement)
        .getByRole("link", { name: "View Spring", exact: true })
        .query()
    ).toBeNull();

    const items = screen.getByRole("listitem").elements();
    expect(items.map((el) => el.querySelector("p")?.textContent)).toEqual([
      "Winter",
      "Spring",
    ]);
  });

  it("lists an unfolded org fund as its own row on Your campaigns", async () => {
    const screen = await render_list(
      [
        {
          id: "c-live",
          name: "Winter",
          slug: "winter",
          status: "live",
          status_label: "live",
          raised: 12,
          ends_at: null,
        },
      ],
      "",
      [
        {
          id: "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa",
          name: "Legacy drive",
          active: true,
          published: true,
          donation_total_usd: 55,
          expiration: 0,
          banner: undefined,
          target: undefined,
        },
      ]
    );

    expect(screen.getByText("No campaigns yet").query()).toBeNull();
    const items = screen.getByRole("listitem").elements();
    expect(items.map((el) => el.querySelector("p")?.textContent)).toEqual([
      "Winter",
      "Legacy drive",
    ]);
    const fund_row = (
      screen.getByText("Legacy drive", { exact: true }).element() as HTMLElement
    ).closest("li");
    // an active published fund keeps its own campaign editor + public view
    expect(
      (
        page
          .elementLocator(fund_row as HTMLElement)
          .getByRole("link", { name: "Edit Legacy drive", exact: true })
          .element() as HTMLAnchorElement
      ).getAttribute("href")
    ).toBe("/campaigns/aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa/edit");
  });
});

describe("campaign form", () => {
  it("asks before delete and end, and does not submit until the confirm", async () => {
    const { screen, posted, entered } = await render_form("live", {
      gift_count: 0,
    });
    await screen.getByRole("button", { name: "Delete" }).click();
    await expect
      .element(screen.getByRole("heading", { name: "Delete this campaign?" }))
      .toBeVisible();
    expect(entered()).toBe(false);
    await expect
      .element(
        screen.getByText("The page and its links and QR code stop working.")
      )
      .toBeVisible();
    await expect
      .element(screen.getByRole("button", { name: "Cancel" }))
      .toHaveFocus();
    expect(posted()).toBeUndefined();
    await screen.getByRole("button", { name: "Cancel" }).click();
    await expect
      .element(screen.getByRole("heading", { name: "Delete this campaign?" }))
      .not.toBeInTheDocument();
    expect(posted()).toBeUndefined();

    await screen.getByRole("button", { name: "End" }).click();
    await expect
      .element(screen.getByText("Donations stop for good."))
      .toBeVisible();
    expect(entered()).toBe(false);
    const dialog = screen.getByRole("dialog").element();
    press(page.elementLocator(dialog).getByRole("button", { name: "End" }));
    await vi.waitFor(() => {
      expect(entered()).toBe(true);
    });
    await vi_posted(posted, "end");
  });

  it("asks before the first publish and saves a live campaign without publishing", async () => {
    const draft = await render_form("draft");
    await expect
      .element(draft.screen.getByRole("button", { name: "Delete" }))
      .toBeVisible();
    expect(
      draft.screen
        .getByRole("button", { name: "Save changes", exact: true })
        .query()
    ).toBeNull();
    expect(
      draft.screen.getByRole("button", { name: "End", exact: true }).query()
    ).toBeNull();
    const address = draft.screen.getByLabelText(/campaign link/i);
    await address.fill("winter-drive");
    expect(draft.screen.getByText(/Letters, numbers/).query()).toBeNull();
    await draft.screen.getByRole("button", { name: "Publish" }).click();
    await expect
      .element(
        draft.screen.getByText(
          "Donors will find this campaign at https://x.test/org/acme/winter-drive. The link can't change after you publish."
        )
      )
      .toBeVisible();
    expect(draft.posted()).toBeUndefined();
    const dialog = draft.screen.getByRole("dialog").element();
    press(page.elementLocator(dialog).getByRole("button", { name: "Publish" }));
    await vi_posted(draft.posted, "publish");

    const { cleanup } = await import("vitest-browser-react");
    await cleanup();
    const live = await render_form("live", { gift_count: 3, locked: true });
    expect(
      live.screen.getByRole("button", { name: "Publish", exact: true }).query()
    ).toBeNull();
    expect(
      live.screen.getByRole("button", { name: "Delete", exact: true }).query()
    ).toBeNull();
    expect(
      live.screen.getByRole("button", { name: "Save", exact: true }).query()
    ).toBeNull();
    await expect
      .element(live.screen.getByLabelText(/campaign link/i))
      .toBeDisabled();
    expect(live.screen.getByText(/fixed because/).query()).toBeNull();
    expect(
      live.screen.getByText("The link can't change after you publish.").query()
    ).toBeNull();
    await live.screen.getByRole("button", { name: "Save changes" }).click();
    await vi_posted(live.posted, "save");
  });

  it("does not confirm publish when the address is empty", async () => {
    const { screen, posted } = await render_form("draft");
    const address = screen.getByLabelText(/campaign link/i);
    await address.clear();
    await screen.getByRole("button", { name: "Publish" }).click();
    expect(screen.getByRole("dialog").query()).toBeNull();
    await expect
      .element(
        screen.getByText(
          "Enter the end of the link. Use letters, numbers, and - . _ ~."
        )
      )
      .toBeVisible();
    expect(posted()).toBeUndefined();
  });

  it("leaves an ended campaign without save or publish", async () => {
    const { screen } = await render_form("ended", { gift_count: 0 });
    expect(
      screen.getByRole("button", { name: "Save", exact: true }).query()
    ).toBeNull();
    expect(
      screen.getByRole("button", { name: "Save changes", exact: true }).query()
    ).toBeNull();
    expect(
      screen.getByRole("button", { name: "Publish", exact: true }).query()
    ).toBeNull();
    expect(
      screen.getByRole("button", { name: "End", exact: true }).query()
    ).toBeNull();
    await expect
      .element(screen.getByRole("button", { name: "Delete" }))
      .toBeVisible();
  });

  it("hides Delete for a campaign folded from a legacy fund", async () => {
    const { screen } = await render_form("draft", { folded: true });
    expect(
      screen.getByRole("button", { name: "Delete", exact: true }).query()
    ).toBeNull();
  });

  it("shows a server refusal on the address and moves focus there", async () => {
    const { screen } = await render_form("draft");
    await screen.getByRole("button", { name: "Save" }).click();
    const refusal = "That link is already used by another campaign.";
    await expect.element(screen.getByRole("alert")).toHaveTextContent(refusal);
    const address = screen.getByLabelText(/campaign link/i);
    await expect.element(address).toHaveAttribute("aria-invalid", "true");
    const error_id = address.element().getAttribute("aria-errormessage");
    await expect
      .element(
        page.elementLocator(
          document.getElementById(error_id ?? "") as HTMLElement
        )
      )
      .toHaveTextContent(refusal);
    await expect.element(address).toHaveFocus();
  });

  it("links the tip note to donation settings and offers no type and no program", async () => {
    const { screen } = await render_form("draft");
    const tip = screen.getByRole("link", { name: "Settings › Donation" });
    expect((tip.element() as HTMLAnchorElement).getAttribute("href")).toBe(
      "/admin/7/settings?tab=donation"
    );
    expect(
      (
        screen
          .getByRole("checkbox", { name: /hide the better giving tip/i })
          .element() as HTMLInputElement
      ).disabled
    ).toBe(true);

    await screen.getByRole("combobox", { name: "Type" }).click();
    await expect
      .element(screen.getByRole("option", { name: "No type" }))
      .toBeVisible();
    await screen.getByRole("option", { name: "Year-end" }).click();
    await expect
      .element(screen.getByRole("combobox", { name: "Type" }))
      .toHaveTextContent("Year-end");

    await screen.getByRole("combobox", { name: "Program" }).click();
    await expect
      .element(screen.getByRole("option", { name: "No program" }))
      .toBeVisible();
    await screen.getByRole("option", { name: "Meals" }).click();
    await expect
      .element(screen.getByRole("combobox", { name: "Program" }))
      .toHaveValue("Meals");
  });
});

async function vi_posted(posted: () => unknown, op: string) {
  await vi.waitFor(() => {
    expect(posted()).toMatchObject({ op });
  });
}

describe("campaign pages", () => {
  it("does not scroll horizontally at 375px on the new campaign page", async () => {
    const { page: browser_page } = await import("vitest/browser");
    await browser_page.viewport(375, 667);
    const Stub = createRoutesStub([
      {
        path: "/admin/:id/campaigns/new",
        Component: NewPage,
        loader: () => ({
          endow: {
            id: 7,
            slug: "acme",
            donate_methods: ["stripe", "paypal"],
            donate_frequencies: ["one-time", "monthly"],
            hide_bg_tip: false,
          },
          programs: [
            { id: "11111111-1111-4111-8111-111111111111", title: "Meals" },
          ],
          profile_to: "/admin/7/organization",
          origin: "https://x.test",
        }),
      },
    ]);
    const screen = await render(
      <Stub initialEntries={["/admin/7/campaigns/new"]} />
    );
    await expect
      .element(screen.getByRole("heading", { name: "New campaign" }))
      .toBeVisible();
    await vi.waitFor(() => {
      expect(
        screen.container.querySelector('[contenteditable="true"]')
      ).not.toBeNull();
    });
    await vi.waitFor(() => {
      const doc = document.documentElement;
      expect(doc.scrollWidth).toBeLessThanOrEqual(doc.clientWidth);
    });
    await browser_page.viewport(1280, 900);
  });

  it("crumbs the new page back to the list", async () => {
    const Stub = createRoutesStub([
      {
        path: "/admin/:id/campaigns/new",
        Component: NewPage,
        loader: () => ({
          endow: {
            id: 7,
            slug: "acme",
            donate_methods: ["stripe"],
            donate_frequencies: ["one-time"],
            hide_bg_tip: false,
          },
          programs: [],
          profile_to: "/admin/7/organization",
          origin: "https://x.test",
        }),
      },
    ]);
    const screen = await render(
      <Stub initialEntries={["/admin/7/campaigns/new"]} />
    );
    await expect
      .element(screen.getByRole("heading", { name: "New campaign" }))
      .toBeVisible();
    const crumb = screen.getByRole("link", { name: "Campaigns" });
    expect((crumb.element() as HTMLAnchorElement).pathname).toBe(
      "/admin/7/campaigns"
    );
    expect((crumb.element() as HTMLElement).className).not.toContain(
      "pointer-events-none"
    );
  });

  it("names the edit page and links a published address", async () => {
    const screen = await render(edit_stub(true));
    await expect
      .element(screen.getByRole("heading", { name: "Winter", exact: true }))
      .toBeVisible();
    expect(
      screen.getByRole("link", { name: "Winter", exact: true }).query()
    ).toBeNull();
    // the same pill the list rows wear
    const live = screen.getByText("Live", { exact: true });
    await expect.element(live).toBeVisible();
    const probe = document.createElement("span");
    probe.style.backgroundColor = "var(--success-subtle)";
    document.body.append(probe);
    expect(getComputedStyle(live.element()).backgroundColor).toBe(
      getComputedStyle(probe).backgroundColor
    );
    probe.remove();
    const crumb = screen.getByRole("link", { name: "Campaigns" });
    expect((crumb.element() as HTMLElement).className).not.toContain(
      "pointer-events-none"
    );
    // the qr card links the same url; this is the link field's
    const form = page.elementLocator(
      screen.container.querySelector("form") as HTMLElement
    );
    const url = form.getByRole("link", {
      name: "https://x.test/org/acme/winter",
    });
    expect((url.element() as HTMLAnchorElement).getAttribute("target")).toBe(
      "_blank"
    );
    expect((url.element() as HTMLAnchorElement).getAttribute("rel")).toBe(
      "noopener noreferrer"
    );
  });

  it("counts the stored story on load", async () => {
    const story = JSON.stringify([
      {
        _type: "block",
        _key: "b1",
        style: "normal",
        markDefs: [],
        children: [
          { _type: "span", _key: "s1", text: "Twelve chars", marks: [] },
        ],
      },
    ]);
    const screen = await render(edit_stub(true, story));
    await expect
      .element(screen.getByText("chars : 12 /8000", { exact: true }))
      .toBeVisible();
  });

  it("keeps a draft address as text", async () => {
    const screen = await render(edit_stub(false));
    await expect
      .element(screen.getByText("Draft", { exact: true }))
      .toBeVisible();
    const url = "https://x.test/org/acme/winter";
    const form = page.elementLocator(
      screen.container.querySelector("form") as HTMLElement
    );
    expect(form.getByRole("link", { name: url }).query()).toBeNull();
    await expect
      .element(form.getByText(`Donors will find this campaign at ${url}`))
      .toBeVisible();
  });
});

function edit_stub(
  published: boolean,
  description_pt = "A story of the drive"
) {
  const Stub = createRoutesStub([
    {
      path: "/admin/:id/campaigns/:campaign_id",
      Component: EditPage,
      loader: () => ({
        endow: {
          id: 7,
          slug: "acme",
          hide_bg_tip: false,
          donate_methods: ["stripe"],
          donate_frequencies: ["one-time"],
          logo: null,
        },
        campaign: {
          id: "c1",
          name: "Winter",
          slug: "winter",
          campaign_type: null,
          description_pt,
          banner: null,
          logo: null,
          videos: [],
          ends_at: null,
          target: undefined,
          increments: [],
          donate_methods: ["stripe"],
          donate_frequencies: ["one-time"],
          program_id: null,
          status: published ? "live" : "draft",
          published_at: published ? "2026-01-01T00:00:00.000Z" : null,
          mark: null,
        },
        programs: [],
        gift_count: 0,
        campaign_url: "https://x.test/org/acme/winter",
        origin: "https://x.test",
        shown_status: published ? "live" : "draft",
      }),
    },
  ]);
  return <Stub initialEntries={["/admin/7/campaigns/c1"]} />;
}
