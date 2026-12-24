import { Outlet, useRouteLoaderData } from "react-router";
import { IdentitySummary } from "#/pages/registration/identity-summary";
import { ProgressIndicator } from "#/pages/registration/progress-indicator";
import Reference from "#/pages/registration/reference";
import type { Reg$IdData } from "#/pages/registration/types";
import { Progress } from "@/reg/progress";

export default function Layout() {
  const { reg, user, connect_routing } = useRouteLoaderData(
    "routes/_app.register.$reg_id"
  ) as Reg$IdData;
  const prog = new Progress(reg, connect_routing);

  return (
    <div className="grid w-full justify-items-center px-5 md:px-0">
      <div className="w-full md:w-[90%] max-w-250 md:pt-8 grid md:grid-cols-[auto_1fr] bg-card rounded-card border border-hairline">
        <ProgressIndicator
          step={prog.step}
          o_type={reg.o_type}
          details_done={!!prog.fs_details}
          classes="md:min-w-48 lg:min-w-62 md:mr-14"
        />

        <div className="grid z-10 w-full px-6 py-8 md:p-0 md:pr-8">
          <Outlet context={user} />
        </div>
        <IdentitySummary reg={reg} classes="col-span-full md:mt-8" />
        <Reference id={reg.id} classes="col-span-full" />
      </div>
    </div>
  );
}
