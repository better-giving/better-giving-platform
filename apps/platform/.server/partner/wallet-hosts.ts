import {
  and,
  asc,
  eq,
  inArray,
  isNotNull,
  isNull,
  lte,
  ne,
  or,
  sql,
} from "drizzle-orm";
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
import { valid_host } from "./deliver";

/** how many hosts a put may leave one nonprofit with, the kept ones included */
export const MAX_WALLET_HOSTS_PER_NPO = 10;

/** the most entries one `PUT` may send, before duplicates collapse */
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

export interface IWalletState {
  state: "active" | "inactive";
  detail: string | null;
}

export interface IWalletHostRow {
  host: string;
  status: "registered";
  wallets: Record<WalletName, IWalletState>;
}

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

function wallets_of(host: {
  stripe_domain_id: string | null;
  enabled: boolean;
  wallets: Record<WalletName, IWalletStatus> | null;
}): Record<WalletName, IWalletState> {
  const all = (detail: string): Record<WalletName, IWalletState> =>
    Object.fromEntries(
      WALLETS.map((w) => [w, { state: "inactive", detail }])
    ) as Record<WalletName, IWalletState>;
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
    status: "registered" as const,
    wallets: wallets_of(r),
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

/** due for the writer now, unless held back to a later time by a 429 or a
 * failure's backoff. a host the writer is holding moves off the value it
 * claimed, so its finish leaves it due */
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
  | { ok: true; rows: IWalletHostRow[]; due: string[] }
  | { ok: false; errors: Array<{ path: string; message: string }> };

/** replaces the nonprofit's list. every listed host is allowed at once: a
 * wallet on it only takes gifts to this nonprofit. the site host staff set and
 * the hosted site's are always kept. no Stripe call is made: `due` names the
 * hosts this marked for the writer, for `register_wallet_hosts` once this has
 * committed. listed hosts come before dropped ones, so a run that ends early
 * has set up what it could before it switches anything off */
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
    if (wanted.size > MAX_WALLET_HOSTS_PER_NPO) {
      return {
        ok: false as const,
        errors: [
          {
            path: "hosts",
            message: `at most ${MAX_WALLET_HOSTS_PER_NPO} hosts, including any hosts Better Giving always keeps`,
          },
        ],
      };
    }

    const current = await tx
      .select({ host: partner_wallet_host_npos.host })
      .from(partner_wallet_host_npos)
      .where(eq(partner_wallet_host_npos.npo_id, npo_id));
    const had = new Set(current.map((r) => r.host));

    const removed = [...had].filter((h) => !wanted.has(h));
    const added = [...wanted].filter((h) => !had.has(h));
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
    if (added.length > 0) {
      await tx
        .insert(partner_wallet_hosts)
        .values(added.map((host) => ({ host })))
        .onConflictDoNothing();
      await tx
        .insert(partner_wallet_host_npos)
        .values(added.map((host) => ({ host, npo_id })));
    }
    // a kept host with no Stripe domain yet, or one this registry switched
    // off, is queued again, so a put sets up every host on its list
    const unsettled =
      wanted.size === 0
        ? []
        : await tx
            .select({ host: partner_wallet_hosts.host })
            .from(partner_wallet_hosts)
            .where(
              and(
                inArray(partner_wallet_hosts.host, [...wanted]),
                or(
                  isNull(partner_wallet_hosts.stripe_domain_id),
                  and(
                    eq(partner_wallet_hosts.created_by_registry, true),
                    eq(partner_wallet_hosts.enabled, false)
                  )
                )
              )
            );
    const due = [
      ...new Set([...added, ...unsettled.map((r) => r.host), ...removed]),
    ];
    await mark_due(tx, due);
    return {
      ok: true as const,
      rows: await list_wallet_hosts(tx, npo_id),
      due,
    };
  });
}

/** ensures a host Better Giving keeps for the tenant (such as a hosted site's
 * own `<label>.<domain>`) is seeded in `partner_wallet_hosts` and linked to
 * `npo_id` without disturbing any other hosts the nonprofit already holds.
 * marks the host due for Stripe registration only when it is unregistered, was
 * disabled by this registry, or has an active claim lease, preserving any
 * existing 429 or failure backoff. returns the normalized host, or null when
 * the host is invalid or the tenant row is absent */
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

    await tx
      .insert(partner_wallet_host_npos)
      .values({ host, npo_id })
      .onConflictDoNothing();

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

/** settles one claimed host on Stripe: a host some nonprofit lists gets a
 * domain, looked up by exact name before any create; one nobody lists is
 * disabled only if this registry created it */
async function settle(db: Db, stripe: IPmdClient, host: string) {
  const [row] = await db
    .select()
    .from(partner_wallet_hosts)
    .where(eq(partner_wallet_hosts.host, host));
  const [user] = await db
    .select({ npo_id: partner_wallet_host_npos.npo_id })
    .from(partner_wallet_host_npos)
    .where(eq(partner_wallet_host_npos.host, host))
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
    // a put that marked the host again meanwhile moved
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

/** settles the given hosts on Stripe now, in order, under the writer's claim,
 * 429 and backoff rules, for a caller that waits on it. a 429 or any other
 * failure ends the run, since Stripe is likely to fail the rest the same way;
 * a host it leaves unsettled (claimed by another run, held back, failed, or
 * reached after the run ended) is still due and the writer settles it. `db` is never a
 * transaction: each host's outcome commits on its own */
export async function register_wallet_hosts(
  db: Db,
  stripe: IPmdClient,
  hosts: string[]
): Promise<void> {
  for (const host of hosts) {
    const outcome = await try_settle_host(db, stripe, host);
    if (outcome === "rate_limited" || outcome === "failed") return;
  }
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
  // updated inline by `settle_wallet_host` or `register_wallet_hosts` (a
  // partner's put) during this sweep is neither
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

  // a listed host with no domain: one gone from Stripe, or one whose mark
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
