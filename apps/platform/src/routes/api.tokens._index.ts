import { type IToken, tokens_list } from "@better-giving/crypto";
import Fuse from "fuse.js";
import { resp } from "@/helpers/https";
import { open_coins } from "$/open-coins";
import { db } from "$/pg/db";
import { public_api_route, read_only } from "$/public-api";
import type { Route } from "./+types/api.tokens._index";

const tokens_fuse = new Fuse<IToken>(tokens_list, {
  keys: ["name", "code", "network", "symbol"],
});
const LIMIT = 10;

/** ten minutes: how far this answer can run behind the saved open coins */
const cache = "public, max-age=600, s-maxage=600";

export const loader = public_api_route(async ({ url }: Route.LoaderArgs) => {
  const q = url.searchParams.get("q") || "";

  const matches = q ? tokens_fuse.search(q).map((x) => x.item) : tokens_list;
  const is_open = await open_coins(db);

  return resp.json(matches.filter(is_open).slice(0, LIMIT), 200, {
    "cache-control": cache,
  });
});

export const action = read_only;
