import { api_error } from "@/helpers/api-error";
import { resp } from "@/helpers/https";
import { public_api_route, read_only } from "$/public-api";
import { token_estimate } from "$/token-estimate";
import type { Route } from "./+types/api.tokens.$code.estimate";

const cache = "public, s-maxage=30, stale-while-revalidate=60";

export const loader = public_api_route(async ({ params }: Route.LoaderArgs) => {
  const estimate = await token_estimate(params.code);
  if (!estimate) return api_error("not_found", "No token has this code.");
  return resp.json(estimate, 200, { "cache-control": cache });
});

export const action = read_only;
