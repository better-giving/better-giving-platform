import { randomBytes } from "node:crypto";
import { and, asc, desc, eq, isNotNull, sql } from "drizzle-orm";
import { site_live } from "emails";
import { report_error } from "@/errors/report";
import { send_email_or_throw } from "../email";
import { deliver_event } from "../partner/deliver";
import {
  ensure_partner_tenant,
  revoke_key,
  seal,
  unseal,
} from "../partner/keys";
import { MAX_MEMBERS, member_list } from "../partner/members";
import { readiness } from "../partner/readiness";
import { availability_recover } from "../partner/reconcile";
import {
  ensure_wallet_host,
  type IPmdClient,
  settle_wallet_host,
} from "../partner/wallet-hosts";
import {
  queue_initial_delivery,
  send_test,
} from "../partner/webhook-deliveries";
import { create_endpoint, list_endpoints } from "../partner/webhook-endpoints";
import type { IPostOpts } from "../partner/webhook-send";
import type { Db } from "../pg/db";
import type { DbOrTx } from "../pg/queries/helpers";
import { listing_registration_number } from "../pg/queries/npo";
import { user } from "../pg/schema/auth";
import { hosted_sites } from "../pg/schema/hosted-sites";
import { npos } from "../pg/schema/npo";
import { partner_events } from "../pg/schema/partner";
import { registrations } from "../pg/schema/registration";
import { user_npo_memberships } from "../pg/schema/user";
import {
  HostingError,
  HostingOffError,
  type IHostingClient,
  type IInvitation,
  type ITenant,
  scrub,
} from "./client";
import { site_host } from "./label";
import {
  client_of,
  mint_platform_client,
  stored_client,
} from "./platform-client";
import {
  attempt_in_flight,
  get_site,
  release_repair_key,
  reserve_site,
  type SitePatch,
  type SiteRow,
  settle_repair,
  update_site,
  update_site_if_same_live,
  update_site_if_unchanged,
} from "./registry";
import { answer_patch, from_tenant } from "./sites";

export const events_url = (label: string) =>
  `https://${site_host(label)}/api/sponsor/events`;

export class ProvisionError extends Error {
  readonly code: "no_such_nonprofit" | "no_members" | "no_notify_email";
  constructor(code: ProvisionError["code"], message: string) {
    super(message);
    this.name = "ProvisionError";
    this.code = code;
  }
}

export interface IProvisionArgs {
  db: DbOrTx;
  /** null is hosting off: nothing is created */
  hosting: IHostingClient | null;
  npo_id: number;
  /** the staff user, recorded on a key this run mints */
  by: string | null;
  /** the transport and clock for the signed test */
  send?: IPostOpts;
  /** Stripe payment method domains client for immediate best-effort
   * registration of the site's own host; omitted skips the inline call and
   * leaves the seeded row due for the partner-events cron */
  wallet_domains?: IPmdClient;
}

export interface IProvisionResult {
  site: SiteRow;
  /** `ready` once the event endpoint's signed test was answered 204 */
  ready: boolean;
}

const held = (v: string | null | undefined) => v?.trim() || null;

/** the address and notification email the site is told: from the nonprofit's
 * approved registration, the street falling back to what the nonprofit holds;
 * the email falls back to the first member's. read on every attempt, so an
 * edit reaches the site on the next one */
async function org_contact(
  db: DbOrTx,
  npo: { id: number; street_address: string | null },
  member_email: string | undefined
) {
  const [reg] = await db
    .select({
      street: registrations.o_street,
      city: registrations.o_city,
      state: registrations.o_state,
      postal_code: registrations.o_zip,
      email: registrations.r_email,
    })
    .from(registrations)
    .where(eq(registrations.status_approved_npo_id, npo.id))
    // the latest edit wins; a missing stamp ranks last, id settles a tie
    .orderBy(
      sql`${registrations.updated_at} desc nulls last`,
      desc(registrations.id)
    )
    .limit(1);
  const notify_email = held(reg?.email) ?? held(member_email);
  if (!notify_email) {
    throw new ProvisionError(
      "no_notify_email",
      `nonprofit ${npo.id} has no registration email and no member to notify`
    );
  }
  return {
    address: {
      street: held(reg?.street) ?? held(npo.street_address),
      city: held(reg?.city),
      state: held(reg?.state),
      postal_code: held(reg?.postal_code),
    },
    notify_email,
  };
}

/** `patch` over `read` unless a write landed since; then that newer write
 * stands and the row is answered as it now is */
const write_unless_moved = async (
  db: DbOrTx,
  read: SiteRow,
  patch: SitePatch,
  opts?: { keep_lease?: boolean }
): Promise<SiteRow> =>
  (await update_site_if_unchanged(db, read, patch, opts)) ??
  (await get_site(db, read.npo_id))!;

/** the join links a row holds, unsealed: none when the column is empty */
const links_of = (sealed: string | null): IInvitation[] =>
  sealed ? JSON.parse(unseal(sealed)) : [];

/** `newer` laid over `held`, member by member (an email matched without case),
 * with every expired link dropped. an empty `newer` (a replay, or a creation
 * that failed) only drops expired links, so it never wipes links still to be
 * sent */
const merge_links = (held: IInvitation[], newer: IInvitation[]) => {
  const by = new Map(held.map((l) => [l.email.toLowerCase(), l]));
  for (const l of newer) by.set(l.email.toLowerCase(), l);
  const now = Date.now();
  return [...by.values()].filter((l) => Date.parse(l.expires_at) > now);
};

const sealed_links = (links: IInvitation[]) =>
  links.length ? seal(JSON.stringify(links)) : null;

/** keeps the links an attempt's create answer carried, while the row still
 * holds that attempt's connector key: once a newer attempt holds the row, an
 * older answer's links are dropped. `updated_at` stays, as the links change
 * nothing a guarded write compares. runs in the transaction that writes the
 * answer's tenant onto the row, so the row is never live from that answer
 * without its links: once the site opens, no later run asks hosting for them
 * again */
async function keep_links(
  tx: DbOrTx,
  site: SiteRow,
  connector_key_sealed: string | null,
  newer: IInvitation[]
): Promise<SiteRow> {
  if (newer.length === 0) return site;
  const [row] = await tx
    .select()
    .from(hosted_sites)
    .where(eq(hosted_sites.npo_id, site.npo_id))
    .for("update");
  if (!row || row.connector_key_sealed !== connector_key_sealed) {
    return row ?? site;
  }
  const [kept] = await tx
    .update(hosted_sites)
    .set({
      join_links_sealed: sealed_links(
        merge_links(links_of(row.join_links_sealed), newer)
      ),
    })
    .where(eq(hosted_sites.npo_id, site.npo_id))
    .returning();
  return kept;
}

/** the result for a row as it stands: a live site with its credentials goes on
 * to its endpoint */
const settle = (args: IProvisionArgs, site: SiteRow) =>
  site.state === "live" && !needs_credentials(site)
    ? finish_endpoint(args, site)
    : Promise.resolve({ site, ready: false });

/** a live site that has no connector key (it went live before the key existed,
 * or lost it) cannot forward connector requests until a new attempt mints one;
 * one with no platform client cannot be signed in to through the site */
const needs_credentials = (site: SiteRow) =>
  !site.connector_key_sealed || !client_of(site);

/** safe to run again at any point. a live site that is ready and holds its
 * connector key and platform client is answered with no call; a live one
 * without either starts a new attempt, which mints and sends them; a settled
 * tenant (`live` or `paused`) or label conflict hosting already holds on a
 * non-repairing row is adopted with no new credentials (a later run repairs a
 * live one missing them); a missing tenant, or one hosting holds for this
 * nonprofit in `creating` or `failed`, runs `put_tenant` so hosting creates or
 * resumes from its recorded `creation_step`. nothing already made (payments,
 * events, endpoints) is rolled back or touched */
export async function provision_site(
  args: IProvisionArgs
): Promise<IProvisionResult> {
  const { db, hosting } = args;
  if (!hosting) throw new HostingOffError();

  const early = await get_site(db, args.npo_id);
  if (early?.state === "live" && !needs_credentials(early)) {
    return finish_endpoint(args, early);
  }

  const [npo] = await db
    .select({
      id: npos.id,
      slug: npos.slug,
      name: npos.name,
      ein: listing_registration_number,
      website: npos.url,
      country: npos.hq_country,
      street_address: npos.street_address,
    })
    .from(npos)
    .where(eq(npos.id, args.npo_id));
  if (!npo) {
    throw new ProvisionError(
      "no_such_nonprofit",
      `nonprofit ${args.npo_id} not found`
    );
  }
  // what the site is told its team is. a list the site has already sent is its
  // own: it goes back as stored, each person with the money access it holds,
  // so a repair never raises anyone's access. only a site that has sent none
  // is given the Platform team as its first snapshot, everyone with money
  // (a list stored before the site existed is stale and is cleared when the
  // site is first made, so it is not read here)
  const stored = early ? await member_list(db, npo.id) : null;
  const rows = stored
    ? []
    : await db
        .select({ email: user.email })
        .from(user_npo_memberships)
        .innerJoin(user, eq(user.id, user_npo_memberships.user_id))
        .where(eq(user_npo_memberships.npo_id, npo.id))
        .orderBy(asc(user.createdAt), asc(user.id))
        // every member, up to the list's own ceiling
        .limit(MAX_MEMBERS);
  const members: Array<{ email: string; money: boolean }> =
    stored ?? rows.map((m) => ({ email: m.email, money: true }));
  // the first handoff needs a team to hand the site to; a list the site has
  // already sent may be empty (it removed everyone), and a repair sends it back
  // as it is
  if (!stored && members.length === 0) {
    throw new ProvisionError(
      "no_members",
      `nonprofit ${npo.id} has no members to hand the site to`
    );
  }

  const { address, notify_email } = await org_contact(
    db,
    npo,
    members[0]?.email
  );

  let site = await reserve_site(db, {
    npo_id: npo.id,
    slug: npo.slug,
    name: npo.name,
  });
  if (site.state === "live" && !needs_credentials(site)) {
    return finish_endpoint(args, site);
  }
  const repairing =
    site.state === "live" ||
    (site.state === "creating" && site.repair_key_ids.length > 0);

  // a retryable error may come after hosting acted on the call, so the state
  // stands and the attempt keeps its original lease window instead of
  // restarting it from the error timestamp (otherwise a 90 s put_tenant
  // timeout would push the 120 s lease out to 210 s and make the first queue
  // retry skip resuming)
  const fail = async (err: unknown): Promise<IProvisionResult> => {
    if (!(err instanceof HostingError)) throw err;
    site = await write_unless_moved(
      db,
      site,
      err.retryable
        ? { last_error: err.message }
        : { state: "failed", last_error: err.message, join_links_sealed: null },
      { keep_lease: err.retryable }
    );
    return { site, ready: false };
  };

  let tenant: ITenant | null;
  try {
    tenant = await hosting.get_tenant(site.label);
  } catch (err) {
    return fail(err);
  }

  // the members' join links come only in a create answer. a live tenant for a
  // site that has never opened and holds no links was made by a call whose
  // answer was lost (or carried none), so it is provisioned again (once any
  // in-flight attempt's lease ends): hosting answers fresh links and ends the
  // lost ones
  const links_lost =
    tenant?.npo_id === npo.id &&
    tenant.state === "live" &&
    !site.opened_at &&
    !site.join_links_sealed;
  // adopt a tenant hosting already holds when it is settled (`live` or
  // `paused`) or belongs to another nonprofit (conflict). a live site without
  // credentials (or a repair already in flight) goes through the repair path
  // instead. a matching `creating` or `failed` tenant falls through to
  // `put_tenant` (once any in-flight attempt's lease ends) so hosting resumes
  // from its recorded `creation_step`
  const adopt =
    tenant !== null &&
    !repairing &&
    !links_lost &&
    (tenant.npo_id !== npo.id ||
      tenant.state === "live" ||
      tenant.state === "paused");
  if (adopt) {
    await ensure_partner_tenant(db, npo.id);
    return settle(
      args,
      await write_unless_moved(db, site, answer_patch(site, tenant))
    );
  }

  // the run claims the row as it read it first: a concurrent run that claimed
  // it since has its own attempt in flight, and this run answers the row
  // instead of racing it
  const claimed = await db.transaction(async (tx) => {
    // a creation attempt that wrote within the lease is still in flight; only
    // a stale one, a crashed run's, is replaced
    if (await attempt_in_flight(tx, site)) return null;
    const own = await update_site_if_unchanged(tx, site, {
      state: "creating",
      last_error: null,
      // a replacement tenant must finish its own endpoint setup
      ready_at: null,
    });
    if (!own) return null;
    // hosted sites authenticate Partner API calls over `PartnerInternal`, so no
    // external `spk_` key is minted; the nonprofit still needs a
    // `partner_tenants` row for events, readiness and webhook endpoints
    await ensure_partner_tenant(tx, npo.id);
    if (own.partner_key_id && !repairing) {
      await revoke_key(tx, {
        id: own.partner_key_id,
        npo_id: npo.id,
        revoked_by: args.by,
      });
    }
    const attempt_id = crypto.randomUUID();
    // Platform's client at the site's sign-in, sent beside the connector key.
    // stored now for a creation, on success for a repair
    const platform_client = mint_platform_client();
    // the site's format, `bgc_` and 32 random bytes as base64url (the site
    // refuses any other), sealed to be the bearer of forwarded connector
    // requests. a creation stores it here because hosting may act on the call
    // and lose its answer, and a later run adopting that tenant must hold the
    // key. a repair leaves both credentials on the row until hosting has taken
    // them (below), so a refused repair keeps what the site is working with
    const connector_key = `bgc_${randomBytes(32).toString("base64url")}`;
    // a repair appends its attempt token (`<uuid>@<epoch_s>`) to the pending
    // list: it owns the row, refresh or not, until its credentials are written
    // or hosting refuses it
    const row = repairing
      ? await update_site(tx, npo.id, {
          repair_key_ids: sql`array_append(${hosted_sites.repair_key_ids}, ${attempt_id} || '@' || floor(extract(epoch from now()))::bigint::text)`,
        })
      : await update_site(tx, npo.id, {
          partner_key_id: null,
          connector_key_sealed: seal(connector_key),
          ...stored_client(platform_client),
          // clear any pending repairs from before this creation
          repair_key_ids: [],
        });
    if (!repairing) {
      for (const id of own.repair_key_ids) {
        if (!id.includes("@")) {
          await revoke_key(tx, { id, npo_id: npo.id, revoked_by: args.by });
        }
      }
    }
    return {
      row,
      attempt_id,
      connector_key,
      platform_client,
      old_key_id: own.partner_key_id,
    };
  });
  if (!claimed) return settle(args, (await get_site(db, npo.id))!);
  site = claimed.row;
  const { connector_key, platform_client } = claimed;

  try {
    const { tenant: made, invitations } = await hosting.put_tenant(
      site.label,
      {
        npo_id: npo.id,
        org: {
          name: npo.name,
          ein: npo.ein || null,
          website: npo.website || null,
          country: npo.country || null,
          address,
          notify_email,
        },
        members,
        connector_key,
        platform_client,
      },
      // stable per attempt, though nothing here resends it: after a timeout a
      // later run either adopts the tenant or, past the lease, replaces the
      // attempt with a new attempt id, which hosting sees as a new request.
      // a repeat of an attempt would answer no links
      claimed.attempt_id
    );
    if (repairing) {
      // hosting has both credentials. they are written only if this repair
      // still owns the row (compare and set on its pending token), so an older
      // reply never replaces a newer attempt's credentials
      const owned = await db.transaction(async (tx) => {
        const row = await settle_repair(tx, {
          npo_id: npo.id,
          key_id: claimed.attempt_id,
          patch: {
            ...from_tenant(made),
            partner_key_id: null,
            connector_key_sealed: seal(connector_key),
            ...stored_client(platform_client),
          },
          revoke: claimed.old_key_id,
          by: args.by,
        });
        return (
          row && keep_links(tx, row, row.connector_key_sealed, invitations)
        );
      });
      if (!owned) {
        const { row } = await release_repair_key(db, {
          npo_id: npo.id,
          key_id: claimed.attempt_id,
          by: args.by,
        });
        const current = row ?? (await get_site(db, npo.id))!;
        return { site: current, ready: current.ready_at !== null };
      }
      site = owned;
    } else {
      site = await db.transaction(async (tx) =>
        keep_links(
          tx,
          await write_unless_moved(tx, site, from_tenant(made)),
          claimed.row.connector_key_sealed,
          invitations
        )
      );
    }
  } catch (err) {
    // hosting refused the repair: credentials the site is working with stay. a
    // retryable error keeps the pending token, as hosting may be using it
    if (repairing && err instanceof HostingError && !err.retryable) {
      const { row, owned } = await release_repair_key(db, {
        npo_id: npo.id,
        key_id: claimed.attempt_id,
        by: args.by,
      });
      // a repair that no longer owns the row (a newer one has claimed or
      // finished it) must not write its failure over that attempt's row
      if (!owned) {
        const current = row ?? (await get_site(db, npo.id))!;
        return { site: current, ready: current.ready_at !== null };
      }
      if (row) site = row;
    }
    return fail(err);
  }
  return settle(args, site);
}

/** registers the site's event endpoint once and counts the site ready when the
 * test delivery is answered 204. hosted sites authenticate `/api/sponsor/events`
 * over `TenantIngress`, so no event secret is pushed to hosting. a failure here
 * is kept as the site's last error, unless a newer write landed on the row, and
 * leaves the state as hosting reported it, so a rerun picks up at this step */
async function finish_endpoint(
  args: IProvisionArgs,
  site: SiteRow
): Promise<IProvisionResult> {
  const { db, hosting } = args;
  if (!hosting) throw new HostingOffError();
  const host = site_host(site.label);
  const register_host = async () => {
    if (!args.wallet_domains) return;
    await settle_wallet_host(db as Db, args.wallet_domains, host).catch((err) =>
      report_error(err, {
        where: "hosted-site-wallet-host",
        npo_id: site.npo_id,
        host,
      })
    );
  };
  if (site.ready_at) {
    await ensure_wallet_host(db, site.npo_id, host);
    await register_host();
    return { site, ready: true };
  }

  const url = events_url(site.label);
  const keep = async (message: string) => ({
    site: await write_unless_moved(db, site, { last_error: scrub(message) }),
    ready: false,
  });

  // find-or-create under a lock per nonprofit, so two runs add one endpoint
  const found = await db.transaction(async (tx) => {
    await tx.execute(
      sql`select pg_advisory_xact_lock(hashtext('hosted_site_endpoint'), ${site.npo_id})`
    );
    await ensure_partner_tenant(tx, site.npo_id);
    const held = (await list_endpoints(tx, site.npo_id)).find(
      (e) => e.url === url
    );
    if (held) {
      return { ok: true as const, id: held.id };
    }
    const made = await create_endpoint(tx, {
      npo_id: site.npo_id,
      url,
      created_by: args.by,
    });
    if (!made.ok) return { ok: false as const, code: made.code };
    return { ok: true as const, id: made.endpoint.id };
  });
  if (!found.ok) {
    return keep(`event endpoint was not registered: ${found.code}`);
  }
  const { id } = found;
  await ensure_wallet_host(db, site.npo_id, host);

  const tested = await send_test(db, site.npo_id, id, args.send);
  if (tested?.status === 204) {
    // best-effort Stripe domain registration before readiness is snapshotted,
    // so the site's first `availability.changed` already carries active wallets;
    // a transient Stripe failure stays queued for the partner-events cron
    await register_host();
    // atomically stamp `ready_at` and queue the initial `availability.changed`
    // delivery in one transaction: `update_site_if_same_live` runs first (and
    // locks the row), so a refresh recording a failure, a new attempt replacing
    // credentials, or a concurrent run exits without touching readiness or
    // deliveries; any error during queueing rolls back `ready_at` so the
    // next provision retry queues it. once committed, `sweep_events` retries
    // delivery even if the inline push below fails
    const settled = await db.transaction(async (tx) => {
      const marked = await update_site_if_same_live(tx, site, {
        ready_at: sql`now()`,
        opened_at: sql`coalesce(${hosted_sites.opened_at}, now())`,
        last_error: null,
      });
      if (!marked) return null;
      const event_id = await queue_initial_readiness(tx, site.npo_id, id);
      return { marked, event_id };
    });
    const done = settled?.marked ?? (await get_site(db, site.npo_id))!;
    if (settled?.event_id) {
      await deliver_event(db, settled.event_id, args.send).catch((err) =>
        report_error(err, {
          where: "hosted-site-initial-readiness",
          npo_id: site.npo_id,
          endpoint_id: id,
        })
      );
    }
    return {
      site: done,
      ready: done.ready_at !== null,
    };
  }
  const got = tested?.status ?? tested?.reason ?? "no answer";
  return keep(`event endpoint test was not answered 204 (${got})`);
}

/** ensures the nonprofit's current readiness event exists and queues a
 * retryable delivery for the hosted site's endpoint inside the caller's
 * readiness transaction. covers a fresh tenant (`revision === 0`, which would
 * otherwise wait for the cron), an existing one whose latest
 * `availability.changed` predates the new endpoint (skipped by `queue_missed`
 * and `fan_out_missing`), and a replacement tenant reusing the endpoint. lets
 * errors propagate so the transaction rolls back `ready_at` */
async function queue_initial_readiness(
  db: DbOrTx,
  npo_id: number,
  endpoint_id: string
): Promise<string | null> {
  // skip the async queue push: `finish_endpoint` delivers this event inline
  // once the transaction commits
  const body = await readiness(db, npo_id, { push: false });
  const key = `availability:${body.revision}`;
  const find_event = async () => {
    const [row] = await db
      .select({ id: partner_events.id })
      .from(partner_events)
      .where(
        and(
          eq(partner_events.npo_id, npo_id),
          eq(partner_events.dedupe_key, key)
        )
      );
    return row ?? null;
  };
  let event = await find_event();
  if (!event) {
    await availability_recover(db, npo_id, body);
    event = await find_event();
  }
  if (!event) return null;
  await queue_initial_delivery(db, endpoint_id, event.id);
  return event.id;
}

/** The site-live email: the welcome that replaces the acceptance email for a
 * hosted applicant, and the same email to each other member the newest create
 * answer gave a join link. Each reader's own link goes in their email, a link
 * is cleared from the row once claimed, and an expired one is dropped unsent.
 * The claim is made before the mail service is contacted, so concurrent runs
 * cannot both send; a failed send puts back what was not sent for a retry: the
 * welcome claim in any state, the unsent links (under any newer ones) only to a
 * site still `live`. If the worker stops abruptly, the claim may remain, and
 * its links be lost, even though the email never went out. */
export async function send_welcome(db: DbOrTx, npo_id: number): Promise<void> {
  const claimed = await db.transaction(async (tx) => {
    const [site] = await tx
      .select()
      .from(hosted_sites)
      .where(
        and(
          eq(hosted_sites.npo_id, npo_id),
          eq(hosted_sites.state, "live"),
          isNotNull(hosted_sites.ready_at),
          isNotNull(hosted_sites.connector_key_sealed),
          isNotNull(hosted_sites.platform_client_id),
          isNotNull(hosted_sites.platform_client_secret_sealed),
          isNotNull(hosted_sites.opened_at)
        )
      )
      .for("update");
    if (!site) return null;
    const welcome = site.from_application && !site.welcomed_at;
    const links = merge_links(links_of(site.join_links_sealed), []);
    if (!welcome && !site.join_links_sealed) return null;
    await tx
      .update(hosted_sites)
      .set({
        join_links_sealed: null,
        ...(welcome ? { welcomed_at: sql`now()` } : {}),
      })
      .where(eq(hosted_sites.npo_id, npo_id));
    return { site, welcome, links };
  });
  if (!claimed || (!claimed.welcome && claimed.links.length === 0)) return;
  const { site, welcome } = claimed;
  const host = site_host(site.label);

  /** puts back what was not sent: links under any newer ones the row holds,
   * and the welcome claim when the welcome did not go */
  const release = (unsent: IInvitation[], welcome_unsent: boolean) =>
    db.transaction(async (tx) => {
      const [row] = await tx
        .select({
          state: hosted_sites.state,
          join_links_sealed: hosted_sites.join_links_sealed,
        })
        .from(hosted_sites)
        .where(eq(hosted_sites.npo_id, npo_id))
        .for("update");
      if (!row) return;
      const put_back = {
        // unsent links go back only to a site still live: one that left live
        // while the mail was out (failed or paused) keeps whatever links it
        // holds but takes none of these back
        ...(row.state === "live"
          ? {
              join_links_sealed: sealed_links(
                merge_links(unsent, links_of(row.join_links_sealed))
              ),
            }
          : {}),
        ...(welcome_unsent ? { welcomed_at: null } : {}),
      };
      // drizzle throws on an empty set, which would replace the send's error
      if (Object.keys(put_back).length === 0) return;
      await tx
        .update(hosted_sites)
        .set(put_back)
        .where(eq(hosted_sites.npo_id, npo_id));
    });

  let links = claimed.links;
  // the applicant, who reads it as their acceptance
  let applicant: { email: string; first_name: string } | null = null;
  let npo_name: string;
  try {
    if (welcome) {
      const [to] = await db
        .select({
          email: registrations.r_id,
          first_name: registrations.r_first_name,
          npo_name: npos.name,
        })
        .from(registrations)
        .innerJoin(npos, eq(npos.id, registrations.status_approved_npo_id))
        .where(eq(registrations.status_approved_npo_id, npo_id))
        .orderBy(
          sql`${registrations.updated_at} desc nulls last`,
          desc(registrations.id)
        )
        .limit(1);
      if (!to) throw new Error(`no application for nonprofit ${npo_id}`);
      applicant = { email: to.email, first_name: to.first_name || "there" };
      npo_name = to.npo_name;
    } else {
      const [npo] = await db
        .select({ name: npos.name })
        .from(npos)
        .where(eq(npos.id, npo_id));
      if (!npo) return;
      npo_name = npo.name;
    }
  } catch (err) {
    await release(links, welcome);
    throw err;
  }

  const mails: Array<{
    email: string;
    first_name: string;
    link: IInvitation | null;
  }> = [];
  if (applicant) {
    const own = applicant.email.toLowerCase();
    const link = links.find((l) => l.email.toLowerCase() === own) ?? null;
    links = links.filter((l) => l !== link);
    mails.push({
      email: applicant.email,
      first_name: applicant.first_name,
      link,
    });
  }
  for (const link of links) {
    mails.push({ email: link.email, first_name: "there", link });
  }

  const unsent: IInvitation[] = [];
  let welcome_unsent = false;
  let first_error: unknown = null;
  for (const mail of mails) {
    const { node, subject } = site_live.template({
      first_name: mail.first_name,
      npo_name,
      site_host: host,
      email: mail.email,
      join: mail.link
        ? { url: mail.link.join_url, expires_at: mail.link.expires_at }
        : undefined,
    });
    try {
      await send_email_or_throw({ node, subject, to: [mail.email] });
    } catch (err) {
      first_error ??= err;
      if (mail.link) unsent.push(mail.link);
      if (mail === mails[0] && applicant) welcome_unsent = true;
    }
  }
  if (first_error) {
    await release(unsent, welcome_unsent);
    throw first_error;
  }
}
