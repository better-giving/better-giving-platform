import { eq } from "drizzle-orm";
import type { ReactElement } from "react";
import { render } from "react-email";
import {
  afterAll,
  beforeAll,
  beforeEach,
  describe,
  expect,
  test,
  vi,
} from "vitest";
import type { ISupporterPage } from "@/campaign";
import type { IMsg } from "@/queue";
import { seed_npo, seed_user } from "$/__tests__/fixtures/funds";
import { user } from "$/pg/schema/auth";
import {
  campaign_approvals,
  campaign_members,
  campaigns,
  supporter_campaigns,
} from "$/pg/schema/campaign";
import { dists } from "$/pg/schema/dist";
import { donation_donors, donations } from "$/pg/schema/donation";
import { npos } from "$/pg/schema/npo";
import { user_npo_memberships } from "$/pg/schema/user";
import type { TestDb } from "$/pg/test-utils/pglite";

const test_db = vi.hoisted(() => ({ current: null as TestDb | null }));

vi.mock("$/pg/db", () => ({
  db: new Proxy(
    {},
    {
      get(_, prop) {
        const real = test_db.current?.db;
        if (!real) throw new Error("test_db not initialized");
        return (real as any)[prop];
      },
    }
  ),
}));

vi.mock("$/env", () => ({ base_url: "https://better.giving" }));

// the queue, mail and error reporting are the fakes: every read and write runs
// against real postgres
const queue = vi.hoisted(() => ({
  now: [] as IMsg[],
  later: [] as IMsg[],
  keys: new Set<string>(),
  refuses: (_: IMsg): boolean => false,
}));
vi.mock("$/kit/queue", () => {
  const put = (to: "now" | "later") =>
    vi.fn(async (...msgs: IMsg[]) => {
      for (const m of msgs) {
        if (queue.keys.has(m.dedupe)) continue;
        if (queue.refuses(m)) throw new Error("queue down");
        queue.keys.add(m.dedupe);
        queue[to].push(m);
      }
    });
  return { enqueue: put("now"), schedule: put("later") };
});

interface IMail {
  node: ReactElement;
  to: string[];
  subject: string;
}
const send_email_or_throw = vi.hoisted(() =>
  vi.fn(async (_: IMail) => ({ id: "email-1", response: "250 ok" }))
);
vi.mock("$/email", () => ({ send_email_or_throw }));

const report_error = vi.hoisted(() => vi.fn());
vi.mock("@/errors/report", () => ({ report_error }));

import {
  sc_approve,
  sc_create,
  sc_decline,
  sc_end_by_npo,
  sc_end_by_supporter,
  sc_send,
  sc_withdraw,
} from "$/pg/queries/supporter-campaign";
import { create_test_db } from "$/pg/test-utils/pglite";
import {
  notify_approved,
  notify_declined,
  notify_ended,
  notify_requested,
} from "$/supporter-campaign-notices";
import {
  handle_supporter_campaign_notice,
  handle_supporter_campaign_reminder,
} from "./handle-supporter-campaign";

const db = () => test_db.current!.db;

const STORY = JSON.stringify([
  {
    _type: "block",
    _key: "a",
    style: "normal",
    markDefs: [],
    children: [{ _type: "span", _key: "b", text: "Hot food", marks: [] }],
  },
]);

const page = (over: Partial<ISupporterPage> = {}): ISupporterPage => ({
  name: "Winter Meals",
  slug: "winter-meals",
  story: STORY,
  story_text: "Hot food",
  videos: [],
  banner: "https://img.co/hero.png",
  target_number: 4000,
  target_smart: null,
  ends_at: "2099-01-31T23:59:59.999Z",
  increments: [{ value: "20", label: "One full box" }],
  ...over,
});

const PUBLIC_PAGE = "https://better.giving/org/riverside/winter-meals";

let npo: number;
let maren: string;
let ines: string;

const review_url = (id: string, request_id: string) =>
  `https://better.giving/admin/${npo}/campaigns/review/${id}?request=${request_id}`;
const status_url = (id: string) =>
  `https://better.giving/dashboard/funds/${id}`;

async function send(id: string, p: ISupporterPage) {
  const sent = await sc_send(maren, id, p);
  if (typeof sent === "string") throw new Error(sent);
  return { campaign_id: id, request_id: sent.request_id };
}

/** a page waiting for its first answer */
async function waiting(over: Partial<ISupporterPage> = {}) {
  const p = page(over);
  return send(
    await sc_create({ npo_id: npo, supporter_id: maren, page: p }),
    p
  );
}

interface IRequest {
  campaign_id: string;
  request_id: string;
}

const approve = ({ campaign_id, request_id }: IRequest) =>
  sc_approve({
    npo_id: npo,
    id: campaign_id,
    request_id,
    admin: { id: ines, name: "Ines Calder" },
    statement: "Approving puts this page live.",
  });

const decline = ({ campaign_id, request_id }: IRequest) =>
  sc_decline({ npo_id: npo, id: campaign_id, request_id, message: null });

const withdraw = ({ campaign_id }: IRequest) => sc_withdraw(maren, campaign_id);

const end = ({ campaign_id }: IRequest) =>
  sc_end_by_npo({ npo_id: npo, id: campaign_id, message: null });

/** changes to a live page, waiting for an answer */
async function changes_waiting(over: Partial<ISupporterPage>) {
  const first = await waiting();
  await approve(first);
  return send(first.campaign_id, page(over));
}

/** delivers one message as the queue does: the payload is json by then */
function deliver(m: IMsg) {
  const payload = JSON.parse(JSON.stringify(m.payload));
  return m.id === "supporter-campaign-reminder"
    ? handle_supporter_campaign_reminder(payload)
    : handle_supporter_campaign_notice(payload);
}

/** delivers what is queued now, but not what is held for later */
async function deliver_now() {
  for (const m of queue.now.splice(0)) await deliver(m);
}

async function a_week_later() {
  for (const m of queue.later.splice(0)) await deliver(m);
  await deliver_now();
}

const mails = () => send_email_or_throw.mock.calls.map(([m]) => m);
const envelopes = () => mails().map(({ to, subject }) => ({ to, subject }));
const text_of = async (i: number) =>
  // wrapped lines would split what a test looks for
  (await render(mails()[i]!.node, { plainText: true })).replace(/\s+/g, " ");

const add_admin = async (email: string, first: string, last: string) => {
  const row = await seed_user(db(), email, first, last);
  await db()
    .insert(user_npo_memberships)
    .values({ user_id: row!.id, npo_id: npo });
  return row!.id;
};

beforeAll(async () => {
  test_db.current = await create_test_db();
}, 30_000);

afterAll(async () => {
  await test_db.current?.client.close();
});

beforeEach(async () => {
  vi.clearAllMocks();
  queue.now.length = 0;
  queue.later.length = 0;
  queue.keys.clear();
  queue.refuses = () => false;
  await db().delete(dists);
  await db().delete(donation_donors);
  await db().delete(donations);
  await db().delete(campaign_approvals);
  await db().delete(supporter_campaigns);
  await db().delete(campaign_members);
  await db().delete(campaigns);
  await db().delete(user_npo_memberships);
  await db().delete(npos);
  await db().delete(user);
  npo = (await seed_npo(db(), {
    registration_number: "93-1048276",
    name: "Riverside Food Bank",
    slug: "riverside",
    published: true,
    fund_opt_in: true,
  }))!.id;
  maren = (await seed_user(db(), "maren@test.com", "Maren", "Osei"))!.id;
  ines = await add_admin("ines@test.com", "Ines", "Calder");
  await add_admin("bo@test.com", "Bo", "Lind");
});

describe("a page sent for approval", () => {
  test("reaches each admin in a mail of their own, linked to that request", async () => {
    const sent = await waiting();
    await notify_requested(sent);
    await deliver_now();

    const subject = "New campaign to review: Winter Meals";
    expect(envelopes().sort((a, b) => (a.to[0]! < b.to[0]! ? -1 : 1))).toEqual([
      { to: ["bo@test.com"], subject },
      { to: ["ines@test.com"], subject },
    ]);
    for (const i of [0, 1]) {
      const text = await text_of(i);
      expect(text).toContain(
        mails()[i]!.to[0] === "bo@test.com" ? "Hi Bo," : "Hi Ines,"
      );
      expect(text).toContain("Maren Osei wrote a campaign page for Riverside");
      expect(text).toContain("has a $4,000 goal and ends Jan 31, 2099.");
      expect(text).toContain(review_url(sent.campaign_id, sent.request_id));
      expect(await render(mails()[i]!.node)).not.toContain("maren@test.com");
    }
  });

  test("says nothing of a goal or an end date it doesn't have", async () => {
    await notify_requested(
      await waiting({ target_number: null, target_smart: true, ends_at: null })
    );
    await deliver_now();
    expect(await text_of(0)).not.toContain("The campaign");
  });

  test("isn't mailed once the supporter withdraws it", async () => {
    const sent = await waiting();
    await notify_requested(sent);
    await withdraw(sent);
    await deliver_now();
    expect(mails()).toEqual([]);
    expect(report_error).not.toHaveBeenCalled();
  });

  test("isn't mailed for a request a newer one replaced", async () => {
    const first = await waiting();
    await notify_requested(first);
    await withdraw(first);
    const second = await send(first.campaign_id, page({ name: "Warm Meals" }));
    await notify_requested(second);
    await deliver_now();
    expect(envelopes().map((m) => m.subject)).toEqual([
      "New campaign to review: Warm Meals",
      "New campaign to review: Warm Meals",
    ]);
    expect(await text_of(0)).toContain(
      review_url(second.campaign_id, second.request_id)
    );
  });

  test("mails again when sent again after a decline", async () => {
    const first = await waiting();
    await notify_requested(first);
    await deliver_now();
    await decline(first);
    await notify_requested(await send(first.campaign_id, page()));
    await deliver_now();
    expect(mails()).toHaveLength(4);
  });

  test("retries one admin's failed mail without mailing the other twice", async () => {
    await notify_requested(await waiting());
    const [first, second] = queue.now.splice(0);
    send_email_or_throw.mockRejectedValueOnce(new Error("smtp down"));
    await expect(deliver(first!)).rejects.toThrow("smtp down");
    await deliver(second!);
    await deliver(first!);
    const [, ...arrived] = mails().map((m) => m.to[0]);
    expect(arrived.sort()).toEqual(["bo@test.com", "ines@test.com"]);
  });

  test("reports an admin who left before the mail, and doesn't throw", async () => {
    const sent = await waiting();
    await notify_requested(sent);
    await db()
      .delete(user_npo_memberships)
      .where(eq(user_npo_memberships.user_id, ines));
    await deliver_now();
    expect(envelopes().map((m) => m.to)).toEqual([["bo@test.com"]]);
    expect(report_error).toHaveBeenCalledExactlyOnceWith(
      new Error("admin of a supporter campaign notice is gone"),
      { campaign_id: sent.campaign_id, npo_id: npo }
    );
  });
});

describe("changes sent for approval", () => {
  test("name what changed, under the campaign's live name", async () => {
    const sent = await changes_waiting({
      name: "Warm Meals",
      banner: null,
      ends_at: "2099-02-28T23:59:59.999Z",
    });
    await notify_requested(sent);
    await deliver_now();
    expect(mails()).toHaveLength(2);
    expect(mails()[0]!.subject).toBe("Changes to review: Winter Meals");
    const text = await text_of(0);
    expect(text).toContain(
      "Maren Osei wants to change the name, photo and end date of their campaign"
    );
    expect(text).toContain(review_url(sent.campaign_id, sent.request_id));
  });

  test("name amounts, videos and the goal too", async () => {
    await notify_requested(
      await changes_waiting({
        target_number: 9000,
        videos: ["https://youtu.be/abc"],
        increments: [],
      })
    );
    await deliver_now();
    expect(await text_of(0)).toContain(
      "wants to change the videos, goal and suggested amounts of"
    );
  });

  test("aren't mailed once they are withdrawn", async () => {
    const sent = await changes_waiting({ name: "Warm Meals" });
    await notify_requested(sent);
    await withdraw(sent);
    await deliver_now();
    expect(mails()).toEqual([]);
  });
});

describe("the reminder", () => {
  test("is held for seven days", async () => {
    await notify_requested(await waiting());
    expect(queue.later.map((m) => m.delay_s)).toEqual([604_800]);
  });

  test("reaches every admin of the day it is due, while the page waits", async () => {
    const sent = await waiting();
    await db()
      .update(supporter_campaigns)
      .set({ sent_at: "2026-12-14T22:30:00.000Z" })
      .where(eq(supporter_campaigns.id, sent.campaign_id));
    await notify_requested(sent);
    queue.now.length = 0;
    await db()
      .delete(user_npo_memberships)
      .where(eq(user_npo_memberships.user_id, ines));
    await add_admin("kai@test.com", "Kai", "Moreno");
    await a_week_later();

    const subject = "Still waiting for you: Winter Meals";
    expect(envelopes().sort((a, b) => (a.to[0]! < b.to[0]! ? -1 : 1))).toEqual([
      { to: ["bo@test.com"], subject },
      { to: ["kai@test.com"], subject },
    ]);
    const text = await text_of(0);
    expect(text).toContain("Maren Osei sent this campaign on Dec 14, 2026.");
    expect(text).toContain(review_url(sent.campaign_id, sent.request_id));
    expect(report_error).not.toHaveBeenCalled();
  });

  test("speaks of changes when changes wait", async () => {
    await notify_requested(await changes_waiting({ name: "Warm Meals" }));
    queue.now.length = 0;
    await a_week_later();
    expect(mails()[0]!.subject).toBe("Still waiting for you: Winter Meals");
    expect(await text_of(0)).toContain("sent changes to this campaign on");
  });

  test.each([
    ["a withdrawal", withdraw],
    ["an approval", approve],
    ["a decline", decline],
  ])("goes to nobody after %s", async (_, answer) => {
    const sent = await waiting();
    await notify_requested(sent);
    queue.now.length = 0;
    await answer(sent);
    await a_week_later();
    expect(mails()).toEqual([]);
    expect(report_error).not.toHaveBeenCalled();
  });

  test("goes to nobody once the campaign ended with changes waiting", async () => {
    const sent = await changes_waiting({ name: "Warm Meals" });
    await notify_requested(sent);
    queue.now.length = 0;
    await end(sent);
    await a_week_later();
    expect(mails()).toEqual([]);
  });

  test.each([
    ["a page", () => waiting()],
    ["changes", () => changes_waiting({ name: "Warm Meals" })],
  ])(
    "goes to nobody once the end date of %s that waits has passed",
    async (_, make) => {
      const sent = await make();
      await notify_requested(sent);
      queue.now.length = 0;
      await db()
        .update(supporter_campaigns)
        .set({ page: page({ ends_at: "2020-01-31T23:59:59.999Z" }) })
        .where(eq(supporter_campaigns.id, sent.campaign_id));
      await a_week_later();
      expect(mails()).toEqual([]);
      expect(report_error).not.toHaveBeenCalled();
    }
  );

  test("starts over with a new send, and only for that one", async () => {
    const first = await waiting();
    await notify_requested(first);
    await withdraw(first);
    const second = await send(first.campaign_id, page());
    await notify_requested(second);
    queue.now.length = 0;
    const [of_first, of_second] = queue.later.splice(0);
    await deliver(of_first!);
    expect(queue.now).toEqual([]);
    await deliver(of_second!);
    await deliver_now();
    expect(mails()).toHaveLength(2);
    expect(await text_of(0)).toContain(
      review_url(second.campaign_id, second.request_id)
    );
  });

  test("answered between coming due and the mail, goes to nobody", async () => {
    const sent = await waiting();
    await notify_requested(sent);
    queue.now.length = 0;
    await deliver(queue.later[0]!);
    expect(queue.now).toHaveLength(2);
    await approve(sent);
    await deliver_now();
    expect(mails()).toEqual([]);
  });

  test("retried after the queue refused one admin's, reaches each admin once", async () => {
    await notify_requested(await waiting());
    queue.now.length = 0;
    queue.refuses = () => queue.now.length === 1;
    await expect(deliver(queue.later[0]!)).rejects.toThrow("queue down");
    queue.refuses = () => false;
    await deliver(queue.later[0]!);
    await deliver_now();
    expect(
      mails()
        .map((m) => m.to[0])
        .sort()
    ).toEqual(["bo@test.com", "ines@test.com"]);
  });
});

const answered = (
  sent: IRequest,
  kind: "campaign" | "changes",
  message: string | null
) => notify_declined({ ...sent, kind, message });

async function gift(campaign_id: string, email: string, amount: number) {
  const id = crypto.randomUUID();
  await db().insert(donations).values({
    id,
    upusd: 1,
    status: "settled",
    amount_base: amount,
    amount_tip: 0,
    amount_fee_allowance: 0,
    currency: "USD",
    frequency: "one-time",
    source: "bg-marketplace",
    via: "stripe:card",
    campaign_id,
  });
  await db().insert(donation_donors).values({ donation_id: id, email });
  await db()
    .insert(dists)
    .values({
      id: `${id}-dist`,
      donation_id: id,
      status: "settled",
      date_created: new Date().toISOString(),
      to_id: npo,
      amount_denom: "USD",
      net: amount,
    });
}

describe("an answer to the supporter", () => {
  test("that approves a page links to the public page", async () => {
    const sent = await waiting();
    await approve(sent);
    await notify_approved({ ...sent, kind: "campaign" });
    await deliver_now();
    expect(envelopes()).toEqual([
      {
        to: ["maren@test.com"],
        subject: "Your campaign is live: Winter Meals",
      },
    ]);
    const text = await text_of(0);
    expect(text).toContain("Hi Maren,");
    expect(text).toContain("Riverside Food Bank approved your page.");
    expect(text).toContain(`View your page ${PUBLIC_PAGE}`);
    expect(await render(mails()[0]!.node)).not.toContain("maren@test.com");
  });

  test("links by id where the nonprofit has no slug", async () => {
    await db().update(npos).set({ slug: null }).where(eq(npos.id, npo));
    const sent = await waiting();
    await approve(sent);
    await notify_approved({ ...sent, kind: "campaign" });
    await deliver_now();
    expect(await text_of(0)).toContain(
      `https://better.giving/org/${npo}/winter-meals`
    );
  });

  test("that approves changes goes out under the new name", async () => {
    const sent = await changes_waiting({ name: "Warm Meals" });
    await approve(sent);
    await notify_approved({ ...sent, kind: "changes" });
    await deliver_now();
    expect(envelopes()).toEqual([
      { to: ["maren@test.com"], subject: "Your changes are live: Warm Meals" },
    ]);
    expect(await text_of(0)).toContain(`View your page ${PUBLIC_PAGE}`);
  });

  test("that declines a page carries the message to the status page", async () => {
    const sent = await waiting();
    await decline(sent);
    await answered(sent, "campaign", "Please use a photo of our kitchen.");
    await deliver_now();
    expect(envelopes()).toEqual([
      {
        to: ["maren@test.com"],
        subject: "Your campaign was declined: Winter Meals",
      },
    ]);
    const text = await text_of(0);
    expect(text).toContain("Please use a photo of our kitchen.");
    expect(text).toContain(`Edit campaign ${status_url(sent.campaign_id)}`);
  });

  test("that declines without a message mentions none", async () => {
    const sent = await waiting();
    await decline(sent);
    await answered(sent, "campaign", null);
    await deliver_now();
    const text = await text_of(0);
    expect(text).toContain("Riverside Food Bank declined your page.");
    expect(text).not.toContain("message");
  });

  test("that declines changes goes out under the live name", async () => {
    const sent = await changes_waiting({ name: "Warm Meals" });
    await decline(sent);
    await answered(sent, "changes", "Keep the first name.");
    await deliver_now();
    expect(envelopes()).toEqual([
      {
        to: ["maren@test.com"],
        subject: "Your changes were declined: Winter Meals",
      },
    ]);
    const text = await text_of(0);
    expect(text).toContain("Keep the first name.");
    expect(text).toContain(`Edit campaign ${status_url(sent.campaign_id)}`);
  });

  test("keeps its message when the page is sent again before it goes out", async () => {
    const sent = await waiting();
    await decline(sent);
    await answered(sent, "campaign", "Please use a photo of our kitchen.");
    await send(sent.campaign_id, page());
    await deliver_now();
    expect(await text_of(0)).toContain("Please use a photo of our kitchen.");
  });
});

describe("the end of a campaign", () => {
  const live = async () => {
    const sent = await waiting();
    await approve(sent);
    return sent;
  };

  test("by the nonprofit tells the supporter what it raised, and why", async () => {
    const sent = await live();
    await gift(sent.campaign_id, "a@test.com", 100);
    await gift(sent.campaign_id, "a@test.com", 50);
    await gift(sent.campaign_id, "b@test.com", 30);
    await end(sent);
    await db()
      .update(supporter_campaigns)
      .set({ ended_at: "2026-12-14T22:30:00.000Z" })
      .where(eq(supporter_campaigns.id, sent.campaign_id));
    await notify_ended({
      campaign_id: sent.campaign_id,
      message: "Our winter program is full.",
    });
    await deliver_now();
    expect(envelopes()).toEqual([
      {
        to: ["maren@test.com"],
        subject: "Your campaign has ended: Winter Meals",
      },
    ]);
    const text = await text_of(0);
    expect(text).toContain("ended your campaign on Dec 14, 2026");
    expect(text).toContain("Our winter program is full.");
    expect(text).toContain("Your page raised $180 from 2 donors");
    expect(text).toContain(`View your page ${PUBLIC_PAGE}`);
  });

  test("without a message or gifts mentions neither", async () => {
    const sent = await live();
    await end(sent);
    await notify_ended({ campaign_id: sent.campaign_id, message: null });
    await deliver_now();
    const text = await text_of(0);
    expect(text).toContain("Riverside Food Bank ended your campaign on");
    expect(text).not.toContain("message");
    expect(text).not.toContain("raised");
  });

  test("by the supporter mails nobody", async () => {
    const sent = await live();
    await sc_end_by_supporter(maren, sent.campaign_id);
    await notify_ended({ campaign_id: sent.campaign_id, message: null });
    await deliver_now();
    expect(mails()).toEqual([]);
  });
});

describe("a notice the queue refuses", () => {
  test("is reported, and the press still works", async () => {
    const sent = await waiting();
    await approve(sent);
    queue.refuses = () => true;
    await notify_requested(sent);
    await notify_approved({ ...sent, kind: "campaign" });
    await answered(sent, "campaign", null);
    await notify_ended({ campaign_id: sent.campaign_id, message: null });
    // the reminder of the request, the approval, the decline and the end
    expect(report_error.mock.calls).toEqual(
      Array(4).fill([
        new Error("queue down"),
        { where: "supporter-campaign-notice", campaign_id: sent.campaign_id },
      ])
    );
  });

  test("for one admin still reaches the other, and holds the reminder", async () => {
    queue.refuses = (m) => m.dedupe.includes("ines@test.com");
    await notify_requested(await waiting());
    await deliver_now();
    expect(envelopes().map((m) => m.to)).toEqual([["bo@test.com"]]);
    expect(queue.later).toHaveLength(1);
    expect(report_error).toHaveBeenCalledOnce();
  });
});

test("a repeated press mails each admin once", async () => {
  const sent = await waiting();
  await notify_requested(sent);
  await notify_requested(sent);
  await deliver_now();
  expect(mails()).toHaveLength(2);
  expect(queue.later).toHaveLength(1);
});

test("a notice of a campaign that is gone is reported, not retried", async () => {
  const sent = await waiting();
  await notify_requested(sent);
  await db().delete(supporter_campaigns);
  await deliver(queue.now[0]!);
  expect(mails()).toEqual([]);
  expect(report_error).toHaveBeenCalledExactlyOnceWith(
    new Error("supporter campaign of a notice is gone"),
    { campaign_id: sent.campaign_id, event: "requested" }
  );
});
