import { RouteProgress } from "@better-giving/ui";
import { useEffect, useState, useSyncExternalStore } from "react";
import { use_route_progress } from "#/hooks/use-route-progress";

// a layout that draws the route-load line itself (the dashboard frame) holds
// a claim while it is mounted. a run belongs to whoever had the line when it
// started: the root line skips a run begun under a claim and finishes one
// begun without, even after the landing mounts a frame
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
  const claimed = useSyncExternalStore(
    subscribe,
    () => claims > 0,
    () => false
  );
  // latched on the run's first value, not read per render: entering a
  // dashboard mounts the frame (and its claim) in the very commit the run
  // lands, and the run must still reach 100 and fade here. a run begun inside
  // a frame stays the frame's to the end, so leaving one never swaps its
  // sidebar-edge line for a full-width one mid-run
  const [run, set_run] = useState({ value, root: !claimed });
  if (run.value !== value) {
    const starts =
      value != null &&
      value !== 100 &&
      (run.value == null || run.value === 100);
    set_run({ value, root: starts ? !claimed : run.root });
  }
  if (!run.root || value == null) return null;
  return (
    <div className="pointer-events-none fixed inset-x-0 inset-bs-0 z-top">
      <RouteProgress value={value} />
    </div>
  );
}
