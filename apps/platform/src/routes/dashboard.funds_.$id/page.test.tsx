import { clear_toasts, Toaster } from "@better-giving/ui";
import { useState } from "react";
import { createRoutesStub } from "react-router";
import { describe, expect, test, vi } from "vitest";
import { render } from "vitest-browser-react";
import { GENERIC_ERROR_MESSAGE } from "@/constants/common";
import { type ICampaignStatus, CampaignStatus, type TIntent } from "./page";

vi.mock("./api", () => ({ loader: vi.fn(), action: vi.fn() }));

import Page from "./route";

const NPO = "Riverside Food Bank";

type TData = Omit<ICampaignStatus, "pending" | "on_action">;

const campaign = (x: Partial<TData>): TData => ({
  status: "live",
  name: "Winter Meals",
  supporter_name: "Maren Osei",
  npo: { name: NPO, logo: null, ein: null, website: null },
  image: null,
  story: null,
  videos: [],
  goal: 4000,
  raised: 1880,
  donors: 23,
  ends_at: "2099-01-31T00:00:00.000Z",
  edit_to: "/dashboard/funds/c1/edit",
  public_url: "https://better.giving/org/riverside/winter-meals",
  changes: null,
  answer: null,
  ended: null,
  now: "2026-12-14T00:00:00.000Z",
  ...x,
});

const STORY = JSON.stringify([
  {
    _type: "block",
    _key: "a",
    style: "normal",
    markDefs: [],
    children: [
      { _type: "span", _key: "b", text: "Meals all winter.", marks: [] },
    ],
  },
]);

/** each status as the loader sends it */
const AS: Record<ICampaignStatus["status"], Partial<TData>> = {
  waiting: { status: "waiting", story: STORY, raised: 0, donors: 0 },
  declined: { status: "declined", story: STORY, raised: 0, donors: 0 },
  live: { status: "live" },
  changes_waiting: {
    status: "changes_waiting",
    changes: [
      { label: "Goal", from: { lines: ["$4,000"] }, to: { lines: ["$5,000"] } },
    ],
  },
  ended: {
    status: "ended",
    ended: { by: "npo", at: "2026-12-21T00:00:00.000Z", message: null },
  },
};

const open = async (x: Partial<TData>, pending: TIntent | null = null) => {
  const on_action = vi.fn<(intent: TIntent) => void>();
  const Stub = createRoutesStub([
    {
      path: "/",
      Component: () => (
        <CampaignStatus
          {...campaign(x)}
          pending={pending}
          on_action={on_action}
        />
      ),
    },
  ]);
  const screen = await render(<Stub initialEntries={["/"]} />);
  return { screen, on_action };
};

type TScreen = Awaited<ReturnType<typeof open>>["screen"];

const press = (screen: TScreen, name: string) =>
  (
    screen.getByRole("button", { name, exact: true }).element() as HTMLElement
  ).click();

const offered = (screen: TScreen) => {
  const shown = (role: "button" | "link", name: string) =>
    screen.getByRole(role, { name, exact: true }).elements().length > 0;
  return [
    shown("button", "Withdraw to edit") && "withdraw",
    shown("button", "Withdraw changes") && "withdraw changes",
    shown("link", "Edit campaign") && "edit",
    shown("link", "Edit") && "edit",
    shown("link", "View page") && "view",
    shown("button", "Copy link") && "share",
    shown("button", "End campaign") && "end",
  ].filter(Boolean);
};

describe("what a campaign's own page offers", () => {
  test.each([
    ["waiting", ["withdraw"]],
    ["declined", ["edit"]],
    ["live", ["edit", "view", "share", "end"]],
    ["changes_waiting", ["withdraw changes", "view", "share", "end"]],
    ["ended", ["view"]],
  ] as const)("%s", async (status, actions) => {
    const { screen } = await open(AS[status]);
    await expect
      .element(screen.getByRole("heading", { level: 1 }))
      .toHaveTextContent("Winter Meals");
    expect(offered(screen)).toEqual(actions);
  });

  test("the page sent for approval is shown while it waits and once declined", async () => {
    const waiting = await open(AS.waiting);
    await expect
      .element(
        waiting.screen
          .getByRole("region", { name: "Page preview" })
          .getByText("Meals all winter.")
      )
      .toBeVisible();
    const declined = await open(AS.declined);
    await expect
      .element(
        declined.screen
          .getByRole("region", { name: "The page you sent" })
          .getByText("Meals all winter.")
      )
      .toBeVisible();
  });

  test("the videos of a page that waits play in its preview", async () => {
    const { screen } = await open({
      ...AS.waiting,
      videos: ["https://youtu.be/dQw4w9WgXcQ"],
    });
    await expect
      .element(
        screen
          .getByRole("region", { name: "Page preview" })
          .getByTitle(/Winter Meals/)
      )
      .toBeInTheDocument();
  });

  test("proposed changes sit beside the live version", async () => {
    const { screen } = await open(AS.changes_waiting);
    await expect
      .element(screen.getByRole("columnheader", { name: "Your change" }))
      .toBeInTheDocument();
    await expect.element(screen.getByText("$5,000")).toBeInTheDocument();
  });

  test("time left counts down to the end date and is gone without one", async () => {
    const dated = await open({ ends_at: "2099-01-31T00:00:00.000Z" });
    await expect.element(dated.screen.getByText(/days left/)).toBeVisible();
    await dated.screen.unmount();
    const undated = await open({ ends_at: null });
    await expect.element(undated.screen.getByText("23 donors")).toBeVisible();
    expect(undated.screen.getByText(/left$/).query()).toBeNull();
  });
});

test("copying the link takes the public address and says so", async () => {
  const write = vi
    .spyOn(navigator.clipboard, "writeText")
    .mockResolvedValue(undefined);
  const { screen } = await open(AS.live);
  press(screen, "Copy link");
  await expect
    .element(screen.getByRole("button", { name: "Copied" }))
    .toBeVisible();
  await expect
    .element(screen.getByRole("status").filter({ hasText: "Copied" }))
    .toBeInTheDocument();
  expect(write).toHaveBeenCalledExactlyOnceWith(
    "https://better.giving/org/riverside/winter-meals"
  );
  write.mockRestore();
});

test("a link the browser won't copy is not called copied", async () => {
  const write = vi
    .spyOn(navigator.clipboard, "writeText")
    .mockRejectedValue(new Error("refused"));
  const { screen } = await open(AS.live);
  press(screen, "Copy link");
  await expect
    .element(screen.getByRole("button", { name: "Couldn't copy" }))
    .toBeVisible();
  await expect
    .element(screen.getByRole("status").filter({ hasText: "Couldn't copy" }))
    .toBeInTheDocument();
  write.mockRestore();
});

describe("messages from the nonprofit", () => {
  test("a declined page leads with the message, in quotes", async () => {
    const { screen } = await open({
      ...AS.declined,
      answer: { kind: "declined", message: "Please add a photo." },
    });
    await expect
      .element(
        screen
          .getByRole("region", { name: `Message from ${NPO}` })
          .getByText("“Please add a photo.”")
      )
      .toBeVisible();
    await expect
      .element(screen.getByText("Declined", { exact: true }))
      .toBeVisible();
  });

  test("a page declined without one says so itself", async () => {
    const { screen } = await open({
      ...AS.declined,
      answer: { kind: "declined", message: null },
    });
    await expect
      .element(
        screen
          .getByRole("region", { name: `${NPO} declined your page` })
          .getByText("You can edit it and send it again.")
      )
      .toBeVisible();
  });

  test.each([
    ["Not this month.", `${NPO} declined your changes“Not this month.”`],
    [null, `${NPO} declined your changes`],
  ])("declined changes, message %s", async (message, text) => {
    const { screen, on_action } = await open({
      answer: { kind: "changes_declined", message },
    });
    const notice = screen.getByRole("region", {
      name: `${NPO} declined your changes`,
    });
    // the tip on Dismiss keeps its hidden text after this
    await expect.element(notice).toMatchTextContent(`${text}Edit campaign`);
    press(screen, "Dismiss");
    expect(on_action).toHaveBeenCalledExactlyOnceWith("dismiss");
  });
});

describe("an ended campaign says who ended it and when", () => {
  test.each([
    ["npo", `${NPO} ended this campaign on Dec 21, 2026`],
    ["supporter", "You ended this campaign on Dec 21, 2026"],
    ["date", "This campaign ended on Dec 21, 2026"],
  ] as const)("%s", async (by, title) => {
    const { screen } = await open({
      ...AS.ended,
      ended: { by, at: "2026-12-21T00:00:00.000Z", message: null },
    });
    const notice = screen.getByRole("region", { name: title });
    await expect.element(notice).toHaveTextContent(title);
    expect(notice.getByRole("button").query()).toBeNull();
  });

  test("with the nonprofit's message when there is one", async () => {
    const { screen } = await open({
      ...AS.ended,
      ended: {
        by: "npo",
        at: "2026-12-21T00:00:00.000Z",
        message: "Thank you for all of this.",
      },
    });
    await expect
      .element(screen.getByText("“Thank you for all of this.”"))
      .toBeVisible();
  });
});

describe("withdrawing and ending", () => {
  test("a withdrawal needs no confirmation", async () => {
    const { screen, on_action } = await open(AS.waiting);
    press(screen, "Withdraw to edit");
    expect(on_action).toHaveBeenCalledExactlyOnceWith("withdraw");
  });

  test("ending asks first, and cancel ends nothing", async () => {
    const { screen, on_action } = await open(AS.live);
    press(screen, "End campaign");
    const dialog = screen.getByRole("dialog", { name: "End this campaign?" });
    await expect
      .element(
        dialog.getByText(
          "Winter Meals stops taking gifts and can't be reopened."
        )
      )
      .toBeVisible();
    const cancel = dialog.getByRole("button", { name: "Cancel" });
    await expect.element(cancel).toHaveFocus();
    (cancel.element() as HTMLElement).click();
    await expect.element(dialog).not.toBeInTheDocument();
    expect(on_action).not.toHaveBeenCalled();
  });

  test("confirming ends it", async () => {
    const { screen, on_action } = await open(AS.live);
    press(screen, "End campaign");
    const confirm = screen
      .getByRole("dialog")
      .getByRole("button", { name: "End campaign" });
    await expect.element(confirm).toBeVisible();
    (confirm.element() as HTMLElement).click();
    expect(on_action).toHaveBeenCalledExactlyOnceWith("end");
  });
});

test("a confirmed end is sent, and one that fails says so on the same page", async () => {
  clear_toasts();
  const posts: object[] = [];
  const Stub = createRoutesStub([
    {
      path: "/",
      HydrateFallback: () => null,
      Component: Page as any,
      loader: () => campaign(AS.live),
      action: async ({ request }) => {
        posts.push(Object.fromEntries(await request.formData()));
        return { errors: {}, failed: true };
      },
    },
  ]);
  const screen = await render(
    <Toaster>
      <Stub initialEntries={["/"]} />
    </Toaster>
  );
  await expect
    .element(screen.getByRole("button", { name: "End campaign" }))
    .toBeVisible();
  press(screen, "End campaign");
  const confirm = screen
    .getByRole("dialog")
    .getByRole("button", { name: "End campaign" });
  await expect.element(confirm).toBeVisible();
  (confirm.element() as HTMLElement).click();
  await expect.element(screen.getByText(GENERIC_ERROR_MESSAGE)).toBeVisible();
  expect(posts).toEqual([{ intent: "end" }]);
  // still open, to press again
  await expect.element(confirm).toBeEnabled();
});

test("a campaign that moved on is announced and shown as it is now", async () => {
  let set_data: (x: Partial<TData>) => void = () => {};
  const Stub = createRoutesStub([
    {
      path: "/",
      Component: function Host() {
        const [data, set] = useState<Partial<TData>>(AS.changes_waiting);
        set_data = set;
        return (
          <CampaignStatus
            {...campaign(data)}
            pending={null}
            on_action={() => set_data(AS.ended)}
          />
        );
      },
    },
  ]);
  const screen = await render(<Stub initialEntries={["/"]} />);
  const withdraw = screen.getByRole("button", { name: "Withdraw changes" });
  await expect.element(withdraw).toBeVisible();
  (withdraw.element() as HTMLElement).focus();
  (withdraw.element() as HTMLElement).click();
  const title = `${NPO} ended this campaign on Dec 21, 2026`;
  await expect
    .element(screen.getByRole("status").filter({ hasText: title }))
    .toBeInTheDocument();
  await expect.element(screen.getByRole("heading", { level: 1 })).toHaveFocus();
  expect(offered(screen)).toEqual(["view"]);
});
