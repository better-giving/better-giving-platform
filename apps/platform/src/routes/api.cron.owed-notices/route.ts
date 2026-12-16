import type { ActionFunction } from "react-router";
import { verify_qstash } from "$/kit/queue";
import { index } from "./handler";
export const action: ActionFunction = async ({ request }) => {
  await verify_qstash(request);
  await index();
  return new Response("ok", { status: 200 });
};
