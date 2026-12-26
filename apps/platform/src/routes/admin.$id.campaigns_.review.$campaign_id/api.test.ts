import { eq } from "drizzle-orm";
import { RouterContextProvider } from "react-router";
import { parse } from "valibot";
import {
  afterAll,
  beforeAll,
  beforeEach,
  describe,
  expect,
  it,
  vi,
} from "vitest";
import {
  clear_queue_events,
  get_queue_events,
} from "#/__tests__/fixtures/queue";
import { type ISupporterPage, supporter_page } from "@/campaign/supporter";
import { seed_npo, seed_user } from "$/__tests__/fixtures/funds";
import { doc_args } from "$/__tests__/fixtures/route-args";
import { user } from "$/pg/schema/auth";
import {
  campaign_approvals,
  campaign_members,
  campaigns,
  supporter_campaigns,
} from "$/pg/schema/campaign";
import { npos } from "$/pg/schema/npo";
import { user_npo_memberships } from "$/pg/schema/user";
import type { TestDb } from "$/pg/test-utils/pglite";

const test_db = vi.hoisted(() => ({ current: null as TestDb | null }));
/** the session the mocked auth answers with */
const account = vi.hoisted(() => ({ session: null as any }));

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

vi.mock("$/kit/queue", async () =>
  (await import("#/__tests__/fixtures/queue")).make_queue_mock()
);

// the real middleware is under test; only the session it reads is faked
vi.mock("#/.server/auth/auth", () => ({
  auth: { api: { getSession: vi.fn(async () => account.session) } },
}));
vi.mock("#/.server/auth/to-auth", () => ({ to_auth: vi.fn() }));
vi.mock("#/.server/auth", async () => ({
  ...(await import("#/.server/auth/middleware")),
  ...(await import("#/.server/auth/account")),
}));

vi.mock("#/.server/toast", () => ({
  redirectWithSuccess: (to: string, toast: string) => ({ to, toast }),
  dataWithSuccess: (_: unknown, toast: string) => ({ toast }),
  dataWithError: (_: unknown, error: string) => ({ error }),
}));

const review = await import("./api");
const list = await import("#/routes/admin.$id.campaigns/api");
const editor = await import("#/routes/admin.$id.campaigns_.$campaign_id/api");
const { admin_layout_mdlwr } = await import("#/.server/auth");
const { sc_create, sc_decline, sc_end_by_npo, sc_send, sc_withdraw } =
  await import("$/pg/queries/supporter-campaign");
const { create_test_db } = await import("$/pg/test-utils/pglite");

const db = () => test_db.current!.db;

beforeAll(async () => {
  test_db.current = await create_test_db();
}, 30_000);

afterAll(async () => {
  await test_db.current?.client.close();
});

const page: ISupporterPage = parse(supporter_page, {
  name: "Winter meals",
  slug: "winter-meals",
  story: JSON.stringify([
    {
      _type: "block",
      _key: "a",
      style: "normal",
      markDefs: [],
      children: [
        { _type: "span", _key: "b", text: "Hot meals for all.", marks: [] },
      ],
    },
  ]),
  target_smart: true,
});

type TNpo = Awaited<ReturnType<typeof seed_npo>>;
type TUser = Awaited<ReturnType<typeof seed_user>>;
let ada: TUser;
let bo: TUser;
let npo: TNpo;
let id: string;

const member = (user_id: string, npo_id: number) =>
  db().insert(user_npo_memberships).values({ user_id, npo_id });

beforeEach(async () => {
  clear_queue_events();
  await db().delete(campaign_approvals);
  await db().delete(supporter_campaigns);
  await db().delete(campaign_members);
  await db().delete(campaigns);
  await db().delete(user_npo_memberships);
  await db().delete(npos);
  await db().delete(user);
  ada = await seed_user(db(), "ada@test.com", "Ada", "Lovell");
  bo = await seed_user(db(), "bo@test.com", "Bo", "Reyes");
  npo = await seed_npo(db(), {
    name: "Riverside Food Bank",
    slug: "riverside",
    published: true,
    fund_opt_in: true,
    image: "https://img.co/npo.png",
  });
  await member(bo.id, npo.id);
  id = await sc_create({ npo_id: npo.id, supporter_id: ada.id, page });
});

const send = async (p: Partial<ISupporterPage> = {}) => {
  const sent = await sc_send(ada.id, id, { ...page, ...p });
  if (typeof sent !== "object") throw new Error(sent);
  return sent.request_id;
};

interface ICall {
  /** without one the page is opened */
  body?: Record<string, string>;
  query?: string;
  as?: TUser;
  npo_id?: number;
}

/** a route as the router runs it: the access check, then its handler */
async function call(
  handlers: { loader: unknown; action: unknown },
  { body, query = "", as = bo, npo_id = npo.id }: ICall = {}
): Promise<any> {
  account.session = { user: as };
  const request = new Request(`http://localhost/admin/${npo_id}${query}`, {
    ...(body && { method: "POST", body: new URLSearchParams(body) }),
  });
  const args = {
    ...doc_args(request),
    params: { id: String(npo_id), campaign_id: id },
    context: new RouterContextProvider(),
  } as any;
  const run = (body ? handlers.action : handlers.loader) as (
    x: unknown
  ) => Promise<unknown>;
  let result: unknown;
  await admin_layout_mdlwr(args, async () => {
    result = await run(args);
    return undefined;
  });
  return result;
}

const open = (request?: string, rest: ICall = {}) =>
  call(review, { ...rest, query: request ? `?request=${request}` : "" });
const answer = (
  intent: string,
  request_id: string,
  rest: Record<string, string> = {},
  who: ICall = {}
) => call(review, { ...who, body: { intent, request_id, ...rest } });

const row_of = async () =>
  (
    await db()
      .select()
      .from(supporter_campaigns)
      .where(eq(supporter_campaigns.id, id))
  )[0];
const live_row = async () =>
  (await db().select().from(campaigns).where(eq(campaigns.id, id)))[0];
const approvals = () => db().select().from(campaign_approvals);
const notices = () =>
  get_queue_events()
    .filter((e) => e.id === "supporter-campaign-notice")
    .map((e) => e.payload);

const go_live = async () => {
  const request_id = await send();
  await answer("approve", request_id);
  clear_queue_events();
  return request_id;
};
const pinned = (request_id: string) =>
  `/admin/${npo.id}/campaigns/review/${id}?request=${request_id}`;
const supporters_tab = () => `/admin/${npo.id}/campaigns?tab=supporters`;
const NEW_STATEMENT =
  "Approving puts this page live and confirms that you can act for Riverside Food Bank. You can end the campaign any time.";
const CHANGES_STATEMENT =
  "Donors see the live version until you approve. If you decline, it stays as it is.";

describe("opening a request", () => {
  it("gives a new page with who sent it and what approving means", async () => {
    const videos = ["https://youtu.be/dQw4w9WgXcQ"];
    const request_id = await send({
      target_smart: null,
      target_number: 4000,
      videos,
    });
    expect(await open()).toMatchObject({
      name: "Winter meals",
      supporter: { name: "Ada Lovell", email: "ada@test.com" },
      notice: null,
      is_live: false,
      changes: null,
      page: {
        image: npo.image,
        story: page.story,
        videos,
        goal: 4000,
        address: "localhost/org/riverside/winter-meals",
      },
      request: { id: request_id, kind: "campaign", statement: NEW_STATEMENT },
    });
  });

  it("gives a live page's changes beside what donors see", async () => {
    await go_live();
    const request_id = await send({ name: "Winter meals for all" });
    expect(await open(request_id)).toMatchObject({
      name: "Winter meals",
      is_live: true,
      view_to: "/org/riverside/winter-meals",
      page: null,
      changes: [
        {
          label: "Name",
          from: { lines: ["Winter meals"] },
          to: { lines: ["Winter meals for all"] },
        },
      ],
      request: {
        id: request_id,
        kind: "changes",
        statement: CHANGES_STATEMENT,
      },
    });
  });

  it("shows nothing of a page that was withdrawn or declined", async () => {
    const withdrawn = await send();
    await sc_withdraw(ada.id, id);
    const hidden = { name: null, supporter: null, page: null, request: null };
    expect(await open(withdrawn)).toMatchObject({
      ...hidden,
      notice: "Ada Lovell withdrew this request.",
    });
    const declined = await send();
    await sc_decline({
      npo_id: npo.id,
      id,
      request_id: declined,
      message: null,
    });
    expect(await open(declined)).toMatchObject({
      ...hidden,
      notice: "This request was already declined.",
    });
  });

  it("points an old link at the newer request without a way to answer it", async () => {
    const old = await send();
    await sc_withdraw(ada.id, id);
    const latest = await send({ name: "Warm meals" });
    expect(await open(old)).toMatchObject({
      notice: "Ada Lovell withdrew this request.",
      latest_to: pinned(latest),
      page: null,
      request: null,
    });
  });

  it("says who approved a request that was approved", async () => {
    const request_id = await go_live();
    expect(await open(request_id)).toMatchObject({
      notice: "Bo Reyes already approved this.",
      page: null,
      request: null,
    });
  });

  it("leads to the list when nothing waits", async () => {
    await go_live();
    const res: Response = await open().catch((x) => x);
    expect(res.headers.get("Location")).toBe(supporters_tab());
  });

  it("says when an ended campaign ended", async () => {
    await go_live();
    await sc_end_by_npo({ npo_id: npo.id, id, message: null });
    expect(await open()).toMatchObject({
      notice: expect.stringMatching(
        /^This campaign ended on \w+ \d+, \d{4}\.$/
      ),
      request: null,
    });
  });
});

describe("approving", () => {
  it("puts the page live and keeps who agreed to what", async () => {
    const request_id = await send();
    clear_queue_events();
    expect(
      await answer("approve", request_id, {
        statement: "I agree to nothing.",
        name: "Someone Else",
        npo_id: "1",
      })
    ).toEqual({ to: supporters_tab(), toast: "Winter meals is live" });

    expect(await live_row()).toMatchObject({
      status: "live",
      owner_npo_id: npo.id,
    });
    expect(await approvals()).toMatchObject([
      {
        npo_id: npo.id,
        approved_by: bo.id,
        approver_name: "Bo Reyes",
        request_id,
        statement: NEW_STATEMENT,
        page: { name: "Winter meals" },
      },
    ]);
    expect(notices()).toEqual([
      { event: "approved", campaign_id: id, request_id },
    ]);
  });

  it("puts changes on the live page", async () => {
    const first = await go_live();
    const request_id = await send({ name: "Winter meals for all" });
    expect(await answer("approve", request_id)).toEqual({
      to: supporters_tab(),
      toast: "Changes are live",
    });
    expect((await live_row()).name).toBe("Winter meals for all");
    const stored = (await approvals()).find((x) => x.request_id !== first);
    expect(stored?.statement).toBe(CHANGES_STATEMENT);
    expect(notices()).toMatchObject([{ event: "changes_approved" }]);
  });

  it("never approves a newer page than the one on screen", async () => {
    const seen = await send();
    await sc_withdraw(ada.id, id);
    await send({ name: "Warm meals" });
    const res: Response = await answer("approve", seen);
    expect(res.headers.get("Location")).toBe(pinned(seen));
    expect(await live_row()).toBeUndefined();
    expect(notices()).toEqual([]);
  });

  it("changes nothing when another admin approved first", async () => {
    const request_id = await go_live();
    const res: Response = await answer("approve", request_id);
    expect(res.headers.get("Location")).toBe(pinned(request_id));
    expect(await approvals()).toHaveLength(1);
    expect(notices()).toEqual([]);
  });

  it("says what to do when the link was taken meanwhile", async () => {
    const request_id = await send();
    await db()
      .insert(campaigns)
      .values({
        id: "own",
        owner_npo_id: npo.id,
        creator_id: bo.id,
        name: "Ours",
        slug: page.slug,
        status: "live",
      } as any);
    expect(await answer("approve", request_id)).toEqual({
      problem:
        "Another campaign already uses this campaign link. Decline this one and ask Ada Lovell to change it.",
    });
    expect(notices()).toEqual([]);
  });

  it("says what to do when the end date passed while it waited", async () => {
    const request_id = await send();
    await db()
      .update(supporter_campaigns)
      .set({ page: { ...page, ends_at: "2020-01-01T00:00:00.000Z" } })
      .where(eq(supporter_campaigns.id, id));
    expect(await answer("approve", request_id)).toEqual({
      problem:
        "The end date has passed. Decline this and ask Ada Lovell to change it.",
    });
    expect(await live_row()).toBeUndefined();
  });
});

describe("declining", () => {
  it("gives the supporter the page back with the message", async () => {
    const request_id = await send();
    expect(
      await answer("decline", request_id, {
        message: " Add a photo.\r\nThanks ",
      })
    ).toEqual({
      to: supporters_tab(),
      toast: "Declined. We emailed Ada Lovell.",
    });
    expect((await row_of()).state).toBe("declined");
    expect(notices()).toEqual([
      {
        event: "declined",
        campaign_id: id,
        request_id,
        message: "Add a photo.\nThanks",
      },
    ]);
  });

  it("leaves the live page as it is when changes are declined", async () => {
    await go_live();
    const request_id = await send({ name: "Winter meals for all" });
    expect(await answer("decline", request_id, { message: "  " })).toEqual({
      to: supporters_tab(),
      toast: "Changes declined. We emailed Ada Lovell.",
    });
    expect((await live_row()).name).toBe("Winter meals");
    expect(notices()).toMatchObject([
      { event: "changes_declined", message: null },
    ]);
  });

  it("declines nothing once the request was withdrawn", async () => {
    const request_id = await send();
    await sc_withdraw(ada.id, id);
    const res: Response = await answer("decline", request_id);
    expect(res.headers.get("Location")).toBe(pinned(request_id));
    expect((await row_of()).state).toBe("draft");
    expect(notices()).toEqual([]);
  });

  it("refuses a message past 500 characters", async () => {
    const request_id = await send();
    await expect(
      answer("decline", request_id, { message: "a".repeat(501) })
    ).rejects.toMatchObject({ status: 400 });
    expect((await row_of()).state).toBe("waiting");
  });
});

describe("the supporters tab", () => {
  const tab = () => call(list, { query: "?tab=supporters" });
  const press = (body: Record<string, string>, who: ICall = {}) =>
    call(list, { ...who, body: { campaign_id: id, ...body } });
  const featured = async () =>
    (await db().select().from(npos).where(eq(npos.id, npo.id)))[0]
      .featured_campaign_id;

  it("lists a live campaign with waiting changes once, to review", async () => {
    await go_live();
    expect(await tab()).toMatchObject({
      waiting: 0,
      to_review: [],
      live: [{ id, name: "Winter meals", supporter_name: "Ada Lovell" }],
      ended: [],
    });
    const request_id = await send({ name: "Winter meals for all" });
    const got = await tab();
    expect(got).toMatchObject({
      waiting: 1,
      to_review: [{ id, request_id, has_changes: true }],
      live: [],
      ended: [],
    });
    expect(JSON.stringify(got.to_review)).not.toContain("ada@test.com");
    expect(await call(list)).toMatchObject({ view: "campaigns", waiting: 1 });
  });

  it("ends a campaign with a message, once", async () => {
    await go_live();
    expect(await press({ intent: "end", message: "Thank you." })).toEqual({
      toast: "Winter meals has ended",
    });
    expect((await live_row()).status).toBe("ended");
    expect(await tab()).toMatchObject({ live: [], ended: [{ id }] });
    expect(await press({ intent: "end", message: "" })).toEqual({
      error: "This campaign has already ended.",
    });
    expect(notices()).toEqual([
      { event: "ended", campaign_id: id, message: "Thank you." },
    ]);
  });

  it("stars a live campaign and takes the star back", async () => {
    await go_live();
    await press({ intent: "feature", featured: "true" });
    expect(await featured()).toBe(id);
    await press({ intent: "feature", featured: "false" });
    expect(await featured()).toBeNull();
  });

  it("does not star an ended campaign", async () => {
    await go_live();
    await press({ intent: "end", message: "" });
    expect(await press({ intent: "feature", featured: "true" })).toEqual({
      error: "An ended campaign can't be featured.",
    });
    expect(await featured()).toBeNull();
  });

  it("refuses an admin of another nonprofit and changes nothing", async () => {
    await go_live();
    const other = await seed_npo(db(), {
      name: "Other",
      published: true,
      registration_number: "EIN-OTHER",
    });
    const cy = await seed_user(db(), "cy@test.com", "Cy", "Oda");
    await member(cy.id, other.id);
    const elsewhere = { as: cy, npo_id: other.id };
    await expect(press({ intent: "end" }, { as: cy })).rejects.toMatchObject({
      status: 403,
    });
    await expect(press({ intent: "end" }, elsewhere)).rejects.toMatchObject({
      status: 404,
    });
    await expect(
      press({ intent: "feature", featured: "true" }, elsewhere)
    ).rejects.toMatchObject({ status: 404 });
    expect((await live_row()).status).toBe("live");
    expect(notices()).toEqual([]);
  });
});

describe("who may answer", () => {
  it("is not found under another nonprofit, and refuses its admin here", async () => {
    const request_id = await send();
    const other = await seed_npo(db(), {
      name: "Other",
      published: true,
      registration_number: "EIN-OTHER",
    });
    const cy = await seed_user(db(), "cy@test.com", "Cy", "Oda");
    await member(cy.id, other.id);
    const elsewhere = { as: cy, npo_id: other.id };
    await expect(open(request_id, elsewhere)).rejects.toMatchObject({
      status: 404,
    });
    await expect(open(request_id, { as: cy })).rejects.toMatchObject({
      status: 403,
    });
    for (const intent of ["approve", "decline"]) {
      await expect(
        answer(intent, request_id, {}, elsewhere)
      ).rejects.toMatchObject({ status: 404 });
      await expect(
        answer(intent, request_id, {}, { as: cy })
      ).rejects.toMatchObject({ status: 403 });
    }
    expect((await row_of()).request_id).toBe(request_id);
    expect(notices()).toEqual([]);
  });

  describe("our own staff", () => {
    let staff: TUser;
    beforeEach(async () => {
      const row = await seed_user(db(), "di@better.giving", "Di", "Staff");
      staff = { ...row, role: "admin" };
    });

    it("read a request without a way to answer it", async () => {
      const notice = "Only an admin of Riverside Food Bank can answer this.";
      const request_id = await send();
      expect(await open(undefined, { as: staff })).toMatchObject({
        notice,
        page: { story: page.story },
        request: null,
      });
      await answer("approve", request_id);
      await send({ name: "Winter meals for all" });
      expect(await open(undefined, { as: staff })).toMatchObject({
        notice,
        changes: [{ label: "Name" }],
        request: null,
      });
    });

    it.each(["approve", "decline"])("can't %s it", async (intent) => {
      const request_id = await send();
      clear_queue_events();
      await expect(
        answer(intent, request_id, {}, { as: staff })
      ).rejects.toMatchObject({ status: 403 });
      expect(await row_of()).toMatchObject({ state: "waiting", request_id });
      expect(notices()).toEqual([]);
    });

    it("answer for a nonprofit they belong to", async () => {
      await member(staff.id, npo.id);
      const request_id = await send();
      expect(await open(request_id, { as: staff })).toMatchObject({
        notice: null,
        request: { id: request_id },
      });
      await answer("approve", request_id, {}, { as: staff });
      expect(await approvals()).toMatchObject([{ approved_by: staff.id }]);
    });
  });
});

describe("the nonprofit's own campaign editor", () => {
  it("is not found for a supporter's campaign, and writes nothing", async () => {
    await go_live();
    const before = await live_row();
    await expect(call(editor)).rejects.toMatchObject({ status: 404 });
    for (const op of ["end", "delete", "publish"]) {
      await expect(call(editor, { body: { op } })).rejects.toMatchObject({
        status: 404,
      });
    }
    expect(await live_row()).toEqual(before);
  });
});
