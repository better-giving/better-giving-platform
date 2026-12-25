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

const { action, loader } = await import("./api");
const { user_ctx } = await import("#/.server/auth");
const {
  sc_approve,
  sc_create,
  sc_decline,
  sc_end_by_npo,
  sc_get_for_supporter,
  sc_send,
  sc_withdraw,
} = await import("$/pg/queries/supporter-campaign");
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
  await db().delete(campaign_approvals);
  await db().delete(supporter_campaigns);
  await db().delete(campaign_members);
  await db().delete(campaigns);
  await db().delete(user_npo_memberships);
  await db().delete(npos);
  await db().delete(user);
  me = await seed_user(db(), "ada@test.com", "Ada", "Lovell");
  npo = await seed_npo(db(), {
    name: "Riverside Food Bank",
    slug: "riverside",
    published: true,
    fund_opt_in: true,
    image: "https://img.co/npo.png",
  });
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

const decline = async (request_id: string, message: string | null = null) =>
  sc_decline({ npo_id: npo.id, id, request_id, message });
const go_live = async () => approve(await send());
const send_changes = () => send({ ...page, name: "Winter meals for all" });

const args = (request: Request, as: { id: string }) => ({
  ...doc_args(request),
  params: { id },
  context: new Map([[user_ctx, as]]),
});

const URL_ = "http://localhost/dashboard/funds";

const open = (as: { id: string } = me): Promise<any> =>
  loader(args(new Request(`${URL_}/${id}`), as) as any);

const press = async (intent: string, as: { id: string } = me) => {
  const request = new Request(`${URL_}/${id}`, {
    method: "POST",
    body: new URLSearchParams({ intent }),
  });
  const res: any = await action(args(request, as) as any);
  return res?.headers?.get?.("Location") ?? null;
};

const stored = () => sc_get_for_supporter(me.id, id);

describe("a campaign's own page", () => {
  it("sends a draft to its form", async () => {
    expect((await open()).headers.get("Location")).toBe(
      `/dashboard/funds/${id}/edit`
    );
  });

  it("is not found for anyone but the supporter", async () => {
    await send();
    const other = await seed_user(db(), "bo@test.com");
    await expect(open(other)).rejects.toMatchObject({ status: 404 });
  });

  it("gives the sent page, with the nonprofit's image when it has no photo", async () => {
    const videos = ["https://youtu.be/dQw4w9WgXcQ"];
    await send({ ...page, target_smart: null, target_number: 4000, videos });
    expect(await open()).toMatchObject({
      status: "waiting",
      name: "Winter meals",
      supporter_name: "Ada Lovell",
      image: npo.image,
      story: page.story,
      videos,
      goal: 4000,
      npo: { name: npo.name },
    });
  });

  it("gives a live campaign's public address", async () => {
    await go_live();
    expect(await open()).toMatchObject({
      status: "live",
      public_url: "http://localhost/org/riverside/winter-meals",
      raised: 0,
      donors: 0,
    });
  });

  it("puts the nonprofit's number in the address while it has no link name", async () => {
    await db().update(npos).set({ slug: null }).where(eq(npos.id, npo.id));
    await go_live();
    expect((await open()).public_url).toBe(
      `http://localhost/org/${npo.id}/winter-meals`
    );
  });

  it("gives the fields that changed while changes wait, beside the live page", async () => {
    await go_live();
    await send_changes();
    expect(await open()).toMatchObject({
      status: "changes_waiting",
      name: "Winter meals",
      changes: [
        {
          label: "Name",
          from: { lines: ["Winter meals"] },
          to: { lines: ["Winter meals for all"] },
        },
      ],
    });
  });

  it("gives the nonprofit's message on a decline and on an ending", async () => {
    await decline(await send(), "Please add a photo.");
    expect((await open()).answer).toMatchObject({
      kind: "declined",
      message: "Please add a photo.",
    });
    await go_live();
    await sc_end_by_npo({ npo_id: npo.id, id, message: "Thank you." });
    expect(await open()).toMatchObject({
      status: "ended",
      answer: null,
      ended: { by: "npo", message: "Thank you." },
    });
  });

  it("is ended by its date once that passed", async () => {
    await go_live();
    const ends_at = "2020-01-01T00:00:00.000Z";
    await db().update(campaigns).set({ ends_at }).where(eq(campaigns.id, id));
    expect(await open()).toMatchObject({
      status: "ended",
      ended: { by: "date", message: null },
    });
  });
});

describe("what the supporter can do", () => {
  it("withdraws a page that waits and opens its form", async () => {
    await send();
    expect(await press("withdraw")).toBe(`/dashboard/funds/${id}/edit`);
    expect((await stored())?.status).toBe("draft");
  });

  it("withdraws changes and stays, with the live page as it was", async () => {
    await go_live();
    await send_changes();
    expect(await press("withdraw")).toBeNull();
    expect(await stored()).toMatchObject({
      status: "live",
      page: { name: "Winter meals" },
      changes: null,
    });
  });

  it("ends a live campaign, changes waiting or not", async () => {
    await go_live();
    await send_changes();
    expect(await press("end")).toBeNull();
    expect(await stored()).toMatchObject({
      status: "ended",
      ended: { by: "supporter" },
    });
  });

  it("dismisses the answer to declined changes", async () => {
    await go_live();
    await decline(await send_changes(), "Not yet.");
    expect((await open()).answer).toMatchObject({ kind: "changes_declined" });
    expect(await press("dismiss")).toBeNull();
    expect((await open()).answer).toBeNull();
  });

  it.each(["withdraw", "end", "dismiss"])(
    "refuses to %s for anyone else",
    async (intent) => {
      await go_live();
      await send_changes();
      const other = await seed_user(db(), "bo@test.com");
      await expect(press(intent, other)).rejects.toMatchObject({ status: 404 });
      expect((await stored())?.status).toBe("changes_waiting");
    }
  );

  it("refuses an action it does not know", async () => {
    await go_live();
    await expect(press("approve")).rejects.toMatchObject({ status: 400 });
  });
});

describe("a press that comes too late", () => {
  it("leaves an approved page live", async () => {
    const request_id = await send();
    await approve(request_id);
    expect(await press("withdraw")).toBeNull();
    expect((await stored())?.status).toBe("live");
  });

  it("leaves a campaign as the nonprofit ended it", async () => {
    await go_live();
    await sc_end_by_npo({ npo_id: npo.id, id, message: null });
    expect(await press("end")).toBeNull();
    expect((await stored())?.ended?.by).toBe("npo");
  });

  it("opens the form of a page already withdrawn", async () => {
    await send();
    await sc_withdraw(me.id, id);
    expect(await press("withdraw")).toBeNull();
    expect((await open()).headers.get("Location")).toBe(
      `/dashboard/funds/${id}/edit`
    );
  });
});
