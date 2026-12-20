import { RouterContextProvider } from "react-router";
import { partner_internal_npo_context } from "$/cloudflare";
import { MEMBER_HEADER } from "$/partner/member-gate";
import { type IMember, put_members } from "$/partner/members";
import type { DbOrTx } from "$/pg/queries/helpers";
import { hosted_sites } from "$/pg/schema/hosted-sites";
import type { TestDb } from "$/pg/test-utils/pglite";

/** the person signed in on the site, as the site may send it */
export const MEMBER = " Pat@Example.org ";

/** a live hosted site for `npo_id` on the Service Binding, whose list gives
 * `MEMBER` money access unless `members` says otherwise (null: no list) */
export async function seed_hosted_member(
  db: TestDb["db"],
  npo_id: number,
  o: { members?: IMember[] | null; partner_key_id?: string } = {}
) {
  await db.insert(hosted_sites).values({
    npo_id,
    label: `site-${npo_id}`,
    state: "live",
    partner_key_id: o.partner_key_id ?? null,
  });
  if (o.members === null) return;
  await put_members(
    db as unknown as DbOrTx,
    npo_id,
    1,
    o.members ?? [{ email: "pat@example.org", money: true }]
  );
}

/** action args for a `/dashboard*` write the site makes over its binding.
 * `member: null` and `idem: null` send no such header. a `Blob` or bytes body
 * goes as it is, for an upload */
export function site_write(
  npo_id: number,
  path: string,
  o: {
    method: string;
    body?: unknown;
    member?: string | null;
    idem?: string | null;
    params?: Record<string, string>;
    headers?: Record<string, string>;
  }
) {
  const context = new RouterContextProvider();
  context.set(partner_internal_npo_context, npo_id);
  const member = o.member === undefined ? MEMBER : o.member;
  const headers: Record<string, string> = {
    ...(member !== null && { [MEMBER_HEADER]: member }),
    ...(o.idem != null && { "Idempotency-Key": o.idem }),
    ...o.headers,
  };
  const raw = o.body instanceof Blob || o.body instanceof Uint8Array;
  return {
    request: new Request(`https://app.test/api/partner/v1${path}`, {
      method: o.method,
      headers,
      body: raw
        ? (o.body as BodyInit)
        : typeof o.body === "string"
          ? o.body
          : JSON.stringify(o.body),
    }),
    context,
    params: o.params ?? {},
  } as never;
}

/** loader args for a `/dashboard*` GET the site makes over its binding.
 * `member: null` sends no member header */
export function site_get(
  npo_id: number,
  path: string,
  o: { member?: string | null; params?: Record<string, string> } = {}
) {
  const context = new RouterContextProvider();
  context.set(partner_internal_npo_context, npo_id);
  const member = o.member === undefined ? MEMBER : o.member;
  return {
    request: new Request(`https://app.test/api/partner/v1${path}`, {
      headers: member === null ? {} : { [MEMBER_HEADER]: member },
    }),
    context,
    params: o.params ?? {},
  } as never;
}
