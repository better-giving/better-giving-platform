import { useCallback, useContext, useSyncExternalStore } from "react";
import {
  type NavigateOptions,
  UNSAFE_DataRouterContext,
  useLocation,
  useNavigate,
} from "react-router";

/** the router's state as of now, off `UNSAFE_DataRouterContext`:
 *  `useNavigation` renders it in a transition, which lags the click that
 *  started a navigation. */
export function use_live_router() {
  const ctx = useContext(UNSAFE_DataRouterContext);
  if (!ctx) throw new Error("Live params are read under a data router");
  return ctx.router;
}

type TSetParams = (
  /** gets a copy of the live params; returns the ones to go to */
  next: (live: URLSearchParams) => URLSearchParams,
  opts?: NavigateOptions
) => void;

/**
 * search params for a control that filters a list: the ones the page is
 * heading to while a filter loads, else the ones on screen. `useSearchParams`
 * holds the old filter until its loader is done, so a control bound to it looks
 * dead during the load, and a second pick built on it undoes the first.
 *
 * the list itself, its empty text and its load-more stay on `useSearchParams`:
 * they describe the rows on screen.
 *
 * `pages`: the paths that share these filters, when a filter's own navigation
 * can leave one for another. default: only the path on screen.
 */
export function use_live_params(
  pages?: readonly string[]
): [URLSearchParams, TSetParams] {
  const router = use_live_router();
  const navigate = useNavigate();
  const here = useLocation();

  const live = () => {
    const { navigation, location } = router.state;
    const to = navigation.location;
    if (!to) return location;
    const shared =
      to.pathname === location.pathname || pages?.includes(to.pathname);
    return shared ? to : location;
  };

  const subscribe = useCallback(
    (on_change: () => void) => router.subscribe(on_change),
    [router]
  );
  const search = useSyncExternalStore(
    subscribe,
    () => live().search,
    () => here.search
  );

  const set_params: TSetParams = (next, opts) => {
    const { pathname, search } = live();
    navigate(
      { pathname, search: next(new URLSearchParams(search)).toString() },
      opts
    );
  };

  return [new URLSearchParams(search), set_params];
}
