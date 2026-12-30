import { DrizzleQueryError } from "drizzle-orm/errors";
import {
  afterAll,
  afterEach,
  beforeAll,
  beforeEach,
  describe,
  expect,
  it,
  vi,
} from "vitest";
import { seed_site_key } from "#/__tests__/fixtures/hosted-site";
import { seed_fund } from "$/__tests__/fixtures/funds";
import { doc_args } from "$/__tests__/fixtures/route-args";
import { user } from "$/pg/schema/auth";
import { campaigns } from "$/pg/schema/campaign";
import { dists } from "$/pg/schema/dist";
import { donation_donors, donations } from "$/pg/schema/donation";
import { donation_messages } from "$/pg/schema/donation-message";
import { hosted_sites } from "$/pg/schema/hosted-sites";
import { npo_media, npos } from "$/pg/schema/npo";
import { programs } from "$/pg/schema/program";
import { registrations } from "$/pg/schema/registration";
import type { TestDb } from "$/pg/test-utils/pglite";

// per-request db scope wired to a real pglite test database so each concurrent
// request gets its own scoped db handle and close lifecycle, matching workers/app.ts
const test_db = vi.hoisted(() => ({ current: null as TestDb | null }));
const scope_state = vi.hoisted(() => ({
  next_id: 0,
  closes: new Map<number, ReturnType<typeof vi.fn>>(),
  closed: new Set<number>(),
  on_scope_open: null as ((id: number) => void) | null,
}));

function make_scoped_db(id: number) {
  const real = test_db.current!.db;
  return new Proxy(real, {
    get(target, prop, receiver) {
      if (scope_state.closed.has(id)) {
        throw new Error("Cannot use a pool after calling end on the pool");
      }
      const value = Reflect.get(target, prop, receiver);
      return typeof value === "function" ? value.bind(target) : value;
    },
  });
}

vi.mock("$/pg/db", async () => {
  const { create_db_scope } = await import("$/pg/db-scope");
  return create_db_scope(() => {
    const id = ++scope_state.next_id;
    scope_state.on_scope_open?.(id);
    const close = vi.fn(async () => {
      scope_state.closed.add(id);
    });
    scope_state.closes.set(id, close);
    return { db: make_scoped_db(id), close };
  });
});

const report_error = vi.hoisted(() => vi.fn());
vi.mock("@/errors/report", () => ({ report_error }));

const clef_choice = vi.hoisted(() => vi.fn(async () => null as string | null));
vi.mock("$/clef", () => ({ clef_choice }));

vi.mock("#/.server/auth", async () => ({
  ...(await import("$/auth/test-utils")).make_auth_mock(),
  get_session: vi.fn(async () => ({ user: undefined })),
}));

const { create_test_db } = await import("$/pg/test-utils/pglite");
const { with_db_scope } = await import("$/pg/db");
const campaign_queries = await import("$/pg/queries/campaign");
const npo_queries = await import("$/pg/queries/npo");
const media_queries = await import("$/pg/queries/npo-media");
const program_queries = await import("$/pg/queries/program");
const reg_queries = await import("$/pg/queries/registration");
const msg_queries = await import("$/pg/queries/donation-message");
const hosting_queries = await import("$/hosting/public");
const funds_queries = await import("#/.server/funds");
const { loader } = await import("./api");
const { default: handle_request, handleError } = await import("#/entry.server");

interface ISeededOrg {
  npo_id: number;
  slug: string;
  campaign_id: string;
  fund_id: string;
}

let seeded: ISeededOrg;

/** what a held read calls: `wait` before its query, `done` after it */
interface IHeld {
  wait: () => Promise<void>;
  done: () => void;
}

beforeAll(async () => {
  test_db.current = await create_test_db();
  const db = test_db.current.db;

  const [npo] = await db
    .insert(npos)
    .values({
      registration_number: "EIN-CANCEL-1",
      name: "Hope School Test Org",
      slug: "hope-school-test",
      endow_designation: "Charity",
      overview_pt: "[]",
      hq_country: "United States",
      published: true,
    })
    .returning();
  const npo_id = npo!.id;

  const [creator] = await db
    .insert(user)
    .values({
      id: "cancel-creator-1",
      name: "Test Creator",
      email: "cancel-creator@example.com",
      emailVerified: false,
      createdAt: new Date(),
      updatedAt: new Date(),
      first_name: "Test",
      last_name: "Creator",
    })
    .returning();

  const key_id = await seed_site_key(db, npo_id);
  await db.insert(hosted_sites).values({
    npo_id,
    partner_key_id: key_id,
    label: "hope-school",
    state: "live",
  });

  await db.insert(registrations).values({
    id: "reg-cancel-1",
    r_id: "cancel-reg@example.com",
    status: "03",
    o_type: "501c3",
    o_ein: "12-3456789",
    status_approved_npo_id: npo_id,
    created_at: "2026-01-01T00:00:00.000Z",
    updated_at: "2026-01-01T00:00:00.000Z",
  });

  await db.insert(programs).values({
    id: "prog-cancel-1",
    npo_id,
    title: "Scholarships",
    description_pt: "[]",
    created_at: "2026-02-01T00:00:00.000Z",
  });

  await db.insert(npo_media).values({
    id: "vid-cancel-1",
    npo_id,
    url: "https://youtu.be/dQw4w9WgXcQ",
    type: "video",
    featured: true,
    date_created: "2026-02-01T00:00:00.000Z",
  });

  await seed_fund(db, {
    id: "fund-cancel-1",
    npo_owner: npo_id,
    creator_id: creator!.id,
    published: true,
    members: [npo_id],
  });

  const campaign_id = "cmp-cancel-1";
  await db.insert(campaigns).values({
    id: campaign_id,
    owner_npo_id: npo_id,
    creator_id: creator!.id,
    name: "Back to School",
    slug: "back-to-school",
    status: "live",
    description_pt: "[]",
    created_at: "2026-02-01T00:00:00.000Z",
  });

  for (const [don_id, email] of [
    ["don-cancel-1", "alice@example.com"],
    ["don-cancel-2", "bob@example.com"],
  ] as const) {
    await db.insert(donations).values({
      id: don_id,
      campaign_id,
      upusd: 1,
      status: "settled",
      amount_base: 50,
      amount_tip: 0,
      amount_fee_allowance: 0,
      currency: "USD",
      frequency: "one-time",
      source: "bg-marketplace",
      via: "stripe:card",
    });
    await db.insert(donation_donors).values({ donation_id: don_id, email });
    await db.insert(dists).values({
      id: `${don_id}-dist`,
      donation_id: don_id,
      status: "settled",
      date_created: "2026-02-02T00:00:00.000Z",
      to_id: npo_id,
      amount_denom: "USD",
    });
  }

  await db.insert(donation_messages).values({
    id: "msg-cancel-1",
    donation_id: "don-cancel-1",
    npo_id: String(npo_id),
    donor_name: "Alice",
    donor_message: "Rooting for the students!",
    date: "2026-02-02T00:00:00.000Z",
    amount: 50,
  });

  seeded = {
    npo_id,
    slug: "hope-school-test",
    campaign_id,
    fund_id: "fund-cancel-1",
  };
}, 30_000);

afterAll(async () => {
  await test_db.current?.client.close();
});

beforeEach(() => {
  report_error.mockClear();
  clef_choice.mockClear();
  scope_state.closes.clear();
  scope_state.closed.clear();
  scope_state.on_scope_open = null;
});

afterEach(() => {
  vi.restoreAllMocks();
});

function make_ctx() {
  const waited: Promise<unknown>[] = [];
  return {
    ctx: { waitUntil: (p: Promise<unknown>) => void waited.push(p) },
    settled: () => Promise.all(waited),
  };
}

function make_query_terminated_error(query: string) {
  return new DrizzleQueryError(
    query,
    [seeded.npo_id],
    new Error("Connection terminated unexpectedly")
  );
}

function make_req(method: "GET" | "HEAD", signal?: AbortSignal) {
  return new Request(`https://better.giving/org/${seeded.slug}`, {
    method,
    signal,
  });
}

describe("profile loader cancellation vs concurrent completed reads", () => {
  it("normal HEAD completes all loader reads before entry.server returns and before db scope closes", async () => {
    const { ctx, settled } = make_ctx();
    let scope_id = 0;
    scope_state.on_scope_open = (id) => {
      scope_id = id;
    };

    const req = make_req("HEAD");
    const response = await with_db_scope(ctx, async () => {
      const loaded = await loader({
        params: { org: seeded.slug },
        ...doc_args(req),
      } as never);
      expect(scope_state.closed.has(scope_id)).toBe(false);
      expect(loaded.data.campaigns[0]?.supporters).toBe(2);
      expect(loaded.data.donors).toBe(2);
      expect(loaded.data.ein).toBe("12-3456789");
      expect(loaded.data.lists.failed).toEqual({
        give: false,
        programs: false,
        videos: false,
      });

      const headers = new Headers();
      return handle_request(
        req,
        200,
        headers,
        {
          staticHandlerContext: { matches: [{ route: { id: "org" } }] },
          routeModules: { org: { handle: { markdown: true } } },
        } as never,
        {} as never
      );
    });

    expect(response.status).toBe(200);
    expect(response.body).toBeNull();
    expect(response.headers.get("content-type")).toBe("text/html");
    await settled();
    expect(scope_state.closes.get(scope_id)).toHaveBeenCalledTimes(1);
    expect(report_error).not.toHaveBeenCalled();
  });

  it("canceled HEAD during parallel reads does not report bugs and does not affect a concurrent completed GET", async () => {
    const head_ac = new AbortController();
    const head_req = make_req("HEAD", head_ac.signal);
    const get_req = make_req("GET");
    const head_ctx = make_ctx();
    const get_ctx = make_ctx();

    // simulate workerd aborting the HEAD request's sockets while all 6 parallel
    // optional reads are in flight
    let started = 0;
    let all_started!: () => void;
    const head_queries_in_flight = new Promise<void>((r) => {
      all_started = r;
    });
    let release_head_abort!: () => void;
    const head_abort_gate = new Promise<void>((r) => {
      release_head_abort = r;
    });

    // only the first call to each optional read belongs to the HEAD request;
    // the second call belongs to the concurrent completed GET
    const reject_once_on_abort = (query: string) => {
      started++;
      if (started === 6) all_started();
      return head_abort_gate.then(() => {
        throw make_query_terminated_error(query);
      });
    };

    vi.spyOn(npo_queries, "npo_donor_count").mockImplementationOnce(() =>
      reject_once_on_abort('select count(*) from "dists"')
    );
    vi.spyOn(media_queries, "npo_media_list").mockImplementationOnce(() =>
      reject_once_on_abort('select * from "npo_media"')
    );
    vi.spyOn(funds_queries, "get_funds_npo_memberof").mockImplementationOnce(
      () => reject_once_on_abort('select * from "funds"')
    );
    vi.spyOn(reg_queries, "reg_public_ein").mockImplementationOnce(() =>
      reject_once_on_abort('select * from "registrations"')
    );
    vi.spyOn(program_queries, "npo_programs").mockImplementationOnce(() =>
      reject_once_on_abort('select * from "programs"')
    );
    vi.spyOn(msg_queries, "donation_message_list").mockImplementationOnce(() =>
      reject_once_on_abort('select * from "donation_messages"')
    );

    const opened_ids: number[] = [];
    scope_state.on_scope_open = (id) => {
      opened_ids.push(id);
    };

    const head_promise = with_db_scope(head_ctx.ctx, async () => {
      try {
        await loader({
          params: { org: seeded.slug },
          ...doc_args(head_req),
        } as never);
      } catch (err) {
        handleError(err, { request: head_req });
        throw err;
      }
    });

    await head_queries_in_flight;

    let get_loaded!: Awaited<ReturnType<typeof loader>>;
    let finish_stream!: () => void;
    const get_promise = with_db_scope(get_ctx.ctx, async () => {
      get_loaded = await loader({
        params: { org: seeded.slug },
        ...doc_args(get_req),
      } as never);
      // streamed Response exercises with_db_scope's body-pipe teardown path
      return new Response(
        new ReadableStream({
          start(c) {
            c.enqueue(new TextEncoder().encode("<html>"));
            finish_stream = () => {
              c.enqueue(new TextEncoder().encode("ok</html>"));
              c.close();
            };
          },
        })
      );
    });

    head_ac.abort(new DOMException("Client disconnected", "AbortError"));
    release_head_abort();

    const [head_result, get_result] = await Promise.allSettled([
      head_promise,
      get_promise,
    ]);
    await head_ctx.settled();

    expect(head_result.status).toBe("rejected");
    if (head_result.status === "rejected") {
      expect(head_result.reason).toBe(head_ac.signal.reason);
    }
    expect(get_result.status).toBe("fulfilled");
    if (get_result.status !== "fulfilled") return;

    const [head_scope_id, get_scope_id] = opened_ids;
    expect(scope_state.closed.has(head_scope_id!)).toBe(true);
    expect(scope_state.closed.has(get_scope_id!)).toBe(false);

    const body_text = get_result.value.text();
    finish_stream();
    expect(await body_text).toBe("<html>ok</html>");
    await get_ctx.settled();
    expect(scope_state.closed.has(get_scope_id!)).toBe(true);

    expect(report_error).not.toHaveBeenCalled();

    expect(get_loaded.data.donors).toBe(2);
    expect(get_loaded.data.ein).toBe("12-3456789");
    expect(get_loaded.data.messages).toHaveLength(1);
    expect(get_loaded.data.campaigns).toHaveLength(1);
    expect(get_loaded.data.campaigns[0]?.supporters).toBe(2);
    expect(get_loaded.data.lists.give.map((g) => g.id)).toEqual(
      expect.arrayContaining([seeded.campaign_id, seeded.fund_id])
    );
    expect(get_loaded.data.lists.programs).toHaveLength(1);
    expect(get_loaded.data.lists.videos).toHaveLength(1);
    expect(get_loaded.data.lists.failed).toEqual({
      give: false,
      programs: false,
      videos: false,
    });
  });

  it("aborted GET during campaign_donor_counts skips reporting, avoids degraded 200, and leaves concurrent GET counts intact", async () => {
    const aborted_ac = new AbortController();
    const aborted_req = make_req("GET", aborted_ac.signal);
    const completed_req = make_req("GET");
    const aborted_ctx = make_ctx();
    const completed_ctx = make_ctx();

    let count_started!: () => void;
    const count_in_flight = new Promise<void>((r) => {
      count_started = r;
    });
    let release_count_abort!: () => void;
    const count_abort_gate = new Promise<void>((r) => {
      release_count_abort = r;
    });

    vi.spyOn(campaign_queries, "campaign_donor_counts").mockImplementationOnce(
      async () => {
        count_started();
        await count_abort_gate;
        throw make_query_terminated_error(
          'select "donations"."campaign_id", count(distinct "donation_donors"."email")::int from "donations"'
        );
      }
    );

    const opened_ids: number[] = [];
    scope_state.on_scope_open = (id) => {
      opened_ids.push(id);
    };

    const aborted_promise = with_db_scope(aborted_ctx.ctx, async () => {
      try {
        return await loader({
          params: { org: seeded.slug },
          ...doc_args(aborted_req),
        } as never);
      } catch (err) {
        handleError(err, { request: aborted_req });
        throw err;
      }
    });

    await count_in_flight;

    const completed_promise = with_db_scope(completed_ctx.ctx, () =>
      loader({
        params: { org: seeded.slug },
        ...doc_args(completed_req),
      } as never)
    );

    aborted_ac.abort(new DOMException("Client disconnected", "AbortError"));
    release_count_abort();

    const [aborted_result, completed_result] = await Promise.allSettled([
      aborted_promise,
      completed_promise,
    ]);
    await Promise.all([aborted_ctx.settled(), completed_ctx.settled()]);

    expect(aborted_result.status).toBe("rejected");
    if (aborted_result.status === "rejected") {
      expect(aborted_result.reason).toBe(aborted_ac.signal.reason);
    }
    expect(completed_result.status).toBe("fulfilled");
    if (completed_result.status !== "fulfilled") return;
    const completed = completed_result.value;

    const [aborted_scope_id, completed_scope_id] = opened_ids;
    expect(scope_state.closes.get(aborted_scope_id!)).toHaveBeenCalledTimes(1);
    expect(scope_state.closes.get(completed_scope_id!)).toHaveBeenCalledTimes(
      1
    );
    expect(scope_state.closed.has(aborted_scope_id!)).toBe(true);
    expect(scope_state.closed.has(completed_scope_id!)).toBe(true);

    expect(report_error).not.toHaveBeenCalled();
    expect(clef_choice).toHaveBeenCalledTimes(1);
    expect(completed.data.campaigns).toHaveLength(1);
    expect(completed.data.campaigns[0]?.supporters).toBe(2);
    expect(completed.data.donors).toBe(2);
    expect(completed.data.lists.failed).toEqual({
      give: false,
      programs: false,
      videos: false,
    });
  });

  it("abort before optional reads skips launching downstream profile queries", async () => {
    const pre_ac = new AbortController();
    const pre_reason = new DOMException("Already aborted", "AbortError");
    pre_ac.abort(pre_reason);

    const npo_spy = vi.spyOn(npo_queries, "npo_by_slug");
    const campaign_spy = vi.spyOn(campaign_queries, "campaign_live_for_npo");
    const site_spy = vi.spyOn(hosting_queries, "hosted_site_of");

    const pre_ctx = make_ctx();
    await expect(
      with_db_scope(pre_ctx.ctx, () =>
        loader({
          params: { org: seeded.slug },
          ...doc_args(make_req("GET", pre_ac.signal)),
        } as never)
      )
    ).rejects.toBe(pre_reason);
    await pre_ctx.settled();
    expect(npo_spy).not.toHaveBeenCalled();
    expect(campaign_spy).not.toHaveBeenCalled();
    expect(site_spy).not.toHaveBeenCalled();

    const mid_ac = new AbortController();
    const mid_reason = new DOMException("Aborted during lookup", "AbortError");
    const real_npo_by_slug = npo_queries.npo_by_slug;
    npo_spy.mockImplementationOnce(async (...args) => {
      const row = await real_npo_by_slug(...args);
      mid_ac.abort(mid_reason);
      return row;
    });

    const mid_ctx = make_ctx();
    await expect(
      with_db_scope(mid_ctx.ctx, () =>
        loader({
          params: { org: seeded.slug },
          ...doc_args(make_req("GET", mid_ac.signal)),
        } as never)
      )
    ).rejects.toBe(mid_reason);
    await mid_ctx.settled();
    expect(campaign_spy).not.toHaveBeenCalled();
    expect(site_spy).not.toHaveBeenCalled();
    expect(report_error).not.toHaveBeenCalled();
  });

  it("abort during hosted_site_of skips reporting, skips downstream reads, and closes db scope", async () => {
    const ac = new AbortController();
    const abort_reason = new DOMException(
      "Aborted during hosted site check",
      "AbortError"
    );
    const { ctx, settled } = make_ctx();
    let scope_id = 0;
    scope_state.on_scope_open = (id) => {
      scope_id = id;
    };

    const campaign_spy = vi.spyOn(campaign_queries, "campaign_live_for_npo");
    const donors_spy = vi.spyOn(npo_queries, "npo_donor_count");
    const media_spy = vi.spyOn(media_queries, "npo_media_list");
    const funds_spy = vi.spyOn(funds_queries, "get_funds_npo_memberof");
    const programs_spy = vi.spyOn(program_queries, "npo_programs");
    const reg_spy = vi.spyOn(reg_queries, "reg_public_ein");
    const msg_spy = vi.spyOn(msg_queries, "donation_message_list");

    vi.spyOn(hosting_queries, "hosted_site_of").mockImplementationOnce(
      async () => {
        ac.abort(abort_reason);
        throw make_query_terminated_error('select * from "hosted_sites"');
      }
    );

    const run = with_db_scope(ctx, () =>
      loader({
        params: { org: seeded.slug },
        ...doc_args(make_req("GET", ac.signal)),
      } as never)
    );

    await expect(run).rejects.toBe(abort_reason);
    await settled();
    expect(scope_state.closed.has(scope_id)).toBe(true);
    expect(report_error).not.toHaveBeenCalled();
    expect(campaign_spy).not.toHaveBeenCalled();
    expect(donors_spy).not.toHaveBeenCalled();
    expect(media_spy).not.toHaveBeenCalled();
    expect(funds_spy).not.toHaveBeenCalled();
    expect(programs_spy).not.toHaveBeenCalled();
    expect(reg_spy).not.toHaveBeenCalled();
    expect(msg_spy).not.toHaveBeenCalled();
  });

  it("abort during campaign_live_for_npo skips campaign_donor_counts and does not wait on hung sibling reads", async () => {
    const ac = new AbortController();
    const abort_reason = new DOMException("Client disconnected", "AbortError");
    const { ctx, settled } = make_ctx();
    let scope_id = 0;
    scope_state.on_scope_open = (id) => {
      scope_id = id;
    };

    let release_donor!: () => void;
    const donor_gate = new Promise<void>((r) => {
      release_donor = r;
    });
    vi.spyOn(npo_queries, "npo_donor_count").mockImplementationOnce(
      async () => {
        await donor_gate;
        return 0;
      }
    );

    const counts_spy = vi.spyOn(campaign_queries, "campaign_donor_counts");
    vi.spyOn(campaign_queries, "campaign_live_for_npo").mockImplementationOnce(
      async () => {
        ac.abort(abort_reason);
        return [];
      }
    );

    try {
      const run = with_db_scope(ctx, () =>
        loader({
          params: { org: seeded.slug },
          ...doc_args(make_req("GET", ac.signal)),
        } as never)
      );

      await expect(run).rejects.toBe(abort_reason);
      await settled();
      expect(scope_state.closed.has(scope_id)).toBe(true);
      expect(counts_spy).not.toHaveBeenCalled();
      expect(report_error).not.toHaveBeenCalled();
    } finally {
      release_donor();
    }
  });

  it("abort during pick_layout rejects instead of returning a 200 response", async () => {
    const ac = new AbortController();
    const abort_reason = new DOMException(
      "Aborted during layout",
      "AbortError"
    );
    const { ctx, settled } = make_ctx();
    clef_choice.mockImplementationOnce(async () => {
      ac.abort(abort_reason);
      // return null so pick_layout does not cache this shape across tests
      return null;
    });

    const run = with_db_scope(ctx, () =>
      loader({
        params: { org: seeded.slug },
        ...doc_args(make_req("GET", ac.signal)),
      } as never)
    );

    await expect(run).rejects.toBe(abort_reason);
    await settled();
    expect(report_error).not.toHaveBeenCalled();
  });

  // one held read per case: with two held, either alone keeps the loader pending
  it.each<[string, (held: IHeld) => void]>([
    [
      "the programs read",
      ({ wait, done }) => {
        const real = program_queries.npo_programs;
        vi.spyOn(program_queries, "npo_programs").mockImplementationOnce(
          async (...args) => {
            await wait();
            const result = await real(...args);
            done();
            return result;
          }
        );
      },
    ],
    [
      "the donor count",
      ({ wait, done }) => {
        const real = npo_queries.npo_donor_count;
        vi.spyOn(npo_queries, "npo_donor_count").mockImplementationOnce(
          async (...args) => {
            await wait();
            const result = await real(...args);
            done();
            return result;
          }
        );
      },
    ],
  ])(
    "non-aborted campaign_live_for_npo failure drains sibling reads before db scope closes, %s still running",
    async (_, hold) => {
      const { ctx, settled } = make_ctx();
      let scope_id = 0;
      scope_state.on_scope_open = (id) => {
        scope_id = id;
      };

      let mark_read_started!: () => void;
      const read_started = new Promise<void>((r) => {
        mark_read_started = r;
      });
      let mark_campaign_failed!: () => void;
      const campaign_failed = new Promise<void>((r) => {
        mark_campaign_failed = r;
      });
      let release_read!: () => void;
      const read_gate = new Promise<void>((r) => {
        release_read = r;
      });
      let closed_after_read: boolean | undefined;
      hold({
        wait: () => {
          mark_read_started();
          return read_gate;
        },
        done: () => {
          closed_after_read = scope_state.closed.has(scope_id);
        },
      });
      const boom = make_query_terminated_error(
        'select * from "campaigns" where "owner_npo_id" = $1'
      );
      vi.spyOn(
        campaign_queries,
        "campaign_live_for_npo"
      ).mockImplementationOnce(async () => {
        await read_started;
        mark_campaign_failed();
        throw boom;
      });

      const run = with_db_scope(ctx, () =>
        loader({
          params: { org: seeded.slug },
          ...doc_args(make_req("GET")),
        } as never)
      );

      await Promise.all([read_started, campaign_failed]);
      // long enough for every other read to finish, so only the held one can keep
      // the loader from rejecting
      await new Promise((r) => setTimeout(r, 100));
      // without the catch drain, with_db_scope would already have rejected and closed the pool
      const state = await Promise.race([
        run.then(
          () => "fulfilled",
          () => "rejected"
        ),
        Promise.resolve("pending"),
      ]);
      expect(state).toBe("pending");
      expect(scope_state.closed.has(scope_id)).toBe(false);

      release_read();

      await expect(run).rejects.toBe(boom);
      await settled();
      expect(closed_after_read).toBe(false);
      expect(scope_state.closed.has(scope_id)).toBe(true);
      expect(report_error).not.toHaveBeenCalled();
    }
  );

  it("non-aborted soft-fail reads still degrade gracefully and report once", async () => {
    const { ctx, settled } = make_ctx();
    const counts_err = make_query_terminated_error(
      'select "donations"."campaign_id" from "donations"'
    );
    const programs_err = make_query_terminated_error(
      'select * from "programs" where "npo_id" = $1'
    );
    vi.spyOn(campaign_queries, "campaign_donor_counts").mockRejectedValueOnce(
      counts_err
    );
    vi.spyOn(program_queries, "npo_programs").mockRejectedValueOnce(
      programs_err
    );

    const loaded = await with_db_scope(ctx, () =>
      loader({
        params: { org: seeded.slug },
        ...doc_args(make_req("GET")),
      } as never)
    );
    await settled();

    expect(loaded.data.campaigns[0]?.supporters).toBeNull();
    expect(loaded.data.lists.failed).toEqual({
      give: false,
      programs: true,
      videos: false,
    });
    expect(report_error).toHaveBeenCalledTimes(2);
    expect(report_error).toHaveBeenCalledWith(counts_err, {
      endow_id: seeded.npo_id,
    });
    expect(report_error).toHaveBeenCalledWith(programs_err, {
      endow_id: seeded.npo_id,
    });
  });
});
