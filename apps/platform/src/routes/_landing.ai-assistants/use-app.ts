import { useEffect, useRef, useState, useSyncExternalStore } from "react";
import { useLocation } from "react-router";
import type { ClientId } from "#/components/connector/clients";

/** the order the page shows them in */
export const APPS = [
  "claude",
  "chatgpt",
  "gemini",
] as const satisfies ClientId[];

/** the app the address names: `#claude`, or a note inside its steps, which is
 *  where a note's link goes before the script runs */
const app_in = (hash: string): ClientId | null =>
  APPS.find((id) => hash === `#${id}` || hash.endsWith(`-${id}`)) ?? null;

interface IApp {
  /** `undefined` until the page is hydrated: the server never sees the hash, so
   *  css goes by `:target` until then */
  app: ClientId | null | undefined;
  pick: (id: ClientId) => void;
}

/** the chosen app lives in the address, so a link can open any of them and a
 *  return to the page finds the same one */
export function use_app(): IApp {
  const hydrated = useSyncExternalStore(
    never_changes,
    () => true,
    () => false
  );
  const location = useLocation();
  const [picked, set_picked] = useState({
    location,
    app: app_in(location.hash),
  });
  use_jump_after_router();

  // written past the router: a navigation of its own would scroll, and an entry
  // it didn't make would pop back on Back. so its location keeps the old hash
  // until the next navigation, which then decides again
  const pick = (id: ClientId) => {
    window.history.replaceState(window.history.state, "", `#${id}`);
    set_picked({ location, app: id });
  };

  const app = picked.location === location ? picked.app : app_in(location.hash);
  return { app: hydrated ? app : undefined, pick };
}

const never_changes = () => () => {};

/** the router saves scroll positions by key, and every hash jump it didn't make
 *  (an edited address) has the same one. so its scroll restoration can take the
 *  jump back to where the page was once left. this runs after that and returns
 *  to what the address names */
function use_jump_after_router() {
  const location = useLocation();
  const handled = useRef(location);

  useEffect(() => {
    if (handled.current === location) return;
    handled.current = location;
    if (!app_in(location.hash)) return;
    document.getElementById(location.hash.slice(1))?.scrollIntoView();
  }, [location]);
}
