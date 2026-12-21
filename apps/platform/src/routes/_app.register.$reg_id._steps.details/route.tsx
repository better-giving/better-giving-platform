import { redirect, useRouteLoaderData } from "react-router";
import { step_loader } from "#/pages/registration/data/step-loader";
import { steps } from "#/pages/registration/routes";
import type { Reg$IdData } from "#/pages/registration/types";
import { update_action } from "#/pages/registration/update-action";
import { Progress } from "@/reg/progress";
import { fs_details_type } from "@/reg/schema";
import type { Route } from "./+types/route";
import { DocumentsForm } from "./documents-form";
import { ProjectForm } from "./project-form";
import { use_step_submit } from "./step-notice";

export { ErrorBoundary } from "#/components/error";

/** the u.s. fiscal sponsorship paths' step before the agreement: documents
 * for path a, the project for path b. it opens once org details is done, as
 * the agreement does; any other type goes to the agreement, whose own loader
 * sends a 501(c)(3) on to banking. */
export const loader = async (args: Route.LoaderArgs) => {
  const res = await step_loader(3)(args);
  if (res instanceof Response) return res;
  if (!fs_details_type(res.o_type)) return redirect(`../${steps.fsa}`);
  return res;
};

export const action = update_action(steps.fsa);

export default function Page({ loaderData: reg }: Route.ComponentProps) {
  const { connect_routing } = useRouteLoaderData(
    "routes/_app.register.$reg_id"
  ) as Reg$IdData;
  const step = use_step_submit();
  const done = !!new Progress(reg, connect_routing).fs_details;
  return reg.o_type === "us-model-c" ? (
    <ProjectForm reg={reg} done={done} {...step} />
  ) : (
    <DocumentsForm reg={reg} done={done} {...step} />
  );
}
