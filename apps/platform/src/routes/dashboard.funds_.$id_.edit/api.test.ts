import { eq } from "drizzle-orm";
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
    session: {} as any,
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

const { action, loader } = await import("./api");
const { to_form, to_page } =
  await import("#/components/supporter-campaign/schema");
const { user_ctx } = await import("#/.server/auth");
const { sc_approve, sc_create, sc_decline, sc_get_for_supporter, sc_send } =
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

let me: Awaited<ReturnType<typeof seed_user>>;
let npo: Awaited<ReturnType<typeof seed_npo>>;
let id: string;

beforeEach(async () => {
  limiter.down = false;
  clef_choices.mockReset().mockResolvedValue(undefined);
  notify_requested.mockReset();
  await db().delete(campaign_approvals);
  await db().delete(supporter_campaigns);
  await db().delete(campaign_members);
  await db().delete(campaigns);
  await db().delete(user_npo_memberships);
  await db().delete(npos);
  await db().delete(user);
  me = await seed_user(db(), "ada@test.com", "Ada", "Lovell");
  npo = await seed_npo(db(), { published: true, fund_opt_in: true });
  id = await sc_create({ npo_id: npo.id, supporter_id: me.id, page });
});

const send = async (p = page) => {
  const sent = await sc_send(me.id, id, p);
  if (typeof sent !== "object") throw new Error(sent);
  return sent.request_id;
};
const approve = async (request_id: string) =>
  sc_approve({
    npo_id: npo.id,
    id,
    request_id,
    admin: { id: me.id, name: "Bo Admin" },
    statement: "Approved.",
  });

const args = (request: Request, as: { id: string }) =>
  ({
    ...doc_args(request),
    params: { id },
    context: new Map([[user_ctx, as]]),
  }) as any;

const url = () => `http://localhost/dashboard/funds/${id}/edit`;

const open = (as: { id: string } = me): Promise<any> =>
  loader(args(new Request(url()), as));

const post = async (body: Record<string, unknown>, as: { id: string } = me) => {
  const request = new Request(url(), {
    method: "POST",
    body: JSON.stringify(body),
  });
  const res: any = await action(args(request, as));
  return {
    status: res.init?.status ?? res.status ?? 200,
    data: res.data,
    to: res.headers?.get?.("Location") as string | null | undefined,
  };
};

const stored = () => sc_get_for_supporter(me.id, id);

describe("editing a campaign", () => {
  it("opens a draft and a declined page in the full form", async () => {
    expect(await open()).toMatchObject({
      live: false,
      page,
      npo: { open: true },
    });
    await sc_decline({
      npo_id: npo.id,
      id,
      request_id: await send(),
      message: null,
    });
    expect(await open()).toMatchObject({ live: false, page });
  });

  it("sends a page that waits for an answer to its campaign", async () => {
    await send();
    expect((await open()).headers.get("Location")).toBe(
      `/dashboard/funds/${id}`
    );
  });

  it("neither shows nor writes another person's campaign", async () => {
    const other = await seed_user(db(), "bo@test.com");
    await expect(open(other)).rejects.toMatchObject({ status: 404 });
    await expect(
      post({ intent: "save", page: { name: "Mine now" } }, other)
    ).rejects.toMatchObject({ status: 404 });
    expect((await stored())?.page.name).toBe("Winter meals");
  });

  it("saves onto the same draft", async () => {
    const res = await post({ intent: "save", page: { name: "Spring meals" } });
    expect(res.to).toBe(`/dashboard/funds/${id}/edit`);
    expect(await db().select().from(supporter_campaigns)).toMatchObject([
      { id, state: "draft", page: { name: "Spring meals" } },
    ]);
  });

  it("stores the edited page when its text is refused, without sending it", async () => {
    clef_choices.mockResolvedValue({
      verdict: { choice: "reject" },
      category: { choice: "gibberish" },
      field: { choice: "name" },
    });
    const res = await post({ intent: "send", page: { ...page, name: "asdf" } });
    expect(res.data.errors).toEqual({
      name: "Enter a real name for your campaign.",
    });
    expect(await stored()).toMatchObject({
      status: "draft",
      page: { name: "asdf" },
    });
    expect(notify_requested).not.toHaveBeenCalled();
  });

  it("sends the draft and tells the nonprofit once", async () => {
    const res = await post({ intent: "send", page });
    const row = await stored();
    expect(row?.status).toBe("waiting");
    expect(res.to).toBe(`/dashboard/funds/${id}`);
    expect(notify_requested.mock.calls).toEqual([
      [{ campaign_id: id, request_id: row?.request_id }],
    ]);
  });

  it("keeps the edits when the nonprofit stopped taking campaigns", async () => {
    await db()
      .update(npos)
      .set({ fund_opt_in: false })
      .where(eq(npos.id, npo.id));
    expect(await open()).toMatchObject({ npo: { open: false } });

    const res = await post({
      intent: "send",
      page: { ...page, name: "Edited" },
    });

    expect(res.data).toEqual({ errors: {}, closed: true });
    expect(await stored()).toMatchObject({
      status: "draft",
      page: { name: "Edited" },
    });
  });

  it("names every field that stops a send", async () => {
    const empty_story = JSON.stringify([
      {
        _type: "block",
        _key: "a",
        style: "normal",
        markDefs: [],
        children: [{ _type: "span", _key: "b", text: "  ", marks: [] }],
      },
    ]);
    const res = await post({
      intent: "send",
      page: {
        ...page,
        name: "",
        slug: "",
        story: empty_story,
        target_smart: null,
        target_number: 0,
        ends_at: "2020-01-01T23:59:59.999Z",
        increments: [{ value: "0", label: "" }],
      },
    });
    expect(res.status).toBe(400);
    expect(res.data.errors).toEqual({
      name: "Enter a name for your campaign.",
      slug: "Enter a campaign link.",
      story: "Write your story.",
      "goal.value": "Enter an amount above $0.",
      ends_at: "Pick a date after today.",
      "increments.0.value": "Enter an amount above $0.",
    });
    expect(notify_requested).not.toHaveBeenCalled();
  });

  it("gives a filled honeypot a bare 400 and changes nothing", async () => {
    const res = await post({
      intent: "send",
      page: { ...page, name: "Bot edit" },
      middle_name: "Bot",
    }).catch((err: Response) => err);
    expect(res).toBeInstanceOf(Response);
    expect((res as Response).status).toBe(400);
    expect(await (res as Response).text()).toBe("");
    expect((await stored())?.page.name).toBe("Winter meals");
  });

  it.each([
    "https://uploads.test/u/photo-0123456789abcdef.png",
    "https://uploads.test/u/my%20photo-0123456789abcdef.SVG",
  ])("takes a photo our upload stored: %s", async (banner) => {
    const res = await post({ intent: "send", page: { ...page, banner } });
    expect(res.to).toBe(`/dashboard/funds/${id}`);
    expect(await stored()).toMatchObject({
      status: "waiting",
      page: { banner },
    });
  });

  it.each([
    "https://evil.test/u/photo-0123456789abcdef.png",
    "https://uploads.test/assets/app.png",
    "https://uploads.test/u/nested/photo.png",
  ])("refuses a photo from anywhere else: %s", async (banner) => {
    for (const intent of ["save", "send"]) {
      const res = await post({ intent, page: { ...page, banner } });
      expect(res).toMatchObject({
        status: 400,
        data: { errors: { banner: "The upload failed." } },
      });
    }
    expect((await stored())?.page.banner).toBeNull();
  });

  it.each<[string, unknown]>([
    [
      "a second link on the same words",
      {
        _type: "block",
        _key: "b",
        style: "normal",
        markDefs: [
          { _type: "link", _key: "a", href: "https://npo.test/" },
          { _type: "link", _key: "b", href: "https://evil.test/" },
        ],
        children: [
          { _type: "span", _key: "s", text: "Read", marks: ["a", "b"] },
        ],
      },
    ],
    [
      "two links under one key",
      {
        _type: "block",
        _key: "b",
        style: "normal",
        markDefs: [
          { _type: "link", _key: "a", href: "https://evil.test/" },
          { _type: "link", _key: "a", href: "https://npo.test/" },
        ],
        children: [{ _type: "span", _key: "s", text: "Read", marks: ["a"] }],
      },
    ],
    [
      "a span without text",
      {
        _type: "block",
        _key: "b",
        style: "normal",
        markDefs: [],
        children: [
          { _type: "span", _key: "s", text: "Hello", marks: [] },
          { _type: "span", children: [{ _type: "span", text: "Hidden" }] },
        ],
      },
    ],
  ])("refuses malformed story (%s)", async (_, bad) => {
    for (const intent of ["save", "send"]) {
      const res = await post({
        intent,
        page: { ...page, story: JSON.stringify([bad]) },
      });
      expect(res).toMatchObject({
        status: 400,
        data: {
          errors: {
            story: "We couldn't accept this text. Edit it and send again.",
          },
        },
      });
    }
    expect(clef_choices).not.toHaveBeenCalled();
  });

  it("gives the text check the name, story text, links, and videos", async () => {
    const [block] = JSON.parse(page.story);
    block.markDefs = [{ _type: "link", _key: "l", href: "https://shop.co/x" }];
    block.children[0].marks = ["l"];
    await post({
      intent: "send",
      page: {
        ...page,
        story: JSON.stringify([block]),
        videos: ["https://youtu.be/dQw4w9WgXcQ"],
      },
    });
    expect(clef_choices.mock.calls[0]?.[0]).toEqual({
      name: "Winter meals",
      story:
        "Hot meals for all.\nhttps://shop.co/x\nhttps://youtu.be/dQw4w9WgXcQ",
    });
  });

  it("sends when the text check errors out", async () => {
    clef_choices.mockRejectedValueOnce(new Error("down"));
    const res = await post({ intent: "send", page });
    expect(res.to).toBe(`/dashboard/funds/${id}`);
    expect((await stored())?.status).toBe("waiting");
  });

  it("keeps the draft when the link is already taken", async () => {
    const other = await seed_user(db(), "taken@test.com");
    const other_id = await sc_create({
      npo_id: npo.id,
      supporter_id: other.id,
      page,
    });
    await sc_send(other.id, other_id, page);

    const res = await post({ intent: "send", page });
    expect(res.data).toEqual({
      errors: { slug: "That link is already used by another campaign." },
    });
    expect((await stored())?.status).toBe("draft");
    expect(notify_requested).not.toHaveBeenCalled();
  });

  it("stops sends after 10 in a day, while still saving", async () => {
    for (let i = 0; i < 10; i++) {
      const draft_id = await sc_create({
        npo_id: npo.id,
        supporter_id: me.id,
        page: { ...page, slug: `meals-${i}` },
      });
      const req = new Request(
        `http://localhost/dashboard/funds/${draft_id}/edit`,
        {
          method: "POST",
          body: JSON.stringify({
            intent: "send",
            page: { ...page, slug: `meals-${i}` },
          }),
        }
      );
      await action({
        ...doc_args(req),
        params: { id: draft_id },
        context: new Map([[user_ctx, me]]),
      } as any);
    }
    clef_choices.mockClear();
    notify_requested.mockClear();

    const limited = await post({ intent: "send", page });
    expect(limited.data).toEqual({ errors: {}, limited: true });
    expect((await stored())?.status).toBe("draft");
    expect(clef_choices).not.toHaveBeenCalled();
    expect(notify_requested).not.toHaveBeenCalled();

    const saved = await post({
      intent: "save",
      page: { ...page, name: "Still saved" },
    });
    expect(saved.to).toBe(`/dashboard/funds/${id}/edit`);
  });

  it("sends nothing when the rate limiter fails", async () => {
    limiter.down = true;
    const res = await post({ intent: "send", page });
    expect(res.data).toEqual({ errors: {}, failed: true });
    expect((await stored())?.status).toBe("draft");
    expect(notify_requested).not.toHaveBeenCalled();
  });
});

describe("editing a live campaign", () => {
  beforeEach(async () => {
    await approve(await send());
  });

  it("sends changes, leaving the live page as it is", async () => {
    expect(await open()).toMatchObject({ live: true, page });
    const res = await post({
      intent: "send",
      page: { ...page, name: "Edited" },
    });
    expect(res.to).toBe(`/dashboard/funds/${id}`);
    expect(await stored()).toMatchObject({
      status: "changes_waiting",
      page: { name: "Winter meals" },
      changes: { name: "Edited" },
    });
    expect(notify_requested).toHaveBeenCalledTimes(1);
  });

  it("asks for nothing the supporter did not edit", async () => {
    const full: ISupporterPage = {
      ...page,
      slug: "full",
      videos: ["https://youtu.be/dQw4w9WgXcQ"],
      banner: "https://uploads.test/u/photo-0123456789abcdef.png",
      target_smart: null,
      target_number: 4000,
      ends_at: "2099-01-31T23:59:59.999Z",
      increments: [
        { value: "20", label: "One full box" },
        { value: "60", label: "" },
      ],
    };
    id = await sc_create({ npo_id: npo.id, supporter_id: me.id, page: full });
    await approve(await send(full));

    const shown = to_form((await open()).page);
    await post({
      intent: "send",
      page: to_page({ ...shown, name: "Edited" }, true),
    });
    expect((await stored())?.changes).toEqual({ ...full, name: "Edited" });
  });

  it("asks for nothing when the new text is refused", async () => {
    clef_choices.mockResolvedValue({
      verdict: { choice: "reject" },
      category: { choice: "selling" },
      field: { choice: "story" },
    });
    const res = await post({
      intent: "send",
      page: { ...page, name: "Edited" },
    });
    expect(res.data.errors).toEqual({
      story: "Remove the shop link. Campaigns can't sell products.",
    });
    expect(await stored()).toMatchObject({ status: "live", changes: null });
    expect(notify_requested).not.toHaveBeenCalled();
  });

  it.each([
    ["nothing differs", {}],
    ["the link differs", { slug: "other-link" }],
  ])("sends no request when %s", async (_, edit) => {
    await post({ intent: "send", page: { ...page, ...edit } });
    expect(await stored()).toMatchObject({
      status: "live",
      page: { slug: "winter-meals" },
    });
    expect(notify_requested).not.toHaveBeenCalled();
  });

  it("stores nothing without a request", async () => {
    await expect(
      post({ intent: "save", page: { ...page, name: "Edited" } })
    ).rejects.toMatchObject({ status: 400 });
    expect(await stored()).toMatchObject({ status: "live", changes: null });
  });

  it("opens the campaign once it ended", async () => {
    await db()
      .update(campaigns)
      .set({ ends_at: "2020-01-01T00:00:00.000Z" })
      .where(eq(campaigns.id, id));
    expect((await open()).headers.get("Location")).toBe(
      `/dashboard/funds/${id}`
    );
  });
});
