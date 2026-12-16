import type { ActionFunction } from "react-router";
import { verify_qstash } from "./queue";

// A stale recurring delivery must not start a second run. Keep the separate
// grants-execute endpoint and job receivers active for accepted deliveries.
export const retired_cron: ActionFunction = async ({ request }) => {
  await verify_qstash(request);
  console.warn({
    event: "retired_schedule_delivery",
    path: new URL(request.url).pathname,
  });
  return new Response(null, { status: 204 });
};
