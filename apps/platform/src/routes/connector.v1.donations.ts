import type { ActionFunctionArgs, LoaderFunctionArgs } from "react-router";
import { connector_route, open_key } from "$/connector/http";
import { list_donations } from "$/connector/reads";
import { answer_unserved } from "$/connector/unserved";
import { db } from "$/pg/db";

export const loader = connector_route(
  async ({ request, url }: LoaderFunctionArgs) => {
    const live = await open_key(db, request);
    if (live instanceof Response) return live;
    return list_donations(db, live.npo_id, url);
  }
);

// record_donation is a hosted site's action, not Platform's
export const action = connector_route(({ request }: ActionFunctionArgs) =>
  answer_unserved(db, request)
);
