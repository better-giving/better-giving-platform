import { data } from "react-router";
import { safeParse } from "valibot";
import { report_error } from "@/errors/report";
import { search } from "@/helpers/https";
import { regs_search } from "@/reg/schema";
import { regs } from "$/pg/queries/registration";
import type { Route } from "./+types/route";

export const loader = async ({ url }: Route.LoaderArgs) => {
  const p = safeParse(regs_search, search(url));

  if (p.issues) {
    throw new Response(p.issues[0].message, { status: 400 });
  }
  try {
    return data(await regs(p.output));
  } catch (err) {
    // page 1 failing is the page's failure. a later page failing is not the
    // reviewer's: it comes back as an empty page with no cursor, so the loaded
    // rows stay and the table has nothing more to offer
    if (!p.output.next) throw err;
    report_error(err, { where: "applications list next page" });
    return data({
      items: [],
      next: undefined,
      error: true as const,
    });
  }
};
