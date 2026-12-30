import { href } from "react-router";
import type { IDonationIntent } from "@/donations";

export async function post_intent(intent: IDonationIntent): Promise<Response> {
  const body = JSON.stringify(intent);
  const post = () =>
    fetch(href("/api/donation-intents"), { method: "POST", body });

  // frames can be denied access to Web Locks.
  if (window.self !== window.top || !navigator.locks) return post();

  // overlapping requests can overwrite each other's receipt grants.
  return navigator.locks.request("donation-intents", post);
}
