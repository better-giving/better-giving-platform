import * as v from "valibot";
import { resp } from "@/helpers/https";
import { open_key, partner_route } from "$/partner/gate";
import { MembersBody, put_members } from "$/partner/members";
import { problem } from "$/partner/problem";
import { db } from "$/pg/db";
import type { Route } from "./+types/api.partner.v1.members";

const NO_STORE = { "cache-control": "no-store" };
const NOT_JSON = Symbol("not json");

export const loader = partner_route(async () => problem("not_found"));

/** the answer carries no email, and nothing here logs one */
export const action = partner_route(
  async ({ request, context }: Route.ActionArgs) => {
    if (request.method !== "PUT") return problem("not_found");
    const live = await open_key(db, request, "list_write", context);
    if (live instanceof Response) return live;

    const raw: unknown = await request.json().catch(() => NOT_JSON);
    if (raw === NOT_JSON) {
      return problem("unprocessable", { detail: "The body is not JSON." });
    }
    const parsed = v.safeParse(MembersBody, raw);
    if (!parsed.success) {
      // paths only: an issue's message can quote the offending value
      return problem("unprocessable", {
        errors: parsed.issues.map((i) => ({
          path: v.getDotPath(i) ?? "",
          message: "is not valid",
        })),
      });
    }
    const { version, members } = parsed.output;
    await put_members(db, live.npo_id, version, members);
    return resp.json({ ok: true }, 200, NO_STORE);
  }
);
