import type { ActionFunction } from "react-router";
import { retries_of } from "@/queue";
import { verify_qstash } from "$/kit/queue";
import { is_kind, run_handler } from "./handlers";

export const action: ActionFunction = async ({ request, params }) => {
  const raw = await verify_qstash(request);
  const event = params.event as string;
  if (!is_kind(event)) {
    console.warn(`unknown queue event: ${event}`);
    return new Response("unknown event", { status: 400 });
  }
  const payload = JSON.parse(raw);
  // qstash counts the retries already made in `upstash-retried`
  const retried = Number(request.headers.get("upstash-retried") ?? 0);
  await run_handler(event, payload, { last: retried >= retries_of(event) });
  return new Response("ok", { status: 200 });
};
