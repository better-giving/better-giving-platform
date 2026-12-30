import { href } from "react-router";
import type { IDonationIntent } from "@/donations";

export async function post_intent(intent: IDonationIntent): Promise<Response> {
  const body = JSON.stringify(intent);
  const post = () =>
    fetch(href("/api/donation-intents"), { method: "POST", body });

  // frames can be denied access to Web Locks.
  if (window.self !== window.top || !navigator.locks) return post();

  // each POST replaces the donations cookie with its snapshot plus one grant.
  return navigator.locks.request("donation-intents", post);
}
