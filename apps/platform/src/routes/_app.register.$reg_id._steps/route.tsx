import { Outlet, useMatch, useRouteLoaderData } from "react-router";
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
  const in_summary = !!useMatch({
    path: `/register/:reg_id/${steps.summary}`,
    end: false,
  });

  // the summary is the steps in more detail, so it has no stepper beside it
  if (in_summary) {
    return (
      <div className="grid w-full justify-items-center px-5 md:px-0">
        <div className="w-full md:w-[90%] max-w-3xl">
          <div className="px-2 py-6 md:px-4 md:pt-8 bg-card rounded-card border border-hairline">
            <Outlet context={user} />
          </div>
          {/* starts at the card's text edge */}
          <Facts reg={reg} classes="mt-6 px-[25px] md:px-[41px]" />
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
        {/* starts at the card's text edge: from md, the stepper's dots */}
        <Facts
          reg={reg}
          classes="mt-6 px-[17px] sm:px-[25px] md:pl-[49px] md:pr-8"
        />
      </div>
    </div>
  );
}
