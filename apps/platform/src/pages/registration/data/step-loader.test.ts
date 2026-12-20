import {
  afterAll,
  beforeAll,
  beforeEach,
  describe,
  expect,
  test,
  vi,
} from "vitest";
import { seed_npo, seed_user } from "#/__tests__/fixtures/funds";
import { site_host } from "$/hosting/label";
import { reserve_site, update_site } from "$/hosting/registry";
import type { DbOrTx } from "$/pg/queries/helpers";
import { hosted_sites } from "$/pg/schema/hosted-sites";
import { npos } from "$/pg/schema/npo";
import { registrations } from "$/pg/schema/registration";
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

const routing = vi.hoisted(() => ({ on: true }));
vi.mock("$/env", async (importOriginal) => {
  const env = await importOriginal<typeof import("$/env")>();
  return {
    ...env,
    stripe: {
      ...env.stripe,
      get connect_routing() {
        return routing.on;
      },
    },
  };
});

vi.mock("#/.server/auth", async () =>
  (await import("$/auth/test-utils")).make_auth_mock({ session: true })
);

import { get_session } from "#/.server/auth";
import { loader as success_loader } from "#/routes/_app.register.success/route";
import { create_test_db } from "$/pg/test-utils/pglite";
import { reg_loader, step_loader } from "./step-loader";

const as_db = (x: unknown) => x as DbOrTx;

const RID = "0f8fad5b-d9cb-469f-a165-70867728950e";
const EMAIL = "jane@test.com";

/** a 501(c)(3) past identity with a stripe account and no bank */
const STRIPE_ONLY = {
  r_first_name: "Jane",
  r_last_name: "Doe",
  o_name: "Test Org",
  r_org_role: "ceo",
  rm: "search-engines",
  o_website: "https://example.org",
  o_hq_country: "United States",
  o_designation: "Charity",
  o_type: "501c3",
  o_ein: "123456789",
  o_stripe_account_id: "acct_1",
} as const;

beforeAll(async () => {
  test_db.current = await create_test_db();
}, 30_000);

afterAll(async () => {
  await test_db.current?.client.close();
});

beforeEach(async () => {
  routing.on = true;
  await test_db.current!.db.delete(registrations);
  await test_db.current!.db.delete(hosted_sites);
  await test_db.current!.db.delete(npos);
  await test_db
    .current!.db.insert(registrations)
    .values({ id: RID, r_id: EMAIL, status: "01", ...STRIPE_ONLY });
  vi.mocked(get_session).mockResolvedValue({
    user: { id: "u-1", email: EMAIL, role: null } as any,
  });
});

const args = (path: string) => {
  const url = new URL(`http://localhost/register/${RID}/${path}`);
  return {
    request: new Request(url),
    url,
    params: { reg_id: RID },
    context: {} as any,
  } as any;
};

describe("step_loader", () => {
  test("opens the summary to a stripe-only application while routing is on", async () => {
    const res = await step_loader(5)(args("5"));

    expect(res).not.toBeInstanceOf(Response);
  });

  // stripe pays nobody with routing off, so the account is no answer to banking
  test("sends a stripe-only application back to banking while routing is off", async () => {
    routing.on = false;

    const res = (await step_loader(5)(args("5"))) as Response;

    expect(res.status).toBe(302);
    expect(res.headers.get("location")).toBe("../4");
  });

  // step 4 would send it straight back to the summary: a redirect loop
  test("opens the summary to a submitted stripe-only application while routing is off", async () => {
    routing.on = false;
    await test_db.current!.db.update(registrations).set({ status: "02" });

    const res = await step_loader(5)(args("5"));

    expect(res).not.toBeInstanceOf(Response);
  });

  test("opens the summary to a submitted application whose stripe account was disconnected", async () => {
    await test_db
      .current!.db.update(registrations)
      .set({ status: "02", o_stripe_account_id: null });

    const res = await step_loader(5)(args("5"));

    expect(res).not.toBeInstanceOf(Response);
  });

  test("still sends a submitted application from a step to its summary", async () => {
    routing.on = false;
    await test_db.current!.db.update(registrations).set({ status: "02" });

    const res = (await step_loader(4)(args("4"))) as Response;

    expect(res.status).toBe(302);
    expect(res.headers.get("location")).toBe(`/register/${RID}/5`);
  });
});

describe("an accepted application", () => {
  /** accepted, with the site its nonprofit waits for when `with_site` */
  const accept = async (with_site: boolean) => {
    const d = test_db.current!.db;
    const npo = (await seed_npo(d, { slug: "test-org", name: "Test Org" }))!;
    if (with_site) {
      await reserve_site(
        as_db(d),
        { npo_id: npo.id, name: npo.name, slug: npo.slug },
        { from_application: true }
      );
    }
    await d
      .update(registrations)
      .set({ status: "03", status_approved_npo_id: npo.id });
    return npo.id;
  };

  test("still reads as in review until its site is ready", async () => {
    await accept(true);

    const step = await step_loader(5)(args("5"));
    expect(step).not.toBeInstanceOf(Response);
    if (step instanceof Response) throw new Error("expected registration");
    expect(step.status).toBe("02");
    expect(step.status_approved_npo_id).toBeUndefined();
    const layout = (await reg_loader(args("5"))) as {
      reg: typeof step;
    };
    expect(layout.reg.status).toBe("02");
    expect(layout.reg.status_approved_npo_id).toBeUndefined();
    const res = (await step_loader(4)(args("4"))) as Response;
    expect(res.headers.get("location")).toBe(`/register/${RID}/5`);
  });

  test("goes to the success page once its site is ready", async () => {
    const npo_id = await accept(true);
    await update_site(as_db(test_db.current!.db), npo_id, {
      opened_at: new Date().toISOString(),
    });

    const res = (await step_loader(5)(args("5"))) as Response;

    const location = res.headers.get("location")!;
    expect(location).toMatch(/^\/register\/success\?/);
    // the success page sends a hosted applicant on to its site only by this id
    expect(new URL(location, "http://localhost").searchParams.get("id")).toBe(
      String(npo_id)
    );
  });

  test("goes to the success page at once when it waits for no site", async () => {
    await accept(false);

    const res = (await step_loader(5)(args("5"))) as Response;

    expect(res.headers.get("location")).toMatch(/^\/register\/success\?/);
  });

  // the success page is a plain link anyone can keep or retype
  test("takes a hosted applicant from review to its site once it has opened", async () => {
    const npo_id = await accept(true);
    const d = test_db.current!.db;
    const member = (await seed_user(d, EMAIL))!;
    await d.insert(user_npo_memberships).values({ user_id: member.id, npo_id });
    vi.mocked(get_session).mockResolvedValue({ user: member } as never);
    const url = new URL(`http://localhost/register/success?id=${npo_id}`);
    const open = () =>
      success_loader({ request: new Request(url), url, params: {} } as never);

    const held = (await open()) as Response;
    expect(held.headers.get("location")).toBe(`/register/${RID}/5`);

    await update_site(as_db(test_db.current!.db), npo_id, {
      opened_at: new Date().toISOString(),
    });
    const live = (await open()) as Response;
    const [site] = await test_db
      .current!.db.select({ label: hosted_sites.label })
      .from(hosted_sites);
    expect(live.headers.get("location")).toBe(
      `https://${site_host(site!.label)}`
    );
  });

  describe("/register/success once the site has opened", () => {
    const visit = (id: string | number | null) => {
      const url = new URL(
        `http://localhost/register/success${id === null ? "" : `?id=${id}`}`
      );
      return success_loader({
        request: new Request(url),
        url,
        params: {},
      } as never);
    };
    const open_site = async (npo_id: number) => {
      await update_site(as_db(test_db.current!.db), npo_id, {
        opened_at: new Date().toISOString(),
      });
      const [site] = await test_db
        .current!.db.select({ label: hosted_sites.label })
        .from(hosted_sites);
      return `https://${site_host(site!.label)}`;
    };
    let n = 0;
    const sign_in = async (role: "admin" | null, email: string) => {
      const u = (await seed_user(test_db.current!.db, `${n++}-${email}`))!;
      vi.mocked(get_session).mockResolvedValue({
        user: { ...u, role },
      } as never);
      return u;
    };

    test("sends a signed-in account that is not on the team to the site", async () => {
      const npo_id = await accept(true);
      const site = await open_site(npo_id);
      await sign_in(null, "stranger@else.test");
      const res = (await visit(npo_id)) as Response;
      expect(res.headers.get("location")).toBe(site);
    });

    test("sends a member to the site", async () => {
      const npo_id = await accept(true);
      const site = await open_site(npo_id);
      const u = await sign_in(null, "member@else.test");
      await test_db
        .current!.db.insert(user_npo_memberships)
        .values({ user_id: u.id, npo_id });
      const res = (await visit(npo_id)) as Response;
      expect(res.headers.get("location")).toBe(site);
    });

    test("still sends them to the site while it is paused", async () => {
      const npo_id = await accept(true);
      const site = await open_site(npo_id);
      await update_site(as_db(test_db.current!.db), npo_id, {
        state: "paused",
      });
      await sign_in(null, "stranger@else.test");
      const res = (await visit(npo_id)) as Response;
      expect(res.headers.get("location")).toBe(site);
    });

    test("leaves platform staff on the page", async () => {
      const npo_id = await accept(true);
      await open_site(npo_id);
      await sign_in("admin", "staff@bg.test");
      expect(await visit(npo_id)).toBeNull();
    });

    test("leaves a signed-out visitor on the page", async () => {
      const npo_id = await accept(true);
      await open_site(npo_id);
      vi.mocked(get_session).mockResolvedValue({ user: null } as never);
      expect(await visit(npo_id)).toBeNull();
    });

    test("leaves a missing or bad id on the page", async () => {
      const npo_id = await accept(true);
      await open_site(npo_id);
      await sign_in(null, "stranger@else.test");
      expect(await visit(null)).toBeNull();
      expect(await visit("abc")).toBeNull();
      expect(await visit(0)).toBeNull();
    });
  });

  test("keeps the profile prompt for an approval without a hosted site", async () => {
    const id = await accept(false);
    const url = new URL(`http://localhost/register/success?id=${id}`);
    expect(
      await success_loader({
        request: new Request(url),
        url,
        params: {},
      } as never)
    ).toBeNull();
  });
});

describe("reg_loader", () => {
  // the step bar is drawn client-side, which cannot read the switch itself
  test.each([true, false])(
    "hands the chrome the routing switch: %s",
    async (on) => {
      routing.on = on;

      const res = await reg_loader(args("5"));

      expect(res).toMatchObject({ connect_routing: on });
    }
  );
});
