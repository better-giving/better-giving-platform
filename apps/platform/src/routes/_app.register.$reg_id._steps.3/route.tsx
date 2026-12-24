import { redirect } from "react-router";
import { fsa_template_eid } from "#/.server/registration/gen-fsa-signing-url/template";
import { step_loader } from "#/pages/registration/data/step-loader";
import { update_action } from "#/pages/registration/update-action";
import { Progress } from "@/reg/progress";
import { next_step, routes, steps } from "@/reg/routes";
import { fs_details_type, needs_us_choice } from "@/reg/schema";
import { stripe as stripe_env } from "$/env";
import type { Route } from "./+types/route";
import { FsaForm } from "./fsa";
import { InternationalFsaForm } from "./fsa/international";

export { ErrorBoundary } from "#/components/error";

/** the agreement is the one conditional step — `Progress` lets a 501(c)(3) past
 * it (a seeded identity already opens banking), so `step_loader`'s "not that
 * far yet" guard never fires here and a stale link would sit a US applicant in
 * front of an agreement it has no business signing. redirect forward only, and
 * only when `Progress` puts the visitor past 3: `step_loader` owns the backward
 * direction and sends anyone at or below 3 back here, so a forward redirect
 * outside that gate ping-pongs into a hard error page. stored rows exist as
 * 501c3-with-no-EIN, and with no `o_type` at all — both sit AT 3, fall through
 * to the form, and cannot finish it: `docs_fsa` requires a fiscal sponsorship
 * type. the u.s. fiscal sponsorship paths answer their own step first, so one
 * that hasn't is sent there. */
export const loader = async (args: Route.LoaderArgs) => {
  const res = await step_loader(3)(args);
  if (res instanceof Response) return res;
  if (needs_us_choice(res)) return redirect(`../${routes.identity}`);
  const prog = new Progress(res, stripe_env.connect_routing);
  if (res.o_type === "501c3" && prog.step > 3) {
    return redirect(`../${steps.banking}`);
  }
  if (fs_details_type(res.o_type) && !prog.fs_details) {
    return redirect(`../${steps.fs_details}`);
  }
  // an unsigned packet cast from another template isn't resumed: without its
  // link, Sign asks for a packet of the current agreement
  if (
    res.o_fsa_signing_url &&
    !res.o_fsa_signed_doc_url &&
    (res.o_fsa_template_eid != null || fs_details_type(res.o_type)) &&
    res.o_fsa_template_eid !== fsa_template_eid(res.o_type)
  ) {
    return { ...res, o_fsa_signing_url: undefined };
  }
  return res;
};

export const action = update_action(next_step[3]);

export default function Page({ loaderData: reg }: Route.ComponentProps) {
  return fs_details_type(reg.o_type) ? (
    <FsaForm key={reg.updated_at} reg={reg} />
  ) : (
    <InternationalFsaForm reg={reg} />
  );
}
