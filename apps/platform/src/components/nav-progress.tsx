import { RouteProgress } from "@better-giving/ui";
import { useEffect, useSyncExternalStore } from "react";
import { use_route_progress } from "#/hooks/use-route-progress";

// a layout that draws the route-load line itself (the dashboard frame) holds
// a claim while it is mounted, and the root line draws nothing under any
// claim: the claim is released by the unmount, so the line can neither stay
// doubled nor stay gone
let claims = 0;
const listeners = new Set<() => void>();
const emit = () => {
  for (const l of listeners) l();
};
const subscribe = (l: () => void) => {
  listeners.add(l);
  return () => {
    listeners.delete(l);
  };
};

/** called by a layout that draws its own route-load line, for as long as it
 *  is mounted */
export function use_owns_route_progress() {
  useEffect(() => {
    claims++;
    emit();
    return () => {
      claims--;
      emit();
    };
  }, []);
}

/** the root's route-load line, over the whole window; the dashboard's own
 *  takes its place there (`use_owns_route_progress`) */
export function NavProgress() {
  const value = use_route_progress();
  const owned = useSyncExternalStore(
    subscribe,
    () => claims > 0,
    () => false
  );
  if (owned || value == null) return null;
  return (
    <div className="pointer-events-none fixed inset-x-0 inset-bs-0 z-top">
      <RouteProgress value={value} />
    </div>
  );
}
