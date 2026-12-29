import { eq } from "drizzle-orm";
import * as v from "valibot";
import { resp } from "@/helpers/https";
import { MAX_RECEIPT_MSG_CHAR } from "@/npo/schema";
import { problem } from "$/partner/problem";
import { db } from "$/pg/db";
import { npo_update } from "$/pg/queries/npo";
import { npos } from "$/pg/schema/npo";
import { type IPartnerArgs, partner_route } from "../partner/gate";
import { open_site } from "../partner/site-gate";

const NO_STORE = { "cache-control": "no-store" };

const NOT_TEXT = "must be text, or null for no message";

const Body = v.object(
  {
    message: v.nullable(
      v.pipe(
        v.string(NOT_TEXT),
        v.transform((x) => x.replace(/\r\n?/g, "\n").trim()),
        v.maxLength(
          MAX_RECEIPT_MSG_CHAR,
          `must be at most ${MAX_RECEIPT_MSG_CHAR} characters`
        )
      )
    ),
  },
  NOT_TEXT
);

/** the message this nonprofit's donors get on their receipts. better.giving's
 * Settings stores a cleared one as an empty string, so a blank is null here */
export const loader = partner_route(
  async ({ request, context }: IPartnerArgs) => {
    const open = await open_site(db, request, "read", context);
    if (open instanceof Response) return open;
    const [npo] = await db
      .select({ receipt_msg: npos.receipt_msg })
      .from(npos)
      .where(eq(npos.id, open.key.npo_id));
    const message = npo?.receipt_msg?.trim() || null;
    return resp.json({ message }, 200, NO_STORE);
  }
);

export const action = partner_route(
  async ({ request, context }: IPartnerArgs) => {
    if (request.method !== "PUT") return problem("not_found");
    const open = await open_site(db, request, "list_write", context);
    if (open instanceof Response) return open;

    const raw = await request.json().catch(() => undefined);
    const body = v.safeParse(Body, raw);
    if (!body.success) {
      return problem("unprocessable", {
        errors: [{ path: "message", message: body.issues[0].message }],
      });
    }
    const message = body.output.message || null;
    await npo_update(
      db,
      open.key.npo_id,
      { receipt_msg: message },
      { source: "partner:receipt-message" }
    );
    return resp.json({ message }, 200, NO_STORE);
  }
);
