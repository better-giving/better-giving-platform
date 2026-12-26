import {
  Outlet,
  useFetchers,
  useMatch,
  useRouteLoaderData,
} from "react-router";
import { Facts } from "#/pages/registration/facts";
import { ProgressIndicator } from "#/pages/registration/progress-indicator";
import type { Reg$IdData } from "#/pages/registration/types";
import { Progress } from "@/reg/progress";
import { steps } from "@/reg/routes";

export default function Layout() {
  const { reg, user, connect_routing } = useRouteLoaderData(
    "routes/_app.register.$reg_id"
  ) as Reg$IdData;
  const prog = new Progress(reg, connect_routing);
  const in_summary = !!useMatch(`/register/:reg_id/${steps.summary}`);
  const asks_number = !!useMatch(`/register/:reg_id/${steps.fs_docs}`);
  // read, not held: `useFetcher` here would keep a refusal alive across steps
  const is_submitting = useFetchers().some(
    (f) => f.key === "reg-sub" && f.state !== "idle"
  );

  // the summary is the steps in more detail, so it has no stepper beside it
  if (in_summary) {
    return (
      <div className="grid w-full justify-items-center px-5 md:px-0">
        <div className="w-full md:w-[90%] max-w-3xl">
          <div className="px-2 py-6 md:px-4 md:pt-8 bg-card rounded-card border border-hairline">
            <Outlet context={user} />
          </div>
          {/* starts at the card's text edge: `mx-px` is its border */}
          <Facts
            reg={reg}
            locked={is_submitting}
            classes="mt-6 mx-px px-6 md:px-10"
          />
        </div>
      </div>
    );
  }

  return (
    <div className="grid w-full justify-items-center px-5 md:px-0">
      <div className="w-full md:w-[90%] max-w-250">
        <div className="md:pt-6 grid md:grid-cols-[auto_minmax(0,1fr)] bg-card rounded-card border border-hairline">
          <ProgressIndicator
            step={prog.step}
            o_type={reg.o_type}
            classes="md:min-w-48 lg:min-w-62 md:mr-14"
          />

          <div className="grid z-10 w-full px-4 py-6 sm:px-6 md:p-0 md:pr-8 md:pb-6">
            <Outlet context={user} />
          </div>
        </div>
        {/* starts at the card's text edge, the stepper's dots from md: `mx-px`
            is the card's border */}
        <Facts
          reg={reg}
          asks_number={asks_number}
          classes="mt-6 mx-px px-4 sm:px-6 md:pl-12 md:pr-8"
        />
      </div>
    </div>
  );
}
