import {
  afterAll,
  beforeAll,
  beforeEach,
  describe,
  expect,
  it,
  vi,
} from "vitest";
import { seed_npo, seed_user } from "$/__tests__/fixtures/funds";
import { doc_args } from "$/__tests__/fixtures/route-args";
import { user } from "$/pg/schema/auth";
import { campaigns, supporter_campaigns } from "$/pg/schema/campaign";
import { npos } from "$/pg/schema/npo";
import { user_npo_memberships } from "$/pg/schema/user";
import type { TestDb } from "$/pg/test-utils/pglite";

const test_db = vi.hoisted(() => ({ current: null as TestDb | null }));
const session_mock = vi.hoisted(() => ({ user: undefined as any }));
const clef_choices = vi.hoisted(() => vi.fn());
const notify_requested = vi.hoisted(() => vi.fn());
const limiter = vi.hoisted(() => ({ down: false }));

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

vi.mock("#/.server/auth", async () =>
  (await import("$/auth/test-utils")).make_auth_mock({
    session: session_mock,
    user_ctx: true,
  })
);
vi.mock("$/pg/queries/rate-limit", async (original) => {
  const real = await original<typeof import("$/pg/queries/rate-limit")>();
  return {
    ...real,
    rate_limit_take: async (
      ...args: Parameters<typeof real.rate_limit_take>
    ) => {
      if (limiter.down) throw new Error("down");
      return real.rate_limit_take(...args);
    },
  };
});
vi.mock("$/clef", () => ({ clef_choices }));
vi.mock("$/supporter-campaign-notices", () => ({ notify_requested }));

const { action } = await import("./api");
const { create_test_db } = await import("$/pg/test-utils/pglite");

const db = () => test_db.current!.db;

beforeAll(async () => {
  test_db.current = await create_test_db();
}, 30_000);

afterAll(async () => {
  await test_db.current?.client.close();
});

beforeEach(async () => {
  limiter.down = false;
  clef_choices.mockReset().mockResolvedValue(undefined);
  await db().delete(supporter_campaigns);
  await db().delete(campaigns);
  await db().delete(user_npo_memberships);
  await db().delete(npos);
  await db().delete(user);
  session_mock.user = await seed_user(db(), "ada@test.com", "Ada", "Lovell");
});

const open_npo = (over: Parameters<typeof seed_npo>[1] = {}) =>
  seed_npo(db(), { published: true, fund_opt_in: true, ...over });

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

const complete = {
  name: "Winter meals",
  slug: "winter-meals",
  story: story("Help us serve hot meals."),
  videos: [],
  banner: null,
  target_number: 4000,
  target_smart: null,
  ends_at: null,
  increments: [],
};

async function post(npo_id: number, body: Record<string, unknown>) {
  const request = new Request(`http://localhost/campaigns/new?npo=${npo_id}`, {
    method: "POST",
    body: JSON.stringify(body),
  });
  const res: any = await action({
    ...doc_args(request),
    params: {},
    context: new Map(),
  } as any);
  return {
    status: res.init?.status ?? res.status ?? 200,
    data: res.data,
    to: res.headers?.get?.("Location") as string | null | undefined,
  };
}

const rows = () => db().select().from(supporter_campaigns);

const verdict = (field: string, category: string) => ({
  verdict: { choice: "reject" },
  category: { choice: category },
  field: { choice: field },
});

describe("starting a campaign", () => {
  it("creates nothing for a nonprofit the person administers and opens its admin", async () => {
    const npo = await open_npo();
    await db()
      .insert(user_npo_memberships)
      .values({ user_id: session_mock.user.id, npo_id: npo.id });

    const res = await post(npo.id, { intent: "send", page: complete });

    expect(res).toMatchObject({
      status: 302,
      to: `/admin/${npo.id}/campaigns/new`,
    });
    expect(await rows()).toEqual([]);
  });

  it("saves a draft with only a name", async () => {
    const npo = await open_npo();

    const res = await post(npo.id, { intent: "save", page: { name: "Meals" } });

    const [row, ...more] = await rows();
    expect(more).toEqual([]);
    expect(row).toMatchObject({
      npo_id: npo.id,
      supporter_id: session_mock.user.id,
      state: "draft",
      page: { name: "Meals", slug: "", story: "" },
    });
    expect(res.to).toBe(`/dashboard/funds/${row!.id}/edit`);
    expect(clef_choices).not.toHaveBeenCalled();
  });

  it("refuses to save without a name", async () => {
    const npo = await open_npo();
    const res = await post(npo.id, { intent: "save", page: { name: " " } });
    expect(res).toMatchObject({
      status: 400,
      data: { errors: { name: "Enter a name for your campaign." } },
    });
    expect(await rows()).toEqual([]);
  });

  it("names every field that stops a send, and keeps no draft", async () => {
    const npo = await open_npo();

    const res = await post(npo.id, {
      intent: "send",
      page: {
        ...complete,
        name: "",
        slug: "",
        story: story("  "),
        target_number: 0,
        ends_at: "2020-01-01T23:59:59.999Z",
        increments: [{ value: "0", label: "" }],
      },
    });

    expect(res).toMatchObject({ status: 400 });
    expect(res.data.errors).toEqual({
      name: "Enter a name for your campaign.",
      slug: "Enter a campaign link.",
      story: "Write your story.",
      "goal.value": "Enter an amount above $0.",
      ends_at: "Pick a date after today.",
      "increments.0.value": "Enter an amount above $0.",
    });
    expect(await rows()).toEqual([]);
  });

  it("refuses a story over the limit", async () => {
    const npo = await open_npo();
    const res = await post(npo.id, {
      intent: "send",
      page: { ...complete, story: story("a".repeat(8001)) },
    });
    expect(res.data.errors).toEqual({
      story: "Keep your story under 8,000 characters.",
    });
  });

  it("sends a complete page, tells the nonprofit once and opens the campaign", async () => {
    const npo = await open_npo();

    const res = await post(npo.id, { intent: "send", page: complete });

    const [row, ...more] = await rows();
    expect(more).toEqual([]);
    expect(row).toMatchObject({ state: "waiting", npo_id: npo.id });
    expect(res.to).toBe(`/dashboard/funds/${row!.id}`);
    expect(notify_requested.mock.calls).toEqual([
      [{ campaign_id: row!.id, request_id: row!.request_id }],
    ]);
  });

  it("gives the check the name, the story and where its links and videos lead", async () => {
    const npo = await open_npo();
    const [block] = JSON.parse(complete.story);
    block.markDefs = [{ _type: "link", _key: "l", href: "https://shop.co/x" }];
    block.children[0].marks = ["l"];
    await post(npo.id, {
      intent: "send",
      page: {
        ...complete,
        story: JSON.stringify([block]),
        videos: ["https://youtu.be/dQw4w9WgXcQ"],
      },
    });
    expect(clef_choices.mock.calls[0]![0]).toEqual({
      name: "Winter meals",
      story:
        "Help us serve hot meals.\nhttps://shop.co/x\nhttps://youtu.be/dQw4w9WgXcQ",
    });
  });

  it.each([
    "https://uploads.test/u/photo-0123456789abcdef.png",
    "https://uploads.test/u/my%20photo-0123456789abcdef.SVG",
    "https://uploads.test/u/photo-0123456789abcdef",
  ])("takes a photo our upload stored: %s", async (banner) => {
    const npo = await open_npo();
    await post(npo.id, { intent: "send", page: { ...complete, banner } });
    expect(await rows()).toMatchObject([
      { state: "waiting", page: { banner } },
    ]);
  });

  it.each([
    "https://evil.test/u/photo-0123456789abcdef.png",
    "https://uploads.test/assets/app.png",
    "https://uploads.test/u/nested/photo.png",
  ])("refuses a photo from anywhere else: %s", async (banner) => {
    const npo = await open_npo();
    for (const intent of ["save", "send"]) {
      const res = await post(npo.id, { intent, page: { ...complete, banner } });
      expect(res).toMatchObject({
        status: 400,
        data: { errors: { banner: "failed to upload" } },
      });
    }
    expect(await rows()).toEqual([]);
  });

  describe("a story by hand", () => {
    const span = (text: string, marks: unknown[] = []) => ({
      _type: "span",
      _key: "s",
      text,
      marks,
    });
    const block = (children: unknown, markDefs: unknown = []) => ({
      _type: "block",
      _key: "a",
      style: "normal",
      markDefs,
      children,
    });
    const link = (_key: unknown, host: string) => ({
      _type: "link",
      _key,
      href: `https://${host}.test/`,
    });
    const send_story = async (blocks: unknown[], intent = "send") => {
      const npo = await open_npo({ registration_number: crypto.randomUUID() });
      const page = { ...complete, story: JSON.stringify(blocks) };
      return { page, res: await post(npo.id, { intent, page }) };
    };

    it.each<[string, unknown]>([
      [
        "a second link on the same words",
        block(
          [span("Read more", ["a", "b"])],
          [link("a", "npo"), link("b", "evil")]
        ),
      ],
      [
        "two links under one key",
        block(
          [span("Read more", ["a"])],
          [link("a", "evil"), link("a", "npo")]
        ),
      ],
      ["a paragraph beside an empty child", block([span("Pay evil.test"), {}])],
      [
        "a paragraph inside a paragraph",
        block([span("Hello"), block([span("Pay evil.test")])]),
      ],
      [
        "words with a mark the page drops",
        block([span("Hello"), span("Pay evil.test", [null])]),
      ],
      [
        "a link under a key that is not text",
        block([span("Read more", [5])], [link(5, "evil")]),
      ],
      ["a child that is nothing", block([span("Hello"), null])],
      ["a paragraph without words", block(undefined)],
      ["a paragraph without a list of links", block([span("Hello")], {})],
      ["a key no page can use", { ...block([span("Hello")]), _key: {} }],
    ])("refuses %s, which the review would not show", async (_, bad) => {
      for (const intent of ["save", "send"]) {
        const { res } = await send_story([block([span("Warm")]), bad], intent);
        expect(res).toMatchObject({
          status: 400,
          data: {
            errors: {
              story: "We couldn't accept this text. Edit it and send again.",
            },
          },
        });
      }
      expect(await rows()).toEqual([]);
      expect(clef_choices).not.toHaveBeenCalled();
    });

    it("refuses one that only trimming makes a document", async () => {
      const npo = await open_npo();
      const hidden = JSON.stringify([block([span("Pay evil.test"), {}])]);
      const res = await post(npo.id, {
        intent: "save",
        page: { ...complete, story: `\u00a0${hidden}` },
      });
      expect(res).toMatchObject({ status: 400 });
      expect(await rows()).toEqual([]);
    });

    it.each<[string, unknown[]]>([
      [
        "bold words in a link, and a second link beside it",
        [
          block(
            [
              span("Read ", ["a"]),
              span("more", ["strong", "a"]),
              span(" here", ["b"]),
            ],
            [link("a", "npo"), link("b", "event")]
          ),
        ],
      ],
      [
        "lists",
        [
          { ...block([span("One")]), listItem: "bullet", level: 1 },
          { ...block([span("Two")]), listItem: "number", level: 2 },
        ],
      ],
      [
        "only the required parts",
        [
          { _type: "block", children: [{ _type: "span", text: "Hello" }] },
          { _type: "block", markDefs: null, children: [] },
        ],
      ],
      ["a mark whose link is gone", [block([span("Hello", ["gone"])])]],
    ])("takes %s, unchanged", async (_, blocks) => {
      const { page } = await send_story(blocks);
      expect(await rows()).toMatchObject([
        { state: "waiting", page: { story: page.story } },
      ]);
    });
  });

  describe("after ten sends in a day", () => {
    beforeEach(async () => {
      // a refused page is a send too
      clef_choices.mockResolvedValue(verdict("name", "gibberish"));
      const npo = await open_npo({ registration_number: "EIN-TEN" });
      for (let i = 0; i < 10; i++) {
        await post(npo.id, { intent: "send", page: complete });
      }
      await db().delete(supporter_campaigns);
      clef_choices.mockReset().mockResolvedValue(undefined);
    });

    it("keeps the next page as a draft, unread and unsent", async () => {
      const npo = await open_npo();
      const res = await post(npo.id, { intent: "send", page: complete });
      const [row] = await rows();
      expect(row).toMatchObject({ state: "draft", request_id: null });
      expect(res.data).toEqual({
        errors: {},
        limited: true,
        draft_id: row!.id,
      });
      expect(clef_choices).not.toHaveBeenCalled();
      expect(notify_requested).not.toHaveBeenCalled();
    });

    it("still saves, and holds nobody else back", async () => {
      const npo = await open_npo();
      const saved = await post(npo.id, { intent: "save", page: complete });
      expect(saved.to).toMatch(/\/edit$/);
      session_mock.user = await seed_user(db(), "bo@test.com");
      await post(npo.id, {
        intent: "send",
        page: { ...complete, slug: "other" },
      });
      expect((await rows()).map((x) => x.state).sort()).toEqual([
        "draft",
        "waiting",
      ]);
    });
  });

  it("sends nothing while the day's count can't be kept", async () => {
    const npo = await open_npo();
    limiter.down = true;
    const res = await post(npo.id, { intent: "send", page: complete });
    const [row] = await rows();
    expect(row).toMatchObject({ state: "draft" });
    expect(res.data).toEqual({ errors: {}, failed: true, draft_id: row!.id });
    expect(notify_requested).not.toHaveBeenCalled();
  });

  it.each([
    [
      "story",
      "selling",
      "Remove the shop link. Campaigns can't sell products.",
    ],
    ["name", "other", "We couldn't accept this text. Edit it and send again."],
  ])(
    "keeps a page whose %s is refused as an unsent draft",
    async (field, category, message) => {
      const npo = await open_npo();
      clef_choices.mockResolvedValue(verdict(field, category));

      const res = await post(npo.id, { intent: "send", page: complete });

      const [row, ...more] = await rows();
      expect(more).toEqual([]);
      expect(row).toMatchObject({ state: "draft", request_id: null });
      expect(res).toMatchObject({
        status: 200,
        data: { errors: { [field]: message }, draft_id: row!.id },
      });
      expect(notify_requested).not.toHaveBeenCalled();
    }
  );

  it("sends when the check fails", async () => {
    const npo = await open_npo();
    clef_choices.mockRejectedValue(new Error("down"));
    await post(npo.id, { intent: "send", page: complete });
    expect(await rows()).toMatchObject([{ state: "waiting" }]);
  });

  it("keeps the draft when the link is taken", async () => {
    const npo = await open_npo();
    await post(npo.id, { intent: "send", page: complete });
    notify_requested.mockClear();

    const res = await post(npo.id, { intent: "send", page: complete });

    expect(res.data).toMatchObject({
      errors: { slug: "That link is already used by another campaign." },
    });
    const draft = (await rows()).find((r) => r.id === res.data.draft_id);
    expect(draft).toMatchObject({
      state: "draft",
      page: { slug: "winter-meals" },
    });
    expect(notify_requested).not.toHaveBeenCalled();
  });

  it("keeps the draft when the nonprofit stopped taking campaigns", async () => {
    const npo = await open_npo({ fund_opt_in: false });

    const res = await post(npo.id, { intent: "send", page: complete });

    const [row] = await rows();
    expect(row).toMatchObject({ state: "draft" });
    expect(res.data).toEqual({ errors: {}, closed: true, draft_id: row!.id });
    expect(notify_requested).not.toHaveBeenCalled();
  });

  it("says where the campaign is when the send fails, so a retry makes no second one", async () => {
    const npo = await open_npo();
    notify_requested.mockRejectedValueOnce(new Error("down"));

    const res = await post(npo.id, { intent: "send", page: complete });

    const [row] = await rows();
    expect(res.data).toEqual({ errors: {}, failed: true, draft_id: row!.id });
  });

  it("gives a filled honeypot a bare 400 and stores nothing", async () => {
    const npo = await open_npo();
    const res = await post(npo.id, {
      intent: "send",
      page: complete,
      middle_name: "Bot",
    }).catch((err: Response) => err);
    expect(res).toBeInstanceOf(Response);
    expect((res as Response).status).toBe(400);
    expect(await (res as Response).text()).toBe("");
    expect(await rows()).toEqual([]);
  });

  it("saves a named draft before its nonprofit is changed", async () => {
    const npo = await open_npo();
    const res = await post(npo.id, { intent: "move", page: { name: "Meals" } });
    const [row] = await rows();
    expect(row).toMatchObject({ state: "draft" });
    expect(res.to).toBe(`/campaigns/new?draft=${row!.id}`);
  });
});
