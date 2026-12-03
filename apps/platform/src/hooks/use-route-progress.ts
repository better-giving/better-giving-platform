import { useEffect, useState } from "react";
import { useNavigation } from "react-router";

/** the registry's `RouteProgress` value for the current navigation: 5 when it
 *  starts, creeping toward 95 while it runs, 100 when it lands, then `null`
 *  once the line's fade is over (the registry item ships no pacing). the one
 *  pacing rule: the root line (`NavProgress`) and the dashboard frame's both
 *  take their value from here */
export function use_route_progress(): number | null {
  const { state } = useNavigation();
  const [value, set_value] = useState<number | null>(null);

  useEffect(() => {
    if (state !== "idle") {
      // submitting → loading is one navigation: only a fresh or finished line restarts
      set_value((v) => (v == null || v === 100 ? 5 : v));
      const id = setInterval(
        () => set_value((v) => (v == null ? v : v + (95 - v) * 0.1)),
        300
      );
      return () => clearInterval(id);
    }
    set_value((v) => (v == null ? v : 100));
    const t = setTimeout(() => set_value(null), 400);
    return () => clearTimeout(t);
  }, [state]);

  return value;
}
