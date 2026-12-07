import { and, eq, gt, inArray, isNull, lte, or, sql } from "drizzle-orm";
import { report_error } from "#/errors/report";
import type { INpoAdmin, IUserBookmark, IUserNpo } from "@/users/interfaces";
import type {
  IInviteNew,
  IUserDb,
  IUserRow,
  IUserXNpoUpdate,
} from "@/users/schema";
import { db } from "../db";
import { user } from "../schema/auth";
import {
  user_bookmarks,
  user_fund_memberships,
  user_invites,
  user_npo_memberships,
} from "../schema/user";
import type { DbOrTx } from "./helpers";
import {
  reachable_npos,
  user_listed_on,
  user_opens,
  user_reaches_npo,
} from "./npo-access";

/**
 * this feeds dashboard loaders, whose return value reaches the browser, so
 * `w_form_weld_eid` must not ride along — `user_w_form_weld_eid` is the reader
 * for it.
 *
 * `IUserRow`, not `IUserDb`: the row is what the table holds, and the table
 * leaves `avatar_url` (null in 99% of rows), `signup_date`, `pay_id`, `w_form`,
 * `referral_code`, `pref_currency` and `pay_min` nullable.
 */
export async function user_get(
  email: string,
  tx: DbOrTx = db
): Promise<IUserRow | undefined> {
  const [row] = await tx
    .select({
      email: user.email,
      first_name: user.first_name,
      last_name: user.last_name,
      avatar_url: user.avatar_url,
      pref_currency: user.pref_currency,
      referral_code: user.referral_code,
      signup_date: user.signup_date,
      pay_id: user.pay_id,
      pay_min: user.pay_min,
      w_form: user.w_form,
    })
    .from(user)
    .where(eq(user.email, email))
    .limit(1);
  return row;
}

/** same projection and same caveat as `user_get`, keyed on the referral code. */
export async function user_by_referral_code(
  code: string,
  tx: DbOrTx = db
): Promise<IUserRow | undefined> {
  const [row] = await tx
    .select({
      email: user.email,
      first_name: user.first_name,
      last_name: user.last_name,
      avatar_url: user.avatar_url,
      pref_currency: user.pref_currency,
      referral_code: user.referral_code,
      signup_date: user.signup_date,
      pay_id: user.pay_id,
      pay_min: user.pay_min,
      w_form: user.w_form,
    })
    .from(user)
    .where(eq(user.referral_code, code))
    .limit(1);
  return row;
}

/**
 * address + greeting name for mailing a user known only by `user.id`;
 * undefined unless the address is verified and the user is not under a ban
 */
export async function user_contact_by_id(
  id: string,
  tx: DbOrTx = db
): Promise<{ email: string; first_name: string } | undefined> {
  const [row] = await tx
    .select({ email: user.email, first_name: user.first_name })
    .from(user)
    .where(
      and(
        eq(user.id, id),
        eq(user.emailVerified, true),
        or(
          isNull(user.banned),
          eq(user.banned, false),
          lte(user.banExpires, new Date())
        )
      )
    )
    .limit(1);
  return row;
}

/** each found user's first name, else email, by id: a label for internal
 * audit views, so unverified and banned users are named too. an id with no
 * user is absent */
export async function user_names_by_ids(
  ids: string[],
  tx: DbOrTx = db
): Promise<Map<string, string>> {
  if (ids.length === 0) return new Map();
  const rows = await tx
    .select({
      id: user.id,
      name: sql<string>`COALESCE(NULLIF(btrim(${user.first_name}), ''), ${user.email})`,
    })
    .from(user)
    .where(inArray(user.id, ids));
  return new Map(rows.map((r) => [r.id, r.name]));
}

/**
 * the user who owns the completed form filed under this document-group eid.
 *
 * the caller is a download authorization gate for a document carrying a
 * taxpayer id, and `user.w_form` has no UNIQUE behind it. two rows claiming one
 * eid means neither claim can be trusted, so this refuses rather than choosing:
 * picking either one hands the document to a 50/50 guess. the second row is
 * fetched only to notice that state — it is a failed guard upstream, not
 * something an ORDER BY should paper over.
 */
export async function user_by_w_form(
  eid: string,
  tx: DbOrTx = db
): Promise<IUserDb | undefined> {
  const rows = await tx
    .select()
    .from(user)
    .where(eq(user.w_form, eid))
    .limit(2);

  if (rows.length > 1) {
    // the eid stays out of the report. it is the key that authorizes
    // downloading a document carrying a taxpayer id, and a report reaches a
    // third-party tracker and stdout. the claimants are what makes the state
    // diagnosable — they are who has to be untangled.
    report_error(new Error("w_form eid claimed by more than one user"), {
      claimants: rows.length,
      claimant_emails: rows.map((r) => r.email),
    });
    return undefined;
  }

  return rows[0] as unknown as IUserDb | undefined;
}

/**
 * records the weld-data submission minted for this user, before they are sent
 * to the form. its own writer rather than `user_update`, whose `Partial<IUserDb>`
 * would drag this column into a type shared with client code.
 */
export async function user_w_form_weld_eid_set(
  email: string,
  eid: string,
  tx: DbOrTx = db
) {
  const [row] = await tx
    .update(user)
    .set({ w_form_weld_eid: eid })
    .where(eq(user.email, email))
    .returning({ email: user.email });

  // a write matching no row would strand the user: they are sent to a form
  // whose completion is checked against an eid that was never recorded, so the
  // refusal only surfaces after they have signed.
  if (!row) throw new Error(`no user to record weld eid against: ${email}`);
}

/**
 * the weld-data eid the server minted for this user, or null if they were never
 * sent to the form. its own reader because `user_get` and
 * `user_by_referral_code` project only the columns `IUserRow` declares, and this
 * is not one of them. undefined distinguishes "no such user" from "no eid yet".
 */
export async function user_w_form_weld_eid(
  email: string,
  tx: DbOrTx = db
): Promise<string | null | undefined> {
  const [row] = await tx
    .select({ eid: user.w_form_weld_eid })
    .from(user)
    .where(eq(user.email, email))
    .limit(1);
  return row?.eid;
}

export async function user_update(
  email: string,
  update: Partial<IUserDb>,
  tx: DbOrTx = db
) {
  // `name` is what better-auth's session user and the emails read, and the
  // profile form writes only first and last: keep it in step here, the
  // profile's writer, from the stored half the update leaves alone. same join
  // as `src/.server/auth/unverified-user.ts`, whose `backfill_names` also fills
  // the halves of an address-only lead and sets `name` only when it is empty
  const renamed =
    update.first_name !== undefined || update.last_name !== undefined;
  await tx
    .update(user)
    .set({
      // drizzle: nullable/optional mismatch on additionalFields
      ...(update as any),
      ...(renamed && {
        name: sql`concat_ws(' ', nullif(${update.first_name ?? sql`${user.first_name}`}, ''), nullif(${update.last_name ?? sql`${user.last_name}`}, ''))`,
      }),
    })
    .where(eq(user.email, email));
}

// members joined with users in one query
export async function npo_admins(npo_id: number): Promise<INpoAdmin[]> {
  const members = db
    .select({
      id: sql<string | null>`${user.id}`.as("id"),
      email: user.email,
      first_name: sql<string | null>`${user.first_name}`.as("first_name"),
      last_name: sql<string | null>`${user.last_name}`.as("last_name"),
      pending: sql<boolean>`false`.as("pending"),
    })
    .from(user)
    // the people who can open this admin: membership rows, or a hosted
    // nonprofit's list (`./npo-access`). they get its donation and banking mail
    .where(user_opens(npo_id));

  // pending invites whose invitee hasn't signed up yet — existing-user invites
  // already produced a membership row in npo_admin_tx, so left-join filters them out.
  const pending = db
    .select({
      id: sql<string | null>`null`.as("id"),
      email: user_invites.invitee,
      first_name: user_invites.invitee_first,
      last_name: sql<string | null>`null`.as("last_name"),
      pending: sql<boolean>`true`.as("pending"),
    })
    .from(user_invites)
    .leftJoin(user, eq(user.email, user_invites.invitee))
    .where(
      and(
        eq(user_invites.npo_id, npo_id),
        gt(user_invites.expire_at, new Date().toISOString()),
        sql`${user.id} is null`
      )
    );

  const rows = await members.union(pending);
  return rows as unknown as INpoAdmin[];
}

/** may open this org's admin: the membership rule, or for a hosted nonprofit
 * the site's list (`./npo-access`). a platform admin is the caller's check */
export async function npo_admin_member(
  user_id: string,
  npo_id: number
): Promise<boolean> {
  return user_reaches_npo(db, user_id, npo_id);
}

export async function npo_admin_tx(
  db: DbOrTx,
  npo_id: number,
  invite: IInviteNew,
  invitor_id: string
) {
  await db.transaction(async (tx) => {
    // only add membership if invitee already has an account
    const [invitee_user] = await tx
      .select({ id: user.id })
      .from(user)
      .where(eq(user.email, invite.invitee))
      .limit(1);

    if (invitee_user) {
      // existing account: skip the invite row entirely — there's nothing for
      // the signup hook to consume.
      await tx
        .insert(user_npo_memberships)
        .values({ user_id: invitee_user.id, npo_id })
        .onConflictDoNothing();
      return;
    }

    const pending = {
      invitee_first: invite.invitee_first_name,
      invitor_id,
      npo_name: invite.npo_name,
      expire_at: new Date(Date.now() + 5 * 60 * 1000).toISOString(),
    };
    // a re-invite from the same npo refreshes its pending row; another npo's invite is its own row
    await tx
      .insert(user_invites)
      .values({ invitee: invite.invitee, npo_id, ...pending })
      .onConflictDoUpdate({
        target: [user_invites.invitee, user_invites.npo_id],
        set: pending,
      });
  });
}

export async function userxnpo_del(
  npo_id: number,
  user_id: string,
  revoked_by: string | null = null
) {
  // loaded here so route modules that import this file do not pull node:crypto
  // into the browser bundle
  const { revoke_member_keys } = await import("../../connector/keys");
  // one transaction: a thrown revoke rolls the membership delete back
  await db.transaction(async (tx) => {
    await tx
      .delete(user_npo_memberships)
      .where(
        and(
          eq(user_npo_memberships.user_id, user_id),
          eq(user_npo_memberships.npo_id, npo_id)
        )
      );
    await revoke_member_keys(tx, {
      npo_id,
      user_id,
      revoked_by,
    });
  });
}

export async function npo_invite_del(npo_id: number, invitee: string) {
  await db
    .delete(user_invites)
    .where(
      and(eq(user_invites.invitee, invitee), eq(user_invites.npo_id, npo_id))
    );
}

export async function userxnpo_put(
  db: DbOrTx,
  npo_id: number,
  user_id: string
) {
  await db
    .insert(user_npo_memberships)
    .values({ user_id, npo_id })
    .onConflictDoNothing();
}

export async function userxnpo_update(
  db: DbOrTx,
  npo_id: number,
  user_id: string,
  update: IUserXNpoUpdate
) {
  const set = {
    ...(update.alert_pref?.banking !== undefined && {
      alert_banking: update.alert_pref.banking,
    }),
    ...(update.alert_pref?.donation !== undefined && {
      alert_donation: update.alert_pref.donation,
    }),
  };
  const held = Object.keys(set).length
    ? await db
        .update(user_npo_memberships)
        .set(set)
        .where(
          and(
            eq(user_npo_memberships.user_id, user_id),
            eq(user_npo_memberships.npo_id, npo_id)
          )
        )
        .returning({ npo_id: user_npo_memberships.npo_id })
    : [];
  if (held.length > 0) return;
  // someone who reaches a hosted nonprofit only by its site's list has no row
  // to hold their choices, so saving makes one, and only for them: a row made
  // for anyone else would be a membership, and a removed member must not be
  // able to make themselves one. it grants nothing while a list is stored,
  // which is the only time this makes it
  if (!(await user_listed_on(db, user_id, npo_id))) return;
  const insert = db
    .insert(user_npo_memberships)
    .values({ user_id, npo_id, ...set });
  await (Object.keys(set).length > 0
    ? insert.onConflictDoUpdate({
        target: [user_npo_memberships.user_id, user_npo_memberships.npo_id],
        set,
      })
    : insert.onConflictDoNothing());
}

export async function userxfund_put(
  db: DbOrTx,
  fund_id: string,
  user_id: string
) {
  await db
    .insert(user_fund_memberships)
    .values({ user_id, fund_id })
    .onConflictDoNothing();
}

export async function user_npos(user_id: string): Promise<IUserNpo[]> {
  const rows = await reachable_npos(db, user_id);
  return rows.map((r) => ({
    id: Number(r.npo_id),
    alert_pref: { banking: r.alert_banking, donation: r.alert_donation },
  }));
}

export async function user_funds(user_id: string): Promise<string[]> {
  const rows = await db
    .select({ fund_id: user_fund_memberships.fund_id })
    .from(user_fund_memberships)
    .where(eq(user_fund_memberships.user_id, user_id));
  return rows.map((r) => r.fund_id);
}

export async function user_bookmarks_list(
  user_id: string
): Promise<IUserBookmark[]> {
  const rows = await db
    .select({
      user: user_bookmarks.user_id,
      npo: user_bookmarks.npo_id,
    })
    .from(user_bookmarks)
    .where(eq(user_bookmarks.user_id, user_id));
  return rows.map((r) => ({ user: r.user, npo: Number(r.npo) }));
}

export async function user_bookmark_put(user_id: string, npo_id: number) {
  await db
    .insert(user_bookmarks)
    .values({ user_id, npo_id })
    .onConflictDoNothing();
  return { id: npo_id };
}

export async function user_bookmark_del(user_id: string, npo_id: number) {
  await db
    .delete(user_bookmarks)
    .where(
      and(
        eq(user_bookmarks.user_id, user_id),
        eq(user_bookmarks.npo_id, npo_id)
      )
    );
}
