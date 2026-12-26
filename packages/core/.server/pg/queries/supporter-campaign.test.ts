import {
  afterAll,
  afterEach,
  beforeAll,
  beforeEach,
  describe,
  expect,
  test,
  vi,
} from "vitest";
import type { TestDb } from "../test-utils/pglite";

const test_db = vi.hoisted(() => ({ current: null as TestDb | null }));

vi.mock("../db", () => ({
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

import { asc, eq } from "drizzle-orm";
import { safeParse } from "valibot";
import {
  type ISupporterPage,
  supporter_page_to_send,
} from "@/campaign/supporter";
import { seed_fund, seed_npo, seed_user } from "$/__tests__/fixtures/funds";
import { issue_photo_link } from "../../connector/photo-links";
import {
  get_campaign,
  get_results,
  list_campaigns,
  list_donations,
} from "../../connector/reads";
import { user } from "../schema/auth";
import {
  campaign_approvals,
  campaign_members,
  campaigns,
  supporter_campaigns,
} from "../schema/campaign";
import { connector_photo_links } from "../schema/connector";
import { dists } from "../schema/dist";
import { donation_donors, donations } from "../schema/donation";
import { fund_members, funds } from "../schema/fund";
import { hosted_sites } from "../schema/hosted-sites";
import { npos } from "../schema/npo";
import { create_test_db } from "../test-utils/pglite";
import {
  campaign_accepts,
  campaign_by_id,
  campaign_count,
  campaign_create,
  campaign_delete,
  campaign_end,
  campaign_first_publish,
  campaign_get,
  campaign_list,
  campaign_live_count,
  campaign_live_for_npo,
  campaign_public,
  campaign_publish,
  campaign_slug_taken,
  campaign_update,
} from "./campaign";
import { npo_set_featured_campaign, npo_set_featured_fund } from "./fund";
import type { DbOrTx } from "./helpers";
import {
  sc_approve,
  sc_create,
  sc_decline,
  sc_dismiss_answer,
  sc_end_by_npo,
  sc_end_by_supporter,
  sc_for_public,
  sc_get_for_npo,
  sc_get_for_supporter,
  sc_list_for_npo,
  sc_list_for_supporter,
  sc_npo,
  sc_npo_choices,
  sc_save,
  sc_send,
  sc_waiting_count,
  sc_withdraw,
} from "./supporter-campaign";

const db = () => test_db.current!.db;

const STATEMENT = "Approving puts this page live.";
const LATER = "2099-01-31T23:59:59.999Z";
const LINK = "Enter a valid https link.";

const story = (text: string) =>
  JSON.stringify([
    {
      _type: "block",
      _key: "a",
      style: "normal",
      markDefs: [],
      children: [{ _type: "span", _key: "b", text, marks: [] }],
    },
  ]);

const page = (over: Partial<ISupporterPage> = {}): ISupporterPage => ({
  name: "Winter Meals",
  slug: "winter-meals",
  story: story("Hot food"),
  story_text: "Hot food",
  videos: ["https://youtu.be/abc"],
  banner: "https://img.co/hero.png",
  target_number: 4000,
  target_smart: null,
  ends_at: LATER,
  increments: [{ value: "20", label: "One full box" }],
  ...over,
});

const blank = (name: string): ISupporterPage => ({
  name,
  slug: "",
  story: "",
  story_text: "",
  videos: [],
  banner: null,
  target_number: null,
  target_smart: null,
  ends_at: null,
  increments: [],
});

let npo: number;
let other_npo: number;
let maren: string;
let devon: string;
let ines: { id: string; name: string };
let bo: { id: string; name: string };

const stored = async (id: string) => {
  const [row] = await db()
    .select()
    .from(supporter_campaigns)
    .where(eq(supporter_campaigns.id, id));
  return row!;
};
const live_row = async (id: string) => {
  const [row] = await db().select().from(campaigns).where(eq(campaigns.id, id));
  return row;
};
const approvals = (id: string) =>
  db()
    .select()
    .from(campaign_approvals)
    .where(eq(campaign_approvals.campaign_id, id))
    .orderBy(asc(campaign_approvals.approved_at));

async function waiting(over: Partial<ISupporterPage> = {}, supporter = maren) {
  const p = page(over);
  const id = await sc_create({ npo_id: npo, supporter_id: supporter, page: p });
  const sent = await sc_send(supporter, id, p);
  if (typeof sent === "string") throw new Error(sent);
  return { id, request_id: sent.request_id };
}

const approve = (id: string, request_id: string, admin = ines) =>
  sc_approve({ npo_id: npo, id, request_id, admin, statement: STATEMENT });

async function live(over: Partial<ISupporterPage> = {}, supporter = maren) {
  const { id, request_id } = await waiting(over, supporter);
  expect(await approve(id, request_id)).toHaveProperty("kind", "campaign");
  return id;
}

async function changed(over: Partial<ISupporterPage>) {
  const id = await live();
  const sent = await sc_send(maren, id, page(over));
  if (typeof sent === "string") throw new Error(sent);
  return { id, request_id: sent.request_id };
}

const host = (
  npo_id: number,
  site: Partial<typeof hosted_sites.$inferInsert> = {}
) =>
  db()
    .insert(hosted_sites)
    .values({ npo_id, label: "riverside", ...site });

const SITES = [
  ["still being set up", { state: "requested" }],
  ["ready", { state: "live", ready_at: "2026-01-31T00:00:00.000Z" }],
] as const;

const pass_end_date = (id: string) =>
  db()
    .update(campaigns)
    .set({ ends_at: "2020-01-31T23:59:59.999Z" })
    .where(eq(campaigns.id, id));

beforeAll(async () => {
  test_db.current = await create_test_db();
}, 30_000);

afterAll(async () => {
  await test_db.current?.client.close();
});

beforeEach(async () => {
  await db().delete(connector_photo_links);
  await db().delete(dists);
  await db().delete(donation_donors);
  await db().delete(donations);
  await db().delete(campaign_approvals);
  await db().delete(supporter_campaigns);
  await db().delete(campaigns);
  await db().delete(fund_members);
  await db().delete(funds);
  await db().delete(npos);
  await db().delete(user);
  npo = (await seed_npo(db(), {
    registration_number: "93-1048276",
    name: "Riverside Food Bank",
    slug: "riverside",
    published: true,
    fund_opt_in: true,
  }))!.id;
  other_npo = (await seed_npo(db(), {
    registration_number: "93-0000001",
    name: "Eastgate Shelter",
    slug: "eastgate",
    published: true,
    fund_opt_in: true,
  }))!.id;
  maren = (await seed_user(db(), "maren@test.com", "Maren", "Osei"))!.id;
  devon = (await seed_user(db(), "devon@test.com", "Devon", "Achterberg"))!.id;
  const i = (await seed_user(db(), "ines@test.com", "Ines", "Calder"))!;
  const b = (await seed_user(db(), "bo@test.com", "Bo", "Lind"))!;
  ines = { id: i.id, name: "Ines Calder" };
  bo = { id: b.id, name: "Bo Lind" };
});

describe("the nonprofits to choose from", () => {
  const choices = async () => {
    const found = await sc_npo_choices({ user_id: maren, query: "", page: 1 });
    return { names: found.items.map((n) => n.name), total: found.total };
  };

  test("are all open while none has its own site", async () => {
    expect(await choices()).toEqual({
      names: ["Eastgate Shelter", "Riverside Food Bank"],
      total: 2,
    });
    expect((await sc_npo(npo))?.open).toBe(true);
  });

  test.each(SITES)(
    "leave out one whose own site is %s, and it reads as not open",
    async (_, site) => {
      await host(npo, site);
      expect(await choices()).toEqual({
        names: ["Eastgate Shelter"],
        total: 1,
      });
      expect((await sc_npo(npo))?.open).toBe(false);
      expect((await sc_npo(other_npo))?.open).toBe(true);
    }
  );
});

describe("a draft", () => {
  test("saves a new version and can move to another nonprofit", async () => {
    const id = await sc_create({
      npo_id: npo,
      supporter_id: maren,
      page: blank("A"),
    });
    expect(await sc_save(maren, id, page({ name: "B" }), other_npo)).toBe("ok");
    expect(await stored(id)).toMatchObject({
      state: "draft",
      npo_id: other_npo,
      page: { name: "B", slug: "winter-meals" },
    });
  });

  test("is out of another supporter's reach", async () => {
    const id = await sc_create({
      npo_id: npo,
      supporter_id: maren,
      page: page(),
    });
    expect(await sc_save(devon, id, page({ name: "Mine" }))).toBe("refused");
    expect(await sc_send(devon, id, page({ name: "Mine" }))).toBe("refused");
    expect(await stored(id)).toMatchObject({
      state: "draft",
      page: { name: "Winter Meals" },
    });
  });
});

describe("a page to send", () => {
  const check = (over: object) =>
    safeParse(supporter_page_to_send, { ...page(), ...over });

  afterEach(() => {
    vi.useRealTimers();
  });

  test("is taken as written when it is complete", () => {
    expect(check({}).output).toEqual(page());
  });

  test.each([
    ["a photo that isn't https", { banner: "http://img.co/a.png" }, LINK],
    [
      "a video that isn't a web link",
      { videos: ["javascript:alert(1)"] },
      LINK,
    ],
    ["both kinds of goal", { target_smart: true }, "Choose one kind of goal."],
  ])("is refused with %s", (_, over, message) => {
    expect(check(over).issues?.map((x) => x.message)).toEqual([message]);
  });

  test("ends tomorrow at the earliest", () => {
    vi.useFakeTimers({ toFake: ["Date"], now: new Date("2027-01-15T09:00Z") });
    const ends = (day: string) => check({ ends_at: `${day}T23:59:59.999Z` });
    expect(ends("2027-01-15").issues?.map((x) => x.message)).toEqual([
      "Pick a date after today.",
    ]);
    expect(ends("2027-01-16").success).toBe(true);
  });
});

describe("a first send", () => {
  test("waits, holding the page as sent, with nothing in campaigns", async () => {
    const { id, request_id } = await waiting();
    expect(await stored(id)).toMatchObject({
      state: "waiting",
      page: page(),
      request_id,
      sent_at: expect.stringMatching(/^\d{4}-\d{2}-\d{2}T/),
    });
    expect(await db().select().from(campaigns)).toEqual([]);
    expect(await campaign_public("riverside", "winter-meals")).toBeUndefined();
  });

  test("can't be saved over or sent again while it waits", async () => {
    const { id, request_id } = await waiting();
    const edit = page({ name: "Edited" });
    expect(await sc_save(maren, id, edit)).toBe("refused");
    expect(await sc_send(maren, id, edit)).toBe("refused");
    expect(await stored(id)).toMatchObject({
      page: { name: "Winter Meals" },
      request_id,
    });
  });

  test.each([
    ["takes no supporter campaigns", { fund_opt_in: false }],
    ["is not published", { published: false }],
  ])("is refused while the nonprofit %s", async (_, set) => {
    const id = await sc_create({
      npo_id: npo,
      supporter_id: maren,
      page: page(),
    });
    await db().update(npos).set(set).where(eq(npos.id, npo));
    expect(await sc_send(maren, id, page())).toBe("npo_closed");
    expect((await stored(id)).state).toBe("draft");
  });

  test.each(SITES)(
    "is refused while the nonprofit's own site is %s, and stays a draft",
    async (_, site) => {
      const id = await sc_create({
        npo_id: npo,
        supporter_id: maren,
        page: page(),
      });
      await host(npo, site);
      expect(await sc_send(maren, id, page())).toBe("npo_closed");
      expect(await stored(id)).toMatchObject({
        state: "draft",
        page: page(),
        request_id: null,
        sent_at: null,
      });
    }
  );

  test("goes to a nonprofit with no site while another has one", async () => {
    await host(other_npo);
    const { id } = await waiting();
    expect((await stored(id)).state).toBe("waiting");
  });

  test("is refused when its end date has passed", async () => {
    const p = page({ ends_at: "2020-01-31T23:59:59.999Z" });
    const id = await sc_create({ npo_id: npo, supporter_id: maren, page: p });
    expect(await sc_send(maren, id, p)).toBe("refused");
  });

  test("is refused a link another waiting request asks for, in any case", async () => {
    await waiting();
    const p = page({ slug: "Winter-Meals" });
    const id = await sc_create({ npo_id: npo, supporter_id: devon, page: p });
    expect(await sc_send(devon, id, p)).toBe("slug_taken");
    // the same link is free at another nonprofit
    await sc_save(devon, id, p, other_npo);
    expect(await sc_send(devon, id, p)).toHaveProperty("request_id");
  });

  test("is refused a link one of the nonprofit's own campaigns has", async () => {
    await own_campaign("own", "winter-meals");
    const id = await sc_create({
      npo_id: npo,
      supporter_id: maren,
      page: page(),
    });
    expect(await sc_send(maren, id, page())).toBe("slug_taken");
  });
});

const own_campaign = (id: string, slug: string) =>
  campaign_create({
    id,
    owner_npo_id: npo,
    creator_id: ines.id,
    name: id,
    slug,
    campaign_type: null,
    description_pt: "[]",
    banner: null,
    logo: null,
    videos: [],
    ends_at: null,
    donate_methods: null,
    donate_frequencies: null,
    increments: null,
    target: undefined,
    hide_bg_tip: false,
    program_id: null,
    program_name: null,
  });

describe("the nonprofit's own link check", () => {
  test("counts a waiting request, not a draft, and only at that nonprofit", async () => {
    await sc_create({
      npo_id: npo,
      supporter_id: devon,
      page: page({ slug: "drafted" }),
    });
    await waiting();
    expect(await campaign_slug_taken(npo, "WINTER-meals")).toBe(true);
    expect(await campaign_slug_taken(npo, "drafted")).toBe(false);
    expect(await campaign_slug_taken(other_npo, "winter-meals")).toBe(false);
  });
});

describe("withdraw", () => {
  test("turns a waiting page back into a draft that keeps the page", async () => {
    const { id } = await waiting();
    expect(await sc_withdraw(devon, id)).toBe("refused");
    expect(await sc_withdraw(maren, id)).toBe("ok");
    expect(await stored(id)).toMatchObject({
      state: "draft",
      page: page(),
      request_id: null,
      sent_at: null,
    });
    expect(await sc_withdraw(maren, id)).toBe("refused");
  });

  test("discards waiting changes and leaves the live page", async () => {
    const { id } = await changed({ name: "Bigger" });
    expect(await sc_withdraw(maren, id)).toBe("ok");
    expect(await stored(id)).toMatchObject({
      state: "approved",
      page: null,
      request_id: null,
    });
    expect((await live_row(id))?.name).toBe("Winter Meals");
  });
});

describe("approve", () => {
  test("puts the page live as the supporter's, following the nonprofit's settings", async () => {
    const { id, request_id } = await waiting();
    expect(await approve(id, request_id)).toEqual({
      kind: "campaign",
      name: "Winter Meals",
    });
    expect(await live_row(id)).toMatchObject({
      owner_npo_id: npo,
      creator_id: maren,
      name: "Winter Meals",
      slug: "winter-meals",
      description_pt: story("Hot food"),
      description_v2: "Hot food",
      videos: ["https://youtu.be/abc"],
      banner: "https://img.co/hero.png",
      status: "live",
      published_at: expect.stringMatching(/^\d{4}-/),
      ends_at: LATER,
      increments: [{ value: "20", label: "One full box" }],
      target_number: 4000,
      target_smart: null,
      campaign_type: null,
      logo: null,
      donate_methods: null,
      donate_frequencies: null,
      hide_bg_tip: false,
      program_id: null,
    });
    expect(await stored(id)).toMatchObject({
      state: "approved",
      page: null,
      request_id: null,
      sent_at: null,
    });
    const members = await db().select().from(campaign_members);
    expect(members).toEqual([{ campaign_id: id, npo_id: npo, position: 0 }]);
    const shown = await campaign_live_for_npo(npo);
    expect(shown.map((c) => c.id)).toEqual([id]);
  });

  test("records who approved which version beside which sentence, once per approval", async () => {
    const { id, request_id } = await waiting();
    await approve(id, request_id);
    const [first] = await approvals(id);
    expect(first).toEqual({
      id: expect.stringMatching(/^[0-9a-f-]{36}$/),
      campaign_id: id,
      npo_id: npo,
      kind: "campaign",
      approved_by: ines.id,
      approver_name: "Ines Calder",
      approved_at: expect.stringMatching(/^\d{4}-/),
      request_id,
      page: page(),
      statement: STATEMENT,
    });

    const next = page({ name: "Winter Meals for All", target_number: 6000 });
    const sent = (await sc_send(maren, id, next)) as { request_id: string };
    expect(
      await sc_approve({
        npo_id: npo,
        id,
        request_id: sent.request_id,
        admin: bo,
        statement: "Changes sentence.",
      })
    ).toEqual({ kind: "changes", name: "Winter Meals for All" });
    const both = await approvals(id);
    expect(both).toHaveLength(2);
    expect(both[0]).toEqual(first);
    expect(both[1]).toMatchObject({
      kind: "changes",
      approver_name: "Bo Lind",
      page: next,
      statement: "Changes sentence.",
    });
  });

  test("of changes replaces the live page and keeps its link and first publish date", async () => {
    const { id, request_id } = await changed({
      name: "Bigger",
      target_number: null,
      target_smart: true,
      banner: null,
      ends_at: null,
      increments: [],
    });
    const before = await live_row(id);
    await approve(id, request_id);
    expect(await live_row(id)).toMatchObject({
      name: "Bigger",
      slug: "winter-meals",
      target_number: null,
      target_smart: true,
      banner: null,
      ends_at: null,
      increments: [],
      published_at: before!.published_at,
      status: "live",
    });
  });

  test("by a second admin names the first and adds none", async () => {
    const { id, request_id } = await waiting();
    const answers = await Promise.all([
      approve(id, request_id, ines),
      approve(id, request_id, bo),
    ]);
    expect(answers).toEqual([
      { kind: "campaign", name: "Winter Meals" },
      { already: "Ines Calder" },
    ]);
    expect(await approvals(id)).toHaveLength(1);
  });

  test("of a withdrawn request says so, even once a new one waits", async () => {
    const { id, request_id } = await waiting();
    await sc_withdraw(maren, id);
    expect(await approve(id, request_id)).toBe("withdrawn");
    await sc_send(maren, id, page({ name: "Second try" }));
    expect(await approve(id, request_id)).toBe("withdrawn");
    expect(await db().select().from(campaigns)).toEqual([]);
  });

  test("is refused to another nonprofit", async () => {
    const { id, request_id } = await waiting();
    expect(
      await sc_approve({
        npo_id: other_npo,
        id,
        request_id,
        admin: ines,
        statement: STATEMENT,
      })
    ).toBe("refused");
    expect((await stored(id)).state).toBe("waiting");
  });

  test("is refused a link the nonprofit has taken since", async () => {
    const { id, request_id } = await waiting();
    await own_campaign("own", "winter-meals");
    expect(await approve(id, request_id)).toBe("slug_taken");
    expect((await stored(id)).state).toBe("waiting");
    expect(await approvals(id)).toEqual([]);
  });

  test("goes through after the nonprofit stops taking new ones", async () => {
    const { id, request_id } = await waiting();
    await db().update(npos).set({ fund_opt_in: false }).where(eq(npos.id, npo));
    expect(await approve(id, request_id)).toHaveProperty("kind", "campaign");
    // and a live page still takes changes
    expect(await sc_send(maren, id, page({ name: "New" }))).toHaveProperty(
      "request_id"
    );
  });

  test("is refused once the page's end date has passed", async () => {
    const { id, request_id } = await waiting();
    await db()
      .update(supporter_campaigns)
      .set({ page: page({ ends_at: "2020-01-31T23:59:59.999Z" }) })
      .where(eq(supporter_campaigns.id, id));
    expect(await approve(id, request_id)).toBe("refused");
    expect(await live_row(id)).toBeUndefined();
  });
});

describe("changes to a live page", () => {
  test("wait beside a public page that stays as approved", async () => {
    const id = await live();
    const before = await campaign_public("riverside", "winter-meals");
    const sent = await sc_send(maren, id, page({ name: "Bigger" }));
    expect(sent).toHaveProperty("request_id");
    expect(await stored(id)).toMatchObject({
      state: "approved",
      page: { name: "Bigger" },
    });
    expect(await campaign_public("riverside", "winter-meals")).toEqual(before);
    expect(before?.name).toBe("Winter Meals");
  });

  test("are still sent once the nonprofit has its own site", async () => {
    const id = await live();
    await host(npo);
    const sent = await sc_send(maren, id, page({ name: "Bigger" }));
    expect(sent).toHaveProperty("request_id");
    expect(await stored(id)).toMatchObject({
      state: "approved",
      page: { name: "Bigger" },
      ...(sent as { request_id: string }),
    });
  });

  test("are not sent when nothing differs", async () => {
    const id = await live();
    expect(await sc_send(maren, id, page())).toBe("unchanged");
    expect((await stored(id)).request_id).toBeNull();
  });

  test("of only the story reach the nonprofit, and the page once approved", async () => {
    const id = await live();
    const next = page({ story: story("Warm food"), story_text: "Warm food" });
    const sent = await sc_send(maren, id, next);
    expect(sent).toHaveProperty("request_id");
    await approve(id, (sent as { request_id: string }).request_id);
    expect(await live_row(id)).toMatchObject({
      description_pt: story("Warm food"),
      description_v2: "Warm food",
    });
  });

  test("can't move the link, be saved as a draft, or be sent twice", async () => {
    const id = await live();
    expect(await sc_send(maren, id, page({ slug: "elsewhere" }))).toBe(
      "refused"
    );
    expect(await sc_save(maren, id, page({ name: "Draft" }))).toBe("refused");
    await sc_send(maren, id, page({ name: "One" }));
    expect(await sc_send(maren, id, page({ name: "Two" }))).toBe("refused");
    expect((await stored(id)).page?.name).toBe("One");
  });

  test("are refused once the campaign has ended by date", async () => {
    const waiting_changes = await changed({ name: "Bigger" });
    await pass_end_date(waiting_changes.id);
    expect(await approve(waiting_changes.id, waiting_changes.request_id)).toBe(
      "refused"
    );
    await sc_withdraw(maren, waiting_changes.id);
    expect(
      await sc_send(maren, waiting_changes.id, page({ name: "Late" }))
    ).toBe("refused");
  });
});

const decline = (id: string, request_id: string, message: string | null = "") =>
  sc_decline({ npo_id: npo, id, request_id, message });

const end_by_npo = (id: string, message: string | null = "") =>
  sc_end_by_npo({ npo_id: npo, id, message });

describe("decline", () => {
  test("keeps the page for the supporter, with the nonprofit's message", async () => {
    const { id, request_id } = await waiting();
    expect(await decline(id, request_id, "  Shorter,\r\nplease. ")).toEqual({
      kind: "campaign",
      name: "Winter Meals",
    });
    expect(await stored(id)).toMatchObject({
      state: "declined",
      page: page(),
      request_id: null,
      sent_at: null,
      last_answer: {
        kind: "declined",
        message: "Shorter,\nplease.",
        at: expect.stringMatching(/^\d{4}-/),
      },
    });
    expect(await db().select().from(campaigns)).toEqual([]);
  });

  test("takes only spaces as no message and refuses more than 500 characters", async () => {
    const { id, request_id } = await waiting();
    expect(await decline(id, request_id, "x".repeat(501))).toBe("refused");
    expect((await stored(id)).state).toBe("waiting");
    await decline(id, request_id, " \n ");
    expect((await stored(id)).last_answer?.message).toBeNull();
  });

  test("counts a posted line break as one of the 500 characters", async () => {
    const { id, request_id } = await waiting();
    const lines = (br: string) => `${"x".repeat(249)}${br}${"y".repeat(250)}`;
    expect(await decline(id, request_id, lines("\r\n"))).toHaveProperty("kind");
    expect((await stored(id)).last_answer?.message).toBe(lines("\n"));
  });

  test("leaves a page that can be edited, stays declined, and is sent again", async () => {
    const { id, request_id } = await waiting();
    await decline(id, request_id, "No");
    expect(await sc_save(maren, id, page({ name: "Better" }))).toBe("ok");
    expect(await stored(id)).toMatchObject({
      state: "declined",
      page: { name: "Better" },
      last_answer: { message: "No" },
    });
    const again = await sc_send(maren, id, page({ name: "Better" }));
    expect(again).toHaveProperty("request_id");
    expect(again).not.toHaveProperty("request_id", request_id);
    expect(await stored(id)).toMatchObject({
      state: "waiting",
      last_answer: null,
    });
  });

  test("moved to another nonprofit is a draft without the answer", async () => {
    const { id, request_id } = await waiting();
    await decline(id, request_id, "No");
    await sc_save(maren, id, page(), other_npo);
    expect(await stored(id)).toMatchObject({
      state: "draft",
      npo_id: other_npo,
      last_answer: null,
    });
  });

  test("of changes discards them and keeps the live page", async () => {
    const { id, request_id } = await changed({ name: "Bigger" });
    expect(await decline(id, request_id, "Keep the name")).toEqual({
      kind: "changes",
      name: "Winter Meals",
    });
    expect(await stored(id)).toMatchObject({
      state: "approved",
      page: null,
      request_id: null,
      last_answer: { kind: "changes_declined", message: "Keep the name" },
    });
    expect(await live_row(id)).toMatchObject({
      name: "Winter Meals",
      status: "live",
    });
    expect(await sc_dismiss_answer(devon, id)).toBe("refused");
    expect(await sc_dismiss_answer(maren, id)).toBe("ok");
    expect((await stored(id)).last_answer).toBeNull();
  });

  test("of a whole page can't be dismissed", async () => {
    const { id, request_id } = await waiting();
    await decline(id, request_id, "No");
    expect(await sc_dismiss_answer(maren, id)).toBe("refused");
    expect((await stored(id)).last_answer?.message).toBe("No");
  });

  test("gives the same answers as an approval when the request is gone", async () => {
    const approved = await waiting();
    await approve(approved.id, approved.request_id);
    expect(await decline(approved.id, approved.request_id, "No")).toEqual({
      already: "Ines Calder",
    });
    expect(await stored(approved.id)).toMatchObject({
      state: "approved",
      last_answer: null,
    });
    const withdrawn = await waiting({ slug: "two" });
    await sc_withdraw(maren, withdrawn.id);
    expect(await decline(withdrawn.id, withdrawn.request_id)).toBe("withdrawn");
    const declined = await waiting({ slug: "three" });
    await decline(declined.id, declined.request_id);
    expect(await decline(declined.id, declined.request_id)).toBe("declined");
    expect(await approve(declined.id, declined.request_id)).toBe("declined");
  });

  test("with an old link leaves the newer request waiting", async () => {
    const { id, request_id: old } = await waiting();
    await sc_withdraw(maren, id);
    const again = await sc_send(maren, id, page({ name: "Second try" }));
    const { request_id } = again as { request_id: string };
    expect(await decline(id, old, "No")).toBe("withdrawn");
    expect(await stored(id)).toMatchObject({
      state: "waiting",
      page: { name: "Second try" },
      request_id,
      last_answer: null,
    });
  });

  test("still answers its link after the page is sent again or withdrawn", async () => {
    const { id, request_id: first } = await waiting();
    await decline(id, first, "No");
    const again = await sc_send(maren, id, page({ name: "Second try" }));
    const { request_id: second } = again as { request_id: string };
    expect(await approve(id, first)).toBe("declined");
    expect(await sc_get_for_npo(npo, id, first)).toMatchObject({
      status: "waiting",
      stale: "declined",
    });
    await sc_withdraw(maren, id);
    expect(await sc_get_for_npo(npo, id, first)).toMatchObject({
      status: "hidden",
      stale: "declined",
    });
    expect(await sc_get_for_npo(npo, id, second)).toMatchObject({
      status: "hidden",
      stale: "withdrawn",
    });
  });

  test("of changes still answers its link once dismissed, and only its own", async () => {
    const { id, request_id: withdrawn } = await changed({ name: "Bigger" });
    await sc_withdraw(maren, id);
    const sent = await sc_send(maren, id, page({ name: "Biggest" }));
    const { request_id: declined } = sent as { request_id: string };
    await decline(id, declined);
    expect(await decline(id, withdrawn)).toBe("withdrawn");
    await sc_dismiss_answer(maren, id);
    expect(await decline(id, declined)).toBe("declined");
    expect(await sc_get_for_npo(npo, id, declined)).toMatchObject({
      status: "live",
      stale: "declined",
    });
  });

  test("is refused to another nonprofit", async () => {
    const { id, request_id } = await waiting();
    expect(
      await sc_decline({ npo_id: other_npo, id, request_id, message: null })
    ).toBe("refused");
    expect((await stored(id)).state).toBe("waiting");
  });
});

describe("end", () => {
  test("by the nonprofit is final, keeps its message and discards waiting changes", async () => {
    const { id, request_id } = await changed({ name: "Bigger" });
    expect(await end_by_npo(id, " Fully funded.\n\nThank you ")).toEqual({
      name: "Winter Meals",
    });
    expect(await stored(id)).toMatchObject({
      state: "approved",
      page: null,
      request_id: null,
      ended_at: expect.stringMatching(/^\d{4}-/),
      ended_by: "npo",
      ended_message: "Fully funded.\n\nThank you",
    });
    const row = await campaign_by_id(id);
    expect(row).toMatchObject({ status: "ended", name: "Winter Meals" });
    expect(campaign_accepts(row!, new Date())).toBe(false);

    expect(await approve(id, request_id)).toBe("refused");
    expect(await decline(id, request_id)).toBe("refused");
    expect(await sc_send(maren, id, page({ name: "More" }))).toBe("refused");
    expect(await sc_save(maren, id, page({ name: "More" }))).toBe("refused");
    expect(await sc_withdraw(maren, id)).toBe("refused");
    expect(await sc_end_by_supporter(maren, id)).toBe("refused");
    expect(await stored(id)).toMatchObject({ ended_by: "npo" });
    expect(await approvals(id)).toHaveLength(1);
  });

  test("by the supporter records them, with no message", async () => {
    const id = await live();
    expect(await sc_end_by_supporter(devon, id)).toBe("refused");
    expect(await sc_end_by_supporter(maren, id)).toEqual({
      name: "Winter Meals",
    });
    expect(await stored(id)).toMatchObject({
      ended_by: "supporter",
      ended_message: null,
    });
    expect((await live_row(id))?.status).toBe("ended");
  });

  test("is refused before approval, past the end date, with a long message, and to another nonprofit", async () => {
    const { id: unapproved } = await waiting({ slug: "waiting" });
    expect(await end_by_npo(unapproved)).toBe("refused");
    expect(await sc_end_by_supporter(maren, unapproved)).toBe("refused");
    const id = await live();
    expect(await end_by_npo(id, "x".repeat(501))).toBe("refused");
    expect(await sc_end_by_npo({ npo_id: other_npo, id, message: null })).toBe(
      "refused"
    );
    await pass_end_date(id);
    expect(await end_by_npo(id)).toBe("refused");
    expect((await stored(id)).ended_at).toBeNull();
  });
});

const NPO = () => ({
  id: npo,
  name: "Riverside Food Bank",
  slug: "riverside",
  logo: null,
  image: null,
  fund_opt_in: true,
  published: true,
});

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

describe("the supporter's own view", () => {
  test("of a draft holds the page and the nonprofit, and no campaign", async () => {
    const id = await sc_create({
      npo_id: npo,
      supporter_id: maren,
      page: blank("Read-a-Thon"),
    });
    expect(await sc_get_for_supporter(maren, id)).toEqual({
      id,
      status: "draft",
      page: blank("Read-a-Thon"),
      changes: null,
      request_id: null,
      sent_at: null,
      last_answer: null,
      ended: null,
      campaign: null,
      donors: 0,
      npo: NPO(),
      supporter: {
        name: "Maren Osei",
        first_name: "Maren",
        email: "maren@test.com",
      },
      created_at: expect.stringMatching(/^\d{4}-/),
      updated_at: expect.stringMatching(/^\d{4}-/),
    });
    expect(await sc_get_for_supporter(devon, id)).toBeUndefined();
  });

  test("of a stored page that lacks fields reads them as empty, beside the others", async () => {
    const id = await sc_create({
      npo_id: npo,
      supporter_id: maren,
      page: { name: "Old" } as ISupporterPage,
    });
    const { id: other } = await waiting();
    const rows = await sc_list_for_supporter(maren);
    expect(rows.map((r) => [r.id, r.page])).toEqual([
      [id, blank("Old")],
      [other, page()],
    ]);
  });

  test("of a live page carries its totals and, apart, the changes that wait", async () => {
    const { id } = await changed({ name: "Bigger" });
    await gift(id, "a@test.com", 100);
    await gift(id, "a@test.com", 50);
    await gift(id, "b@test.com", 30);
    expect(await sc_get_for_supporter(maren, id)).toMatchObject({
      status: "changes_waiting",
      page: { ...page(), ends_at: expect.stringMatching(/^2099-01-31T23:59/) },
      changes: page({ name: "Bigger" }),
      campaign: { id, name: "Winter Meals", raised: 180, target: "4000" },
      donors: 2,
    });
  });

  test("of a declined page holds the answer", async () => {
    const { id, request_id } = await waiting();
    await decline(id, request_id, "No");
    expect(await sc_get_for_supporter(maren, id)).toMatchObject({
      status: "declined",
      page: page(),
      last_answer: { kind: "declined", message: "No" },
    });
  });

  test("of an ended page says who ended it and why", async () => {
    const id = await live();
    await end_by_npo(id, "Thanks");
    const { ended_at } = await stored(id);
    expect(await sc_get_for_supporter(maren, id)).toMatchObject({
      status: "ended",
      ended: { at: ended_at, by: "npo", message: "Thanks" },
    });
  });

  test("of a page past its end date reads as ended, its changes gone", async () => {
    const { id } = await changed({ name: "Bigger" });
    await pass_end_date(id);
    const row = await sc_get_for_supporter(maren, id);
    expect(row).toMatchObject({
      status: "ended",
      changes: null,
      request_id: null,
      sent_at: null,
      ended: { by: "date", message: null },
    });
    expect(new Date(row!.ended!.at).toISOString()).toBe(
      "2020-01-31T23:59:59.999Z"
    );
  });

  test("lists what needs the supporter first, newest first within each", async () => {
    const ended = await live({ slug: "ended" });
    await sc_end_by_supporter(maren, ended);
    const on = await live({ slug: "live" });
    const changes = await live({ slug: "changes" });
    await sc_send(maren, changes, page({ slug: "changes", name: "New" }));
    const { id: sent } = await waiting({ slug: "sent" });
    const drafts: string[] = [];
    for (const [name, at] of [
      ["Old", "2026-01-01T00:00:00.000Z"],
      ["New", "2026-02-01T00:00:00.000Z"],
    ] as const) {
      const id = await sc_create({
        npo_id: npo,
        supporter_id: maren,
        page: blank(name),
      });
      await db()
        .update(supporter_campaigns)
        .set({ created_at: at })
        .where(eq(supporter_campaigns.id, id));
      drafts.push(id);
    }
    const no = await waiting({ slug: "no" });
    await decline(no.id, no.request_id);
    await sc_create({ npo_id: npo, supporter_id: devon, page: blank("Not") });

    const rows = await sc_list_for_supporter(maren);
    expect(rows.map((r) => [r.id, r.status])).toEqual([
      [no.id, "declined"],
      [drafts[1], "draft"],
      [drafts[0], "draft"],
      [sent, "waiting"],
      [changes, "changes_waiting"],
      [on, "live"],
      [ended, "ended"],
    ]);
  });
});

describe("the nonprofit's view", () => {
  test("of a waiting request shows the page and who asks", async () => {
    const { id, request_id } = await waiting();
    const row = await sc_get_for_npo(npo, id, request_id);
    expect(row).toMatchObject({
      status: "waiting",
      stale: null,
      page: page(),
      request_id,
      sent_at: expect.stringMatching(/^\d{4}-/),
      supporter: { name: "Maren Osei", email: "maren@test.com" },
    });
    expect(await sc_get_for_npo(other_npo, id, request_id)).toBeUndefined();
  });

  test("never holds a withdrawn or declined page, only what became of it", async () => {
    const one = await waiting();
    await sc_withdraw(maren, one.id);
    expect(await sc_get_for_npo(npo, one.id, one.request_id)).toEqual({
      status: "hidden",
      stale: "withdrawn",
      supporter: { name: "Maren Osei" },
    });
    const two = await waiting({ slug: "two" });
    await decline(two.id, two.request_id);
    expect(await sc_get_for_npo(npo, two.id)).toEqual({
      status: "hidden",
      stale: "declined",
      supporter: { name: "Maren Osei" },
    });
  });

  test("of an old link names who approved it, or says it was withdrawn", async () => {
    const { id, request_id } = await waiting();
    await approve(id, request_id);
    expect(await sc_get_for_npo(npo, id, request_id)).toMatchObject({
      status: "live",
      stale: { already: "Ines Calder" },
    });
    const changes = await sc_send(maren, id, page({ name: "New" }));
    await sc_withdraw(maren, id);
    const { request_id: old } = changes as { request_id: string };
    expect(await sc_get_for_npo(npo, id, old)).toMatchObject({
      status: "live",
      stale: "withdrawn",
    });
    expect(await sc_get_for_npo(npo, id)).toMatchObject({ stale: null });
  });

  test("leaves out what was written to the supporter", async () => {
    const { id, request_id } = await changed({ name: "Bigger" });
    await decline(id, request_id, "For Maren only");
    expect(await sc_get_for_npo(npo, id)).not.toHaveProperty("last_answer");
    await end_by_npo(id, "For Maren only");
    const row = await sc_get_for_npo(npo, id);
    expect(row).toMatchObject({ status: "ended", ended: { by: "npo" } });
    expect(JSON.stringify([row, await sc_list_for_npo(npo)])).not.toContain(
      "For Maren only"
    );
  });

  test("lists each campaign once, requests newest sent first", async () => {
    const ended = await live({ slug: "ended" });
    await end_by_npo(ended);
    const by_date = await live({ slug: "by-date" });
    await sc_send(maren, by_date, page({ slug: "by-date", name: "Late" }));
    await pass_end_date(by_date);
    const on = await live({ slug: "live" }, devon);
    const first = await waiting({ slug: "first" });
    const changes = await live({ slug: "changes" });
    await sc_send(maren, changes, page({ slug: "changes", name: "New" }));
    await db()
      .update(supporter_campaigns)
      .set({ sent_at: "2026-01-01T00:00:00.000Z" })
      .where(eq(supporter_campaigns.id, first.id));
    const gone = await waiting({ slug: "gone" });
    await sc_withdraw(maren, gone.id);

    const {
      to_review,
      live: running,
      ended: over,
    } = await sc_list_for_npo(npo);
    expect(to_review.map((r) => [r.id, r.status])).toEqual([
      [changes, "changes_waiting"],
      [first.id, "waiting"],
    ]);
    expect(running.map((r) => [r.id, r.supporter.name])).toEqual([
      [on, "Devon Achterberg"],
    ]);
    expect(over.map((r) => r.id)).toEqual([ended, by_date]);
    expect(await sc_waiting_count(npo)).toBe(2);
    expect(await sc_waiting_count(other_npo)).toBe(0);
    expect(await sc_list_for_npo(other_npo)).toEqual({
      to_review: [],
      live: [],
      ended: [],
    });
  });
});

describe("the public page", () => {
  test("names the supporter and the ending, nothing else about them", async () => {
    const id = await live();
    expect(await sc_for_public(id)).toEqual({
      supporter_name: "Maren Osei",
      ended_at: null,
      ended_by: null,
    });
    await end_by_npo(id, "Private");
    expect(await sc_for_public(id)).toEqual({
      supporter_name: "Maren Osei",
      ended_at: (await stored(id)).ended_at,
      ended_by: "npo",
    });
    const dated = await live({ slug: "dated" });
    await pass_end_date(dated);
    expect(await sc_for_public(dated)).toMatchObject({ ended_by: "date" });
  });

  test("has nothing for the nonprofit's own campaign or a waiting page", async () => {
    await own_campaign("own", "own");
    expect(await sc_for_public("own")).toBeUndefined();
    expect(await sc_for_public((await waiting()).id)).toBeUndefined();
  });
});

describe("the nonprofit's own campaign functions", () => {
  test("list and count only its own", async () => {
    await own_campaign("own", "own");
    await campaign_publish(npo, "own");
    const id = await live();
    expect((await campaign_list(npo)).map((c) => c.id)).toEqual(["own"]);
    expect(await campaign_count(npo)).toBe(1);
    expect(await campaign_live_count(npo)).toBe(1);
    expect((await campaign_get(npo, "own"))?.id).toBe("own");
    expect(await campaign_get(npo, id)).toBeUndefined();
    // donors see both
    const shown = await campaign_live_for_npo(npo);
    expect(shown.map((c) => c.id).sort()).toEqual([id, "own"].sort());
    expect((await campaign_by_id(id))?.creator_name).toBe("Maren Osei");
  });

  test("change nothing on a supporter campaign", async () => {
    const id = await live();
    const before = await live_row(id);
    expect(await campaign_update(npo, id, { name: "Taken over" })).toBe(
      "missing"
    );
    expect(await campaign_publish(npo, id)).toBe(false);
    expect(await campaign_first_publish(npo, id, null)).toBe(false);
    expect(await campaign_end(npo, id)).toBe(false);
    expect(await campaign_delete(npo, id)).toBe(false);
    expect(await live_row(id)).toEqual(before);
  });
});

describe("the connector", () => {
  const url = (search = "") =>
    new URL(`https://api.test/connector/v1${search}`);
  const conn = () => db() as unknown as DbOrTx;

  test("reads and offers photo links for the nonprofit's own campaigns only", async () => {
    await own_campaign("own", "own");
    await campaign_publish(npo, "own");
    const id = await live();
    await gift("own", "a@test.com", 10);
    await gift(id, "b@test.com", 20);

    const listed = await (await list_campaigns(conn(), npo, url())).json();
    expect(listed.data.map((c: { id: string }) => c.id)).toEqual(["own"]);

    expect((await get_campaign(conn(), npo, "own", url())).status).toBe(200);
    expect((await get_campaign(conn(), npo, id, url())).status).toBe(404);
    expect(
      (await list_donations(conn(), npo, url(`?campaign_id=${id}`))).status
    ).toBe(404);

    // the gift itself is the nonprofit's, so it lists, naming no campaign
    const gifts = await (await list_donations(conn(), npo, url())).json();
    expect(
      gifts.data
        .map((g: { campaign_id: string | null }) => g.campaign_id)
        .sort()
    ).toEqual(["own", null].sort());
    const results = await (await get_results(conn(), npo, url())).json();
    expect(results).toMatchObject({
      gift_count: 2,
      campaigns: [{ id: "own", gift_count: 1 }],
    });

    expect(await issue_photo_link(conn(), npo, "own")).toHaveProperty("token");
    expect(await issue_photo_link(conn(), npo, id)).toBeNull();
  });
});

describe("the star", () => {
  const stars = async () => {
    const [row] = await db()
      .select({
        fund: npos.featured_fund_id,
        campaign: npos.featured_campaign_id,
      })
      .from(npos)
      .where(eq(npos.id, npo));
    return row;
  };

  test("is one per nonprofit, across funds and supporter campaigns", async () => {
    await seed_fund(db(), {
      id: "fund",
      npo_owner: npo,
      creator_id: ines.id,
      members: [npo],
    });
    const id = await live();
    await npo_set_featured_fund(npo, "fund", true);
    expect(await npo_set_featured_campaign(npo, id, true)).toBe(id);
    expect(await stars()).toEqual({ fund: null, campaign: id });
    expect(await npo_set_featured_fund(npo, "fund", true)).toBe("fund");
    expect(await stars()).toEqual({ fund: "fund", campaign: null });
    // off for one that has no star leaves the other's
    expect(await npo_set_featured_campaign(npo, id, false)).toBeNull();
    expect(await stars()).toEqual({ fund: "fund", campaign: null });
  });

  test("goes only to a live supporter campaign of that nonprofit", async () => {
    await own_campaign("own", "own");
    await campaign_publish(npo, "own");
    const { id: unapproved } = await waiting({ slug: "waiting" });
    const id = await live();
    for (const refused of ["own", unapproved, "missing"]) {
      expect(await npo_set_featured_campaign(npo, refused, true)).toBeNull();
    }
    expect(await npo_set_featured_campaign(other_npo, id, true)).toBeNull();
    await npo_set_featured_campaign(npo, id, true);
    await pass_end_date(id);
    const next = await live({ slug: "next" });
    await npo_set_featured_campaign(npo, next, true);
    expect(await npo_set_featured_campaign(npo, id, true)).toBe(next);
  });

  test("is cleared when the campaign ends or is unstarred", async () => {
    const id = await live();
    await npo_set_featured_campaign(npo, id, true);
    expect(await npo_set_featured_campaign(npo, id, false)).toBeNull();
    await npo_set_featured_campaign(npo, id, true);
    await sc_end_by_supporter(maren, id);
    expect(await stars()).toEqual({ fund: null, campaign: null });
  });
});
