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
vi.mock("$/clef", () => ({ clef_choices }));
vi.mock("$/supporter-campaign-notices", () => ({ notify_requested }));

const { action, loader } = await import("./api");
const { to_form, to_page } = await import("#/routes/_app.campaigns.new/schema");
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
  clef_choices.mockReset().mockResolvedValue(undefined);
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

const url = (search = "") =>
  `http://localhost/dashboard/funds/${id}/edit${search}`;

const open = (search = "", as: { id: string } = me): Promise<any> =>
  loader(args(new Request(url(search)), as));

const post = async (
  body: Record<string, unknown>,
  search = "",
  as: { id: string } = me
) => {
  const request = new Request(url(search), {
    method: "POST",
    body: JSON.stringify(body),
  });
  const res: any = await action(args(request, as));
  return { data: res.data, to: res.headers?.get?.("Location") };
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
    await expect(open("", other)).rejects.toMatchObject({ status: 404 });
    await expect(
      post({ intent: "save", page: { name: "Mine now" } }, "", other)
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

  it("moves a draft to the nonprofit picked for it on the next save", async () => {
    const next = await seed_npo(db(), {
      registration_number: "EIN-NEXT",
      name: "Next Pick",
      published: true,
      fund_opt_in: true,
    });
    const search = `?npo=${next.id}`;
    expect(await open(search)).toMatchObject({
      moved: true,
      npo: { name: "Next Pick" },
    });
    expect((await stored())?.npo.id).toBe(npo.id);

    await post({ intent: "save", page }, search);
    expect((await stored())?.npo.id).toBe(next.id);
  });

  it.each([
    ["the person administers", { published: true, fund_opt_in: true }, true],
    ["takes no campaigns", { published: true, fund_opt_in: false }, false],
  ])("does not move a draft to a nonprofit that %s", async (_, over, own) => {
    const next = await seed_npo(db(), {
      registration_number: "EIN-NEXT",
      name: "Next Pick",
      ...over,
    });
    if (own) {
      await db()
        .insert(user_npo_memberships)
        .values({ user_id: me.id, npo_id: next.id });
    }
    await post({ intent: "save", page }, `?npo=${next.id}`);
    expect((await stored())?.npo.id).toBe(npo.id);
  });

  describe("a send when the nonprofit picked for the draft can't take it", () => {
    const edited = { ...page, name: "Edited" };
    const kept = async () => {
      expect(await stored()).toMatchObject({
        status: "draft",
        npo: { id: npo.id },
        page: { name: "Edited" },
      });
      expect(notify_requested).not.toHaveBeenCalled();
    };
    const pick = (over: Partial<typeof npos.$inferInsert>) =>
      seed_npo(db(), {
        registration_number: "EIN-NEXT",
        name: "Next Pick",
        published: true,
        fund_opt_in: true,
        ...over,
      });

    it.each([{ fund_opt_in: false }, { published: false }])(
      "says it closed and tells the stored one nothing: %o",
      async (over) => {
        const search = `?npo=${(await pick(over)).id}`;
        const res = await post({ intent: "send", page: edited }, search);
        expect(res.data).toEqual({ errors: {}, closed: true });
        await kept();
        // the form goes on naming the one that closed
        expect(await open(search)).toMatchObject({
          npo: { name: "Next Pick", open: false },
          moved: false,
        });
      }
    );

    it("opens the form on the stored one when it became the person's own", async () => {
      const next = await pick({});
      await db()
        .insert(user_npo_memberships)
        .values({ user_id: me.id, npo_id: next.id });
      const search = `?npo=${next.id}`;
      const res = await post({ intent: "send", page: edited }, search);
      expect(res.to).toBe(`/dashboard/funds/${id}/edit`);
      await kept();
    });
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
