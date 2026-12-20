import * as v from "valibot";
import { DEFAULT_EXPECTED_MONTHLY_DONATIONS_AMOUNT } from "@/banking/defaults";
import { Currency, RequirementsBody } from "$/partner/dashboard/banking-bodies";
import { no_store } from "$/partner/dashboard/page";
import { wise_quote, wise_requirements } from "$/partner/dashboard/wise-relay";
import { read_body } from "$/partner/dashboard/writes";
import { partner_route } from "$/partner/gate";
import { open_member } from "$/partner/member-gate";
import { problem } from "$/partner/problem";
import { db } from "$/pg/db";
import type { Route } from "./+types/api.partner.v1.dashboard_.banking_.requirements";

const Query = v.object({
  currency: Currency,
  amount_minor: v.optional(
    v.pipe(
      v.string(),
      v.regex(/^\d{1,12}$/),
      v.transform(Number),
      v.minValue(1)
    )
  ),
});

/** the account fields wise needs for a bank account in `currency`, priced
 * for the monthly amount the nonprofit expects (the form's default when it
 * names none). the quote id comes back for the follow-up POST */
export const loader = partner_route(
  async ({ request, context }: Route.LoaderArgs) => {
    const m = await open_member(db, request, "read", context);
    if (m instanceof Response) return m;

    const params = Object.fromEntries(new URL(request.url).searchParams);
    const q = v.safeParse(Query, params);
    if (!q.success) {
      return problem("invalid_request", {
        errors: q.issues.map((i) => ({
          path: v.getDotPath(i) ?? "",
          message: "is not valid",
        })),
      });
    }
    const dollars =
      q.output.amount_minor === undefined
        ? Number(DEFAULT_EXPECTED_MONTHLY_DONATIONS_AMOUNT)
        : q.output.amount_minor / 100;

    const quote = await wise_quote(q.output.currency, dollars);
    if (!quote.ok) return quote.response;
    const reqs = await wise_requirements(quote.data.id);
    if (!reqs.ok) return reqs.response;
    return no_store({ quote_id: quote.data.id, requirements: reqs.data });
  }
);

/** the fields again once some are answered: a country or a bank type can
 * open fields the first answer did not list. it writes nothing, so it is
 * charged as a read */
export const action = partner_route(
  async ({ request, context }: Route.ActionArgs) => {
    if (request.method !== "POST") return problem("not_found");
    const m = await open_member(db, request, "read", context);
    if (m instanceof Response) return m;

    const body = await read_body(request, RequirementsBody);
    if (body instanceof Response) return body;

    const reqs = await wise_requirements(body.quote_id, body.recipient);
    if (!reqs.ok) return reqs.response;
    return no_store({ quote_id: body.quote_id, requirements: reqs.data });
  }
);
