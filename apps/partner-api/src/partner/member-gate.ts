import * as v from "valibot";
import { type IMember, MemberEmail, member_list } from "$/partner/members";
import { problem } from "$/partner/problem";
import type { Db } from "$/pg/db";
import type { Bucket, IPartnerContext, LiveKey } from "./gate";
import { open_site } from "./site-gate";

/** the person signed in on the hosted site, sent on every `/dashboard*` call */
export const MEMBER_HEADER = "Better-Giving-Member";

export interface IOpenMember {
  key: LiveKey;
  npo_id: number;
  member: IMember;
}

/** a `/dashboard*` call made by the hosted site itself (`open_site`), charged
 * against `bucket`, for a member the site's most recent list gives money access.
 * the nonprofit is taken from the key. the member's email is never logged,
 * reported or echoed: an answer names the header, not its value */
export async function open_member(
  db: Db,
  request: Request,
  bucket: Bucket,
  context: IPartnerContext
): Promise<IOpenMember | Response> {
  const open = await open_site(db, request, bucket, context);
  if (open instanceof Response) return open;
  const { key } = open;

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
