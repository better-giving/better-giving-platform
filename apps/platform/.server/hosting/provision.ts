import { randomBytes } from "node:crypto";
import { and, asc, desc, eq, isNotNull, isNull, sql } from "drizzle-orm";
import { site_live } from "emails";
import { send_email_or_throw } from "../email";
import { mint_key, revoke_key, seal } from "../partner/keys";
import { MAX_MEMBERS, member_list } from "../partner/members";
import { send_test } from "../partner/webhook-deliveries";
import {
  create_endpoint,
  list_endpoints,
  load as load_endpoint,
  secrets_of,
} from "../partner/webhook-endpoints";
import type { IPostOpts } from "../partner/webhook-send";
import type { DbOrTx } from "../pg/queries/helpers";
import { user } from "../pg/schema/auth";
import { hosted_sites } from "../pg/schema/hosted-sites";
import { npos } from "../pg/schema/npo";
import { registrations } from "../pg/schema/registration";
import { user_npo_memberships } from "../pg/schema/user";
import {
  HostingError,
  HostingOffError,
  type IHostingClient,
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
  sites_with_live_key,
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
  patch: SitePatch
): Promise<SiteRow> =>
  (await update_site_if_unchanged(db, read, patch)) ??
  (await get_site(db, read.npo_id))!;

/** the result for a row as it stands: a live site goes on to its endpoint */
const settle = (args: IProvisionArgs, site: SiteRow) =>
  site.state === "live"
    ? finish_endpoint(args, site)
    : Promise.resolve({ site, ready: false });

/** a live site that has no connector key (it went live before the key existed,
 * or lost it) cannot forward connector requests until a new attempt mints one;
 * one with no platform client cannot be signed in to through the site; one
 * whose partner key is revoked or missing cannot create payments or take
 * events, so it needs a new partner key sent to hosting */
const needs_key = async (db: DbOrTx, site: SiteRow) =>
  !site.connector_key_sealed ||
  !client_of(site) ||
  !(await sites_with_live_key(db, [site.npo_id])).has(site.npo_id);

/** safe to run again at any point. a live site that is ready and holds its
 * connector key and a live partner key is answered with no call; a live one
 * without a key, or whose partner key was revoked, starts a new attempt, which
 * mints and sends the keys; a tenant hosting already holds
 * on a row that is not live is adopted with no new key (a later run gives a
 * live one its key); only a tenant hosting does not know mints a key and is
 * created. nothing already made (payments, events, endpoints) is rolled back
 * or touched */
export async function provision_site(
  args: IProvisionArgs
): Promise<IProvisionResult> {
  const { db, hosting } = args;
  if (!hosting) throw new HostingOffError();

  const early = await get_site(db, args.npo_id);
  if (early?.state === "live" && !(await needs_key(db, early))) {
    return finish_endpoint(args, early);
  }

  const [npo] = await db
    .select({
      id: npos.id,
      slug: npos.slug,
      name: npos.name,
      ein: npos.registration_number,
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
  if (site.state === "live" && !(await needs_key(db, site))) {
    return finish_endpoint(args, site);
  }
  const repairing = site.state === "live";

  // a retryable error may come after hosting acted on the call, so the state
  // stands: a creating row keeps its attempt's key in flight, and writing the
  // error restarts that attempt's lease
  const fail = async (err: unknown): Promise<IProvisionResult> => {
    if (!(err instanceof HostingError)) throw err;
    site = await write_unless_moved(
      db,
      site,
      err.retryable
        ? { last_error: err.message }
        : { state: "failed", last_error: err.message }
    );
    return { site, ready: false };
  };

  let tenant: ITenant | null;
  try {
    tenant = await hosting.get_tenant(site.label);
  } catch (err) {
    return fail(err);
  }

  // a live site without a connector key is a tenant hosting already holds, so
  // adopting it would leave it keyless: it gets a new attempt instead
  if (tenant && !repairing) {
    return settle(
      args,
      await write_unless_moved(db, site, answer_patch(site, tenant))
    );
  }

  // the key is shown once, so a key from an earlier run that hosting never
  // received is revoked and replaced. the run claims the row as it read it
  // first: a concurrent run that claimed it since has its own key in flight,
  // and this run answers the row instead of revoking that key
  const claimed = await db.transaction(async (tx) => {
    // a creation attempt that wrote within the lease is still in flight; only
    // a stale one, a crashed run's, has its key replaced
    if (await attempt_in_flight(tx, site)) return null;
    const own = await update_site_if_unchanged(tx, site, {
      state: "creating",
      last_error: null,
      // a replacement tenant must finish its own endpoint setup
      ready_at: null,
    });
    if (!own) return null;
    // a repair keeps the working partner key until hosting has the new one
    if (own.partner_key_id && !repairing) {
      await revoke_key(tx, {
        id: own.partner_key_id,
        npo_id: npo.id,
        revoked_by: args.by,
      });
    }
    const minted = await mint_key(tx, { npo_id: npo.id, minted_by: args.by });
    // Platform's client at the site's sign-in, sent beside the keys. it is
    // stored like the connector key: now for a creation, on success for a repair
    const platform_client = mint_platform_client();
    // the site's format, `bgc_` and 32 random bytes as base64url (the site
    // refuses any other), sealed to be the bearer of forwarded connector
    // requests. a creation stores it here because hosting may act on the call
    // and lose its answer, and a later run adopting that tenant must hold the
    // key. a repair leaves both keys on the row until hosting has taken them
    // (below), so a refused repair keeps the keys the site is working with
    const connector_key = `bgc_${randomBytes(32).toString("base64url")}`;
    // a repair appends its key to the pending list: it owns the row, refresh
    // or not, until its keys are written or hosting refuses it. an earlier
    // repair's unconfirmed key stays listed, as hosting may be using it, and is
    // revoked with the old key once this repair succeeds
    const row = repairing
      ? await update_site(tx, npo.id, {
          repair_key_ids: sql`array_append(${hosted_sites.repair_key_ids}, ${minted.id})`,
        })
      : await update_site(tx, npo.id, {
          partner_key_id: minted.id,
          connector_key_sealed: seal(connector_key),
          ...stored_client(platform_client),
          // the pending repair keys are revoked below: a late reply from one
          // of those repairs must no longer match the row
          repair_key_ids: [],
        });
    // a creation has nothing to wait for and revokes every pending key now
    if (!repairing) {
      for (const id of own.repair_key_ids) {
        await revoke_key(tx, { id, npo_id: npo.id, revoked_by: args.by });
      }
    }
    return {
      row,
      key: minted.key,
      key_id: minted.id,
      connector_key,
      platform_client,
      old_key_id: own.partner_key_id,
    };
  });
  if (!claimed) return settle(args, (await get_site(db, npo.id))!);
  site = claimed.row;
  const { key, connector_key, platform_client } = claimed;

  try {
    const { tenant: made } = await hosting.put_tenant(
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
        partner_key: key,
        connector_key,
        platform_client,
      },
      // stable per attempt, though nothing here resends it: after a timeout a
      // later run either adopts the tenant or, past the lease, replaces the
      // attempt with a new key id, which hosting sees as a new request
      claimed.key_id
    );
    if (repairing) {
      // hosting has both keys. they are written only if this repair still
      // owns the row (compare and set on its pending key), and the old
      // partner key and every other pending key are revoked in the same
      // transaction, so an older reply never replaces a newer attempt's keys
      const owned = await settle_repair(db, {
        npo_id: npo.id,
        key_id: claimed.key_id,
        patch: {
          ...from_tenant(made),
          partner_key_id: claimed.key_id,
          connector_key_sealed: seal(connector_key),
          ...stored_client(platform_client),
        },
        revoke: claimed.old_key_id,
        by: args.by,
      });
      if (!owned) {
        // a newer attempt owns the row: only this repair's key goes
        const { row } = await release_repair_key(db, {
          npo_id: npo.id,
          key_id: claimed.key_id,
          by: args.by,
        });
        const current = row ?? (await get_site(db, npo.id))!;
        return { site: current, ready: current.ready_at !== null };
      }
      site = owned;
    } else {
      site = await write_unless_moved(db, site, from_tenant(made));
    }
  } catch (err) {
    // hosting refused the repair: nothing holds its key, so it goes, and the
    // keys the site is working with stay. a retryable error keeps the pending
    // key, as hosting may be using it
    if (repairing && err instanceof HostingError && !err.retryable) {
      // only this repair's own key is revoked and delisted, in one
      // transaction, whether the refusal comes inside its lease or past it;
      // other attempts' keys stay listed
      const { row, owned } = await release_repair_key(db, {
        npo_id: npo.id,
        key_id: claimed.key_id,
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

/** registers the site's event endpoint once, hands its secret to the site and
 * counts the site ready when the signed test is answered 204. a failure here
 * is kept as the site's last error, unless a newer write landed on the row, and
 * leaves the state as hosting reported it, so a rerun picks up at this step */
async function finish_endpoint(
  args: IProvisionArgs,
  site: SiteRow
): Promise<IProvisionResult> {
  const { db, hosting } = args;
  if (!hosting) throw new HostingOffError();
  // a tenant adopted with its partner key revoked is not ready, though its
  // endpoint passed: the next run gives it a new key
  const key_live = async (s: SiteRow) =>
    (await sites_with_live_key(db, [s.npo_id])).has(s.npo_id);
  if (site.ready_at) return { site, ready: await key_live(site) };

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
    const held = (await list_endpoints(tx, site.npo_id)).find(
      (e) => e.url === url
    );
    if (held) {
      const row = (await load_endpoint(tx, site.npo_id, held.id))!;
      return { ok: true as const, id: held.id, secret: secrets_of(row)[0] };
    }
    const made = await create_endpoint(tx, {
      npo_id: site.npo_id,
      url,
      created_by: args.by,
    });
    if (!made.ok) return { ok: false as const, code: made.code };
    return { ok: true as const, id: made.endpoint.id, secret: made.secret };
  });
  if (!found.ok) {
    return keep(`event endpoint was not registered: ${found.code}`);
  }
  const { id, secret } = found;

  try {
    await hosting.put_events(
      site.label,
      { npo_id: site.npo_id, url, secret },
      // the endpoint and the site's current key id: a replacement tenant reuses
      // the endpoint, and must still be sent its secret as a new request
      [id, site.partner_key_id].filter(Boolean).join("-")
    );
  } catch (err) {
    if (!(err instanceof HostingError)) throw err;
    return keep(err.message);
  }

  const tested = await send_test(db, site.npo_id, id, args.send);
  if (tested?.status === 204) {
    // the test vouches for this tenant on this key only: a refresh recording a
    // failure, or a new attempt's key, refuses it; a version bump does not
    const done =
      (await update_site_if_same_live(db, site, {
        ready_at: sql`now()`,
        opened_at: sql`coalesce(${hosted_sites.opened_at}, now())`,
        last_error: null,
      })) ?? (await get_site(db, site.npo_id))!;
    return {
      site: done,
      ready: done.ready_at !== null && (await key_live(done)),
    };
  }
  const got = tested?.status ?? tested?.reason ?? "no answer";
  return keep(`event endpoint test was not answered 204 (${got})`);
}

/** tells the applicant their site is live, once: the acceptance email of a
 * nonprofit accepted with a hosted site. sends nothing for any other site, for
 * one that is not ready yet, or on a repeat.
 *
 * the send is claimed on the row first, so two runs at once send one mail. a
 * refused send gives the claim back and throws, for the queue to retry. a run
 * that dies between the two has claimed a mail it never sent: no mail is the
 * better of the two mistakes, and staff can see `welcomed_at` */
export async function send_welcome(db: DbOrTx, npo_id: number): Promise<void> {
  const [site] = await db
    .update(hosted_sites)
    .set({ welcomed_at: sql`now()` })
    .where(
      and(
        eq(hosted_sites.npo_id, npo_id),
        hosted_sites.from_application,
        isNotNull(hosted_sites.opened_at),
        isNull(hosted_sites.welcomed_at)
      )
    )
    .returning();
  if (!site) return;

  try {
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
    const { node, subject } = site_live.template({
      first_name: to.first_name || "there",
      npo_name: to.npo_name,
      site_host: site_host(site.label),
      email: to.email,
    });
    await send_email_or_throw({ node, subject, to: [to.email] });
  } catch (err) {
    await db
      .update(hosted_sites)
      .set({ welcomed_at: null })
      .where(eq(hosted_sites.npo_id, npo_id));
    throw err;
  }
}
