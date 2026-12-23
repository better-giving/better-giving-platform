import type { NavigateOptions } from "react-router";
import { use_live_params } from "#/hooks/use-live-params";
import type { INposSearchObj } from "@/npo";
import { toParsed, toRaw } from "./helpers";

/** the list, and the filter dialog open over it */
const PAGES = ["/marketplace", "/marketplace/filter"];

/** the filters the list is heading to, and a writer that builds on them */
export function use_filters() {
  const [params, set_params] = use_live_params(PAGES);

  const set_filters = (
    next: (live: INposSearchObj) => INposSearchObj,
    state?: NavigateOptions["state"]
  ) =>
    set_params((p) => toRaw(next(toParsed(p))), {
      replace: true,
      preventScrollReset: true,
      state,
    });

  return { params, filters: toParsed(params), set_filters };
}
