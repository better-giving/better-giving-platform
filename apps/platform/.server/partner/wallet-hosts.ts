import { and, asc, eq, inArray, isNotNull, lte, ne, sql } from "drizzle-orm";
import type { PgUpdateSetSource } from "drizzle-orm/pg-core";
import Stripe from "stripe";
import { limit_shared } from "#/.server/auth/rate-limit";
import { report_error } from "#/errors/report";
import { site_host } from "../hosting/label";
import type { Db } from "../pg/db";
import type { DbOrTx } from "../pg/queries/helpers";
import { hosted_sites } from "../pg/schema/hosted-sites";
import {
  type IWalletStatus,
  partner_tenants,
  partner_wallet_host_npos,
  partner_wallet_hosts,
  type WalletName,
} from "../pg/schema/partner";
import { registrations } from "../pg/schema/registration";
import { valid_host } from "./deliver";

/** how many hosts one nonprofit may have waiting for review or registered at
 * once. a refused host doesn't count */
export const MAX_WALLET_HOSTS_PER_NPO = 10;

/** the most hosts one `PUT` may name, refused ones included */
export const MAX_WALLET_HOSTS_LISTED = 50;

const WALLETS: readonly WalletName[] = ["apple_pay", "google_pay", "link"];

/** the payment method domain calls the registry makes, on the platform
 * account (no `Stripe-Account`: partner payments charge on it) */
export interface IPmdClient {
  list(
    p: Stripe.PaymentMethodDomainListParams
  ): Promise<{ data: Stripe.PaymentMethodDomain[]; has_more: boolean }>;
  create(
    p: Stripe.PaymentMethodDomainCreateParams
  ): Promise<Stripe.PaymentMethodDomain>;
  update(
    id: string,
    p: Stripe.PaymentMethodDomainUpdateParams
  ): Promise<Stripe.PaymentMethodDomain>;
}

type Review = (typeof partner_wallet_host_npos.$inferSelect)["review"];
type WireStatus = "waiting_review" | "registered" | "refused";

export interface IWalletState {
  state: "active" | "inactive";
  detail: string | null;
}

export interface IWalletHostRow {
  host: string;
  status: WireStatus;
  wallets: Record<WalletName, IWalletState>;
}

const ALLOWED: Review[] = ["auto", "approved"];

/** a typed hostname as the registry keys it: lower-cased, scheme, port and
 * path dropped. null for an ip, `localhost` or anything not a public fqdn */
export function normalize_host(raw: string): string | null {
  const text = raw.trim().toLowerCase();
  if (!text) return null;
  let url: URL;
  try {
    url = new URL(
      /^[a-z][a-z0-9+.-]*:\/\//.test(text) ? text : `https://${text}`
    );
  } catch {
    return null;
  }
  return valid_host(url.hostname) ? url.hostname : null;
}

const wire_status = (review: Review): WireStatus =>
  review === "waiting"
    ? "waiting_review"
    : review === "refused"
      ? "refused"
      : "registered";

function wallets_of(
  review: Review,
  host: {
    stripe_domain_id: string | null;
    enabled: boolean;
    wallets: Record<WalletName, IWalletStatus> | null;
  }
): Record<WalletName, IWalletState> {
  const all = (detail: string): Record<WalletName, IWalletState> =>
    Object.fromEntries(
      WALLETS.map((w) => [w, { state: "inactive", detail }])
    ) as Record<WalletName, IWalletState>;
  if (review === "waiting") return all("waiting for review");
  if (review === "refused") return all("refused");
  if (!host.stripe_domain_id || !host.wallets) return all("registering");
  if (!host.enabled) return all("domain disabled");
  const stripe = host.wallets;
  return Object.fromEntries(
    WALLETS.map((w) => [
      w,
      {
        state: stripe[w]?.status === "active" ? "active" : "inactive",
        detail: stripe[w]?.error_message ?? null,
      },
    ])
  ) as Record<WalletName, IWalletState>;
}

/** this nonprofit's rows. never another nonprofit's, and never a Stripe id */
export async function list_wallet_hosts(
  db: DbOrTx,
  npo_id: number
): Promise<IWalletHostRow[]> {
  const rows = await db
    .select({
      host: partner_wallet_host_npos.host,
      review: partner_wallet_host_npos.review,
      stripe_domain_id: partner_wallet_hosts.stripe_domain_id,
      enabled: partner_wallet_hosts.enabled,
      wallets: partner_wallet_hosts.wallets,
    })
    .from(partner_wallet_host_npos)
    .innerJoin(
      partner_wallet_hosts,
      eq(partner_wallet_hosts.host, partner_wallet_host_npos.host)
    )
    .where(eq(partner_wallet_host_npos.npo_id, npo_id))
    .orderBy(asc(partner_wallet_host_npos.host));
  return rows.map((r) => ({
    host: r.host,
    status: wire_status(r.review),
    wallets: wallets_of(r.review, r),
  }));
}

/** the hosted site's own hostname for this nonprofit, or null when it has none
 * or its site failed (for example on a colliding label) */
async function hosted_site_host(
  db: DbOrTx,
  npo_id: number
): Promise<string | null> {
  const [site] = await db
    .select({ label: hosted_sites.label })
    .from(hosted_sites)
    .where(
      and(eq(hosted_sites.npo_id, npo_id), ne(hosted_sites.state, "failed"))
    );
  return site ? normalize_host(site_host(site.label)) : null;
}

/** the hosts the nonprofit is known to own: its approved registration's
 * website, its hosted site's hostname, and the site host staff set on its
 * tenant */
async function owned_hosts(db: DbOrTx, npo_id: number): Promise<Set<string>> {
  const [regs, [tenant], hosted] = await Promise.all([
    db
      .select({ website: registrations.o_website })
      .from(registrations)
      .where(eq(registrations.status_approved_npo_id, npo_id)),
    db
      .select({ host: partner_tenants.event_host })
      .from(partner_tenants)
      .where(eq(partner_tenants.npo_id, npo_id)),
    hosted_site_host(db, npo_id),
  ]);
  const owned = new Set<string>();
  for (const r of regs) {
    const h = r.website ? normalize_host(r.website) : null;
    if (h) owned.add(h);
  }
  if (tenant?.host) owned.add(tenant.host);
  if (hosted) owned.add(hosted);
  return owned;
}

/** due for the writer now, unless already due sooner or held back by a 429.
 * a host the writer is holding moves off the value it claimed, so its finish
 * leaves it due */
const mark_due = (db: DbOrTx, hosts: string[]) =>
  hosts.length === 0
    ? Promise.resolve()
    : db
        .update(partner_wallet_hosts)
        .set({
          next_attempt_at: sql`greatest(coalesce(${partner_wallet_hosts.next_attempt_at}, now()), now())`,
        })
        .where(inArray(partner_wallet_hosts.host, hosts));

export type PutResult =
  | { ok: true; rows: IWalletHostRow[] }
  | { ok: false; errors: Array<{ path: string; message: string }> };

/** replaces the nonprofit's desired list. the tenant's own host is always
 * kept. a host it owns is allowed at once, any other waits for staff; a host
 * staff refused stays refused while it is listed. no Stripe call is made:
 * the writer registers what this marks due */
export async function put_wallet_hosts(
  db: DbOrTx,
  npo_id: number,
  typed: string[]
): Promise<PutResult> {
  const errors: Array<{ path: string; message: string }> = [];
  const wanted = new Set<string>();
  typed.forEach((raw, i) => {
    const h = normalize_host(raw);
    if (h) wanted.add(h);
    else
      errors.push({
        path: `hosts.${i}`,
        message: "must be a public hostname: no ip address or localhost",
      });
  });
  if (errors.length > 0) return { ok: false, errors };

  return db.transaction(async (tx) => {
    // puts for one tenant run in turn
    const [tenant] = await tx
      .select({ host: partner_tenants.event_host })
      .from(partner_tenants)
      .where(eq(partner_tenants.npo_id, npo_id))
      .for("update");
    if (tenant?.host) wanted.add(tenant.host);
    const hosted = await hosted_site_host(tx, npo_id);
    if (hosted) wanted.add(hosted);
    if (wanted.size > MAX_WALLET_HOSTS_LISTED) {
      return {
        ok: false as const,
        errors: [
          {
            path: "hosts",
            message: `at most ${MAX_WALLET_HOSTS_LISTED} hosts`,
          },
        ],
      };
    }

    const owned = await owned_hosts(tx, npo_id);
    const current = await tx
      .select({
        host: partner_wallet_host_npos.host,
        review: partner_wallet_host_npos.review,
      })
      .from(partner_wallet_host_npos)
      .where(eq(partner_wallet_host_npos.npo_id, npo_id));
    const had = new Map(current.map((r) => [r.host, r.review]));

    const next = new Map<string, Review>();
    for (const h of wanted) {
      const was = had.get(h);
      next.set(
        h,
        owned.has(h) && (was === undefined || was === "waiting")
          ? "auto"
          : (was ?? "waiting")
      );
    }
    const held = [...next.values()].filter((r) => r !== "refused").length;
    if (held > MAX_WALLET_HOSTS_PER_NPO) {
      return {
        ok: false as const,
        errors: [
          {
            path: "hosts",
            message: `at most ${MAX_WALLET_HOSTS_PER_NPO} hosts waiting for review or registered`,
          },
        ],
      };
    }

    const removed = current.map((r) => r.host).filter((h) => !next.has(h));
    if (removed.length > 0) {
      await tx
        .delete(partner_wallet_host_npos)
        .where(
          and(
            eq(partner_wallet_host_npos.npo_id, npo_id),
            inArray(partner_wallet_host_npos.host, removed)
          )
        );
    }
    if (next.size > 0) {
      await tx
        .insert(partner_wallet_hosts)
        .values([...next.keys()].map((host) => ({ host })))
        .onConflictDoNothing();
      await tx
        .insert(partner_wallet_host_npos)
        .values([...next].map(([host, review]) => ({ host, npo_id, review })))
        .onConflictDoUpdate({
          target: [
            partner_wallet_host_npos.host,
            partner_wallet_host_npos.npo_id,
          ],
          set: { review: sql`excluded.review` },
        });
    }
    const changed = [
      ...removed,
      ...[...next].filter(([h, r]) => had.get(h) !== r).map(([h]) => h),
    ];
    await mark_due(tx, changed);
    return { ok: true as const, rows: await list_wallet_hosts(tx, npo_id) };
  });
}

/** ensures a tenant-owned host (such as a hosted site's own `<label>.<domain>`)
 * is seeded in `partner_wallet_hosts` and linked to `npo_id` as `auto` without
 * disturbing any other hosts the nonprofit already holds. marks the host due
 * for Stripe registration only when it is unregistered, was disabled by this
 * registry, or has an active claim lease, preserving any existing 429 or
 * failure backoff. returns the normalized host, or null when the host is
 * invalid or the tenant row is absent */
export async function ensure_wallet_host(
  db: DbOrTx,
  npo_id: number,
  raw_host: string
): Promise<string | null> {
  const host = normalize_host(raw_host);
  if (!host) return null;
  return db.transaction(async (tx) => {
    const [tenant] = await tx
      .select({ npo_id: partner_tenants.npo_id })
      .from(partner_tenants)
      .where(eq(partner_tenants.npo_id, npo_id))
      .for("update");
    if (!tenant) return null;

    await tx
      .insert(partner_wallet_hosts)
      .values({ host })
      .onConflictDoNothing();

    const [link] = await tx
      .select({ review: partner_wallet_host_npos.review })
      .from(partner_wallet_host_npos)
      .where(
        and(
          eq(partner_wallet_host_npos.host, host),
          eq(partner_wallet_host_npos.npo_id, npo_id)
        )
      );
    if (!link) {
      await tx
        .insert(partner_wallet_host_npos)
        .values({ host, npo_id, review: "auto" });
    } else if (!ALLOWED.includes(link.review)) {
      await tx
        .update(partner_wallet_host_npos)
        .set({ review: "auto", reviewed_by: null, reviewed_at: null })
        .where(
          and(
            eq(partner_wallet_host_npos.host, host),
            eq(partner_wallet_host_npos.npo_id, npo_id)
          )
        );
    }

    const [row] = await tx
      .select({
        stripe_domain_id: partner_wallet_hosts.stripe_domain_id,
        created_by_registry: partner_wallet_hosts.created_by_registry,
        enabled: partner_wallet_hosts.enabled,
        claimed: sql<boolean>`${partner_wallet_hosts.claimed_until} is not null and ${partner_wallet_hosts.claimed_until} >= now()`,
      })
      .from(partner_wallet_hosts)
      .where(eq(partner_wallet_hosts.host, host));

    if (
      !row?.stripe_domain_id ||
      (row.created_by_registry && !row.enabled) ||
      row.claimed
    ) {
      await mark_due(tx, [host]);
    }
    return host;
  });
}

/** staff's decision on a host a nonprofit listed. null when the nonprofit
 * doesn't list it */
export async function review_wallet_host(
  db: DbOrTx,
  args: {
    npo_id: number;
    host: string;
    decision: "approve" | "refuse";
    reviewed_by: string;
  }
): Promise<IWalletHostRow | null> {
  const host = normalize_host(args.host);
  if (!host) return null;
  // one transaction: a decision the writer is never due to apply is not kept
  return db.transaction(async (tx) => {
    // the lock a put takes first: a put that read this host's review before
    // the decision would otherwise upsert its stale value over it
    await tx
      .select({ npo_id: partner_tenants.npo_id })
      .from(partner_tenants)
      .where(eq(partner_tenants.npo_id, args.npo_id))
      .for("update");
    const updated = await tx
      .update(partner_wallet_host_npos)
      .set({
        review: args.decision === "approve" ? "approved" : "refused",
        reviewed_by: args.reviewed_by,
        reviewed_at: sql`now()`,
      })
      .where(
        and(
          eq(partner_wallet_host_npos.npo_id, args.npo_id),
          eq(partner_wallet_host_npos.host, host)
        )
      )
      .returning({ host: partner_wallet_host_npos.host });
    if (updated.length === 0) return null;
    await mark_due(tx, [host]);
    const rows = await list_wallet_hosts(tx, args.npo_id);
    return rows.find((r) => r.host === host) ?? null;
  });
}

const stripe_state = (d: Stripe.PaymentMethodDomain) => ({
  stripe_domain_id: d.id,
  enabled: d.enabled,
  wallets: Object.fromEntries(
    WALLETS.map((w) => [
      w,
      {
        status: d[w]?.status ?? "inactive",
        error_message: d[w]?.status_details?.error_message ?? null,
      },
    ])
  ) as Record<WalletName, IWalletStatus>,
  checked_at: sql`now()`,
});

/** seconds Stripe asked to wait, from a 429's `retry-after`; null on any
 * other error */
function rate_limited_for(err: unknown): number | null {
  // the sdk's class covers a 400 `rate_limit` too
  if (!(err instanceof Stripe.errors.StripeRateLimitError)) return null;
  const s = Number(err.headers?.["retry-after"]);
  return Number.isFinite(s) && s > 0 ? Math.ceil(s) : 60;
}

/** how long after the nth failure (not a 429) a host is tried again: a
 * minute doubling to a day */
const backoff_s = (attempts: number) =>
  Math.min(60 * 2 ** Math.max(0, attempts - 1), 86_400);

/** the most hosts one drain takes on */
const DRAIN_BATCH = 25;
const LEASE = sql`now() + interval '5 minutes'`;

/** settles one claimed host on Stripe: a host some nonprofit is allowed on
 * gets a domain, looked up by exact name before any create; one nobody is
 * allowed on is disabled only if this registry created it */
async function settle(db: Db, stripe: IPmdClient, host: string) {
  const [row] = await db
    .select()
    .from(partner_wallet_hosts)
    .where(eq(partner_wallet_hosts.host, host));
  const [user] = await db
    .select({ npo_id: partner_wallet_host_npos.npo_id })
    .from(partner_wallet_host_npos)
    .where(
      and(
        eq(partner_wallet_host_npos.host, host),
        inArray(partner_wallet_host_npos.review, ALLOWED)
      )
    )
    .limit(1);

  if (user) {
    if (row.stripe_domain_id) {
      if (row.enabled || !row.created_by_registry) return;
      const d = await stripe.update(row.stripe_domain_id, { enabled: true });
      await save(db, host, stripe_state(d));
      return;
    }
    const found = await stripe.list({ domain_name: host, limit: 1 });
    const existing = found.data.find((d) => d.domain_name === host);
    if (existing) {
      await save(db, host, {
        ...stripe_state(existing),
        created_by_registry: false,
      });
      return;
    }
    const d = await stripe.create({ domain_name: host });
    await save(db, host, { ...stripe_state(d), created_by_registry: true });
    return;
  }

  if (row.stripe_domain_id && row.created_by_registry && row.enabled) {
    const d = await stripe.update(row.stripe_domain_id, { enabled: false });
    await save(db, host, stripe_state(d));
  }
}

const save = (
  db: Db,
  host: string,
  set: PgUpdateSetSource<typeof partner_wallet_hosts>
) =>
  db
    .update(partner_wallet_hosts)
    .set(set)
    .where(eq(partner_wallet_hosts.host, host));

type SettleOutcome = "settled" | "skipped" | "rate_limited" | "failed";

/** claims one due host, settles it on Stripe, and clears or backs off its due
 * stamp. never throws on a Stripe failure: 429 holds back every due host for
 * `retry-after`, and any other failure reports and backs off this host */
async function try_settle_host(
  db: Db,
  stripe: IPmdClient,
  host: string
): Promise<SettleOutcome> {
  const [claim] = await db
    .update(partner_wallet_hosts)
    .set({ claimed_until: LEASE })
    .where(
      and(
        eq(partner_wallet_hosts.host, host),
        lte(partner_wallet_hosts.next_attempt_at, sql`now()`),
        sql`(${partner_wallet_hosts.claimed_until} is null or ${partner_wallet_hosts.claimed_until} < now())`
      )
    )
    .returning({
      next_attempt_at: partner_wallet_hosts.next_attempt_at,
      attempts: partner_wallet_hosts.attempts,
    });
  if (!claim) return "skipped";

  try {
    await settle(db, stripe, host);
    // a put or review that marked the host again meanwhile moved
    // `next_attempt_at` off the claimed value, and keeps it due
    await db
      .update(partner_wallet_hosts)
      .set({
        attempts: 0,
        claimed_until: null,
        next_attempt_at: sql`case when ${partner_wallet_hosts.next_attempt_at} = ${claim.next_attempt_at}::timestamptz then null else ${partner_wallet_hosts.next_attempt_at} end`,
      })
      .where(eq(partner_wallet_hosts.host, host));
    return "settled";
  } catch (err) {
    const wait_s = rate_limited_for(err);
    if (wait_s !== null) {
      const until = sql`now() + make_interval(secs => ${wait_s})`;
      await db
        .update(partner_wallet_hosts)
        .set({ next_attempt_at: until })
        .where(
          and(
            isNotNull(partner_wallet_hosts.next_attempt_at),
            sql`${partner_wallet_hosts.next_attempt_at} < ${until}`
          )
        );
      await db
        .update(partner_wallet_hosts)
        .set({ claimed_until: null })
        .where(eq(partner_wallet_hosts.host, host));
      return "rate_limited";
    }
    const attempts = claim.attempts + 1;
    report_error(err, { where: "partner-wallet-host", host, attempts });
    await db
      .update(partner_wallet_hosts)
      .set({
        attempts,
        claimed_until: null,
        next_attempt_at: sql`now() + make_interval(secs => ${backoff_s(attempts)})`,
      })
      .where(eq(partner_wallet_hosts.host, host));
    return "failed";
  }
}

/** attempts immediate settlement for one due host using the same claim, 429,
 * and backoff rules as `drain_wallet_writes`. true only when settled now */
export async function settle_wallet_host(
  db: Db,
  stripe: IPmdClient,
  host: string
): Promise<boolean> {
  return (await try_settle_host(db, stripe, host)) === "settled";
}

/** the account-wide writer: the due hosts, one Stripe call at a time, oldest
 * due first. a 429 holds every due host back for its `retry-after` and ends
 * the drain; any other failure backs that host off and moves on. never
 * throws on a Stripe failure. `db` is never a transaction: each host's
 * outcome commits on its own */
export async function drain_wallet_writes(
  db: Db,
  stripe: IPmdClient
): Promise<{ settled: number }> {
  const due = await db
    .select({ host: partner_wallet_hosts.host })
    .from(partner_wallet_hosts)
    .where(lte(partner_wallet_hosts.next_attempt_at, sql`now()`))
    .orderBy(asc(partner_wallet_hosts.next_attempt_at))
    .limit(DRAIN_BATCH);

  let settled = 0;
  for (const { host } of due) {
    const outcome = await try_settle_host(db, stripe, host);
    if (outcome === "settled") settled += 1;
    else if (outcome === "rate_limited") return { settled };
  }
  return { settled };
}

const PAGE = 100;

/** pages the account's whole payment method domain list once, recording each
 * domain's wallet states. a domain the registry doesn't know is recorded as
 * observed (`created_by_registry` false). nothing here creates, disables or
 * deletes a domain: a host whose domain is gone from Stripe is marked due, and
 * the writer settles it */
export async function sweep_wallet_domains(
  db: Db,
  stripe: IPmdClient
): Promise<{ pages: number; domains: number }> {
  // snapshot the database clock before paging Stripe so a domain created or
  // updated inline by `settle_wallet_host` during this sweep is neither
  // overwritten by a stale page nor treated as gone
  const [{ started_at }] = await db
    .select({ started_at: sql<string>`now()::text` })
    .from(sql`(values (1)) as _`);
  const sweep_guard = sql`(${partner_wallet_hosts.claimed_until} is null or ${partner_wallet_hosts.claimed_until} < now()) and (${partner_wallet_hosts.checked_at} is null or ${partner_wallet_hosts.checked_at} < ${started_at}::timestamptz)`;
  const seen = new Set<string>();
  let pages = 0;
  let starting_after: string | undefined;
  for (;;) {
    const page = await stripe.list({
      limit: PAGE,
      ...(starting_after ? { starting_after } : {}),
    });
    pages += 1;
    for (const d of page.data) {
      seen.add(d.id);
      const host = d.domain_name.toLowerCase();
      const state = stripe_state(d);
      await db
        .insert(partner_wallet_hosts)
        .values({ host, ...state })
        .onConflictDoUpdate({
          target: partner_wallet_hosts.host,
          set: state,
          setWhere: sql`(${partner_wallet_hosts.stripe_domain_id} is null or ${partner_wallet_hosts.stripe_domain_id} = ${d.id}) and ${sweep_guard}`,
        });
    }
    const last = page.data.at(-1);
    if (!page.has_more || !last) break;
    starting_after = last.id;
  }

  const known = await db
    .select({
      host: partner_wallet_hosts.host,
      id: partner_wallet_hosts.stripe_domain_id,
    })
    .from(partner_wallet_hosts)
    .where(and(isNotNull(partner_wallet_hosts.stripe_domain_id), sweep_guard));
  const gone = known.filter((k) => k.id && !seen.has(k.id)).map((k) => k.host);
  if (gone.length > 0) {
    await db
      .update(partner_wallet_hosts)
      .set({
        stripe_domain_id: null,
        created_by_registry: false,
        enabled: false,
        wallets: null,
        checked_at: sql`now()`,
      })
      .where(and(inArray(partner_wallet_hosts.host, gone), sweep_guard));
  }

  // an allowed host with no domain: one gone from Stripe, or one whose mark
  // was lost
  const unregistered = await db
    .selectDistinct({ host: partner_wallet_host_npos.host })
    .from(partner_wallet_host_npos)
    .innerJoin(
      partner_wallet_hosts,
      eq(partner_wallet_hosts.host, partner_wallet_host_npos.host)
    )
    .where(
      and(
        inArray(partner_wallet_host_npos.review, ALLOWED),
        sql`${partner_wallet_hosts.stripe_domain_id} is null`,
        sql`${partner_wallet_hosts.next_attempt_at} is null`
      )
    );
  await mark_due(
    db,
    unregistered.map((u) => u.host)
  );
  return { pages, domains: seen.size };
}

/** one sweep per utc day, across every instance: the shared counter's
 * fixed window */
const SWEEP_QUOTA = { max: 1, window_s: 86_400 };

/** the cron's wallet step: the daily sweep when today's hasn't run, then the
 * writer. a failure is reported, never thrown, so the rest of the tick runs */
export async function wallet_hosts_tick(db: Db, stripe: IPmdClient) {
  try {
    const gate = await limit_shared("partner:wallet-sweep", SWEEP_QUOTA, db);
    if (gate.ok) await sweep_wallet_domains(db, stripe);
  } catch (err) {
    report_error(err, { where: "partner-wallet-sweep" });
  }
  try {
    await drain_wallet_writes(db, stripe);
  } catch (err) {
    report_error(err, { where: "partner-wallet-drain" });
  }
}
