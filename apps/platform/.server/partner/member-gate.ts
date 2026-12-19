import type { RouterContextProvider } from "react-router";
import * as v from "valibot";
import { get_site } from "../hosting/registry";
import type { Db } from "../pg/db";
import { type Bucket, type LiveKey, open_key } from "./gate";
import { type IMember, MemberEmail, member_list } from "./members";
import { problem } from "./problem";

/** the person signed in on the hosted site, sent on every `/dashboard*` call */
export const MEMBER_HEADER = "Better-Giving-Member";

export interface IOpenMember {
  key: LiveKey;
  npo_id: number;
  member: IMember;
}

type PartnerContext = Pick<Readonly<RouterContextProvider>, "get">;

/** a `/dashboard*` call: the hosted site's own key (its Service Binding, or
 * the bearer key its site row names), charged against `bucket`, and a member
 * the site's most recent list gives money access. the nonprofit is taken from the key. the
 * member's email is never logged, reported or echoed: an answer names the
 * header, not its value */
export async function open_member(
  db: Db,
  request: Request,
  bucket: Bucket,
  context?: PartnerContext
): Promise<IOpenMember | Response> {
  const key = await open_key(db, request, bucket, context);
  if (key instanceof Response) return key;

  const site = await get_site(db, key.npo_id);
  const is_binding = key.id === `binding:${key.npo_id}`;
  if (
    !site ||
    site.state === "failed" ||
    (!is_binding && site.partner_key_id !== key.id)
  ) {
    return problem("key_invalid");
  }

  const header = v.safeParse(MemberEmail, request.headers.get(MEMBER_HEADER));
  if (!header.success) {
    return problem("invalid_request", {
      errors: [{ path: MEMBER_HEADER, message: "is not valid" }],
    });
  }

  const list = await member_list(db, key.npo_id);
  const member = list?.find((m) => m.email === header.output);
  if (!member?.money) return problem("member_forbidden");

  return { key, npo_id: key.npo_id, member };
}
