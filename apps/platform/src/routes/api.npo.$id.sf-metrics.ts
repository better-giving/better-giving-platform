import type { LoaderFunction } from "react-router";
import { safeParse } from "valibot";
import { admin_checks, is_resp } from "#/.server/utils";
import type { INpoMetrics } from "#/types/npo-sf-metrics";
import { resp, search } from "@/helpers/https";
import { npo_performance } from "@/nav";
import { npo_series_opts } from "@/nav/schemas";
import { nav_ltd, npo_series } from "$/pg/queries/nav";

export const loader: LoaderFunction = async (x) => {
  const p = safeParse(npo_series_opts, search(x.url));
  if (p.issues) throw resp.status(400, p.issues[0].message);
  const opts = p.output;

  const adm = await admin_checks(x);
  if (is_resp(adm)) return adm;

  const ltd = await nav_ltd();
  const series = await npo_series(adm.id, opts);
  const { points, total_return } = npo_performance(adm.id, series, ltd);

  return resp.json({
    points,
    total_return: total_return ?? 0,
  } satisfies INpoMetrics);
};
