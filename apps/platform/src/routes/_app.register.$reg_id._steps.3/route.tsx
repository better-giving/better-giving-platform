import { redirect } from "react-router";
import { step_loader } from "#/pages/registration/data/step-loader";
import { update_action } from "#/pages/registration/update-action";
import { Progress } from "@/reg/progress";
import { next_step, routes, steps } from "@/reg/routes";
import { fs_details_type, needs_us_choice } from "@/reg/schema";
import { stripe as stripe_env } from "$/env";
import type { Route } from "./+types/route";
import { DocumentsForm } from "./documents-form";

export { ErrorBoundary } from "#/components/error";

/** documents are the one conditional step — `Progress` lets a 501(c)(3) past
 * it (a seeded identity already opens banking), so `step_loader`'s "not that
 * far yet" guard never fires here and a stale link would ask a 501(c)(3) for
 * documents nobody reviews. redirect forward only, and only when `Progress`
 * puts the visitor past 3: `step_loader` owns the backward direction and sends
 * anyone at or below 3 back here, so a forward redirect outside that gate
 * ping-pongs into a hard error page. stored rows exist as 501c3-with-no-EIN,
 * and with no `o_type` at all — both sit AT 3, fall through to the form, and
 * cannot finish it: `fs_docs` requires a fiscal sponsorship type. the u.s.
 * fiscal sponsorship paths answer theirs on a page of their own. */
export const loader = async (args: Route.LoaderArgs) => {
  const res = await step_loader(3)(args);
  if (res instanceof Response) return res;
  if (needs_us_choice(res)) return redirect(`../${routes.identity}`);
  if (fs_details_type(res.o_type)) return redirect(`../${steps.fs_details}`);
  const prog = new Progress(res, stripe_env.connect_routing);
  if (res.o_type === "501c3" && prog.step > 3) {
    return redirect(`../${steps.banking}`);
  }
  return res;
};

export const action = update_action(next_step[3]);

export default function Page({ loaderData: reg }: Route.ComponentProps) {
  return <DocumentsForm reg={reg} />;
}
