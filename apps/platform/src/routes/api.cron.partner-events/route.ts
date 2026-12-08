import type { ActionFunction } from "react-router";
import { verify_qstash } from "$/kit/queue";
import { partner_events_tick } from "./tick";

// read statically by vercelPreset, so literals only. 800s is the pro + fluid
// ceiling: the sweep's sends are serial, each failing host costing a timeout
export const config = { maxDuration: 800 };

// a failed pass answers 500 and the queue runs the tick again
export const action: ActionFunction = async ({ request }) => {
  await verify_qstash(request);
  const ok = await partner_events_tick();
  return new Response(ok ? "ok" : "a pass failed", { status: ok ? 200 : 500 });
};
