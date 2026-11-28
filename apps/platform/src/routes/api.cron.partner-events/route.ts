import type { ActionFunction } from "react-router";
import { verify_qstash } from "$/kit/queue";
import { refresh_availability, sweep_events } from "$/partner/deliver";
import { db } from "$/pg/db";

/**
 * the partner sweep: availability is read for every tenant, so a rail or coin
 * that changed with no page view still writes its event, then every event whose
 * push is due goes out again. the retries for a down site are this tick; the
 * pull covers whatever it hasn't reached.
 */
export const action: ActionFunction = async ({ request }) => {
  await verify_qstash(request);
  await refresh_availability(db);
  await sweep_events(db);
  return new Response("ok", { status: 200 });
};
