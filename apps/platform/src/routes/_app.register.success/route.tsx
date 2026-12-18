import { CircleCheck } from "lucide-react";
import { href, Link, redirect, useSearchParams } from "react-router";
import { safeParse } from "valibot";
import { get_session } from "#/.server/auth";
import { steps } from "#/pages/registration/routes";
import { $int_gte1 } from "@/npo/schema";
import { landing_of } from "@/site-pages";
import { db } from "$/pg/db";
import {
  has_hosted_admin,
  held_application,
  user_reaches_npo,
} from "$/pg/queries/npo-access";
import type { Route } from "./+types/route";

/** An applicant can revisit this link during setup or after launch. Only
 * nonprofits with the classic dashboard can follow the Better Giving page prompt. */
export const loader = async ({ request, url }: Route.LoaderArgs) => {
  const id = safeParse($int_gte1, url.searchParams.get("id"));
  if (!id.success) return null;
  const { user } = await get_session(request);
  if (!user) return null;
  const reg_id = await held_application(db, id.output, user.email);
  if (reg_id) return redirect(`/register/${reg_id}/${steps.summary}`);
  if (
    user.role !== "admin" &&
    (await has_hosted_admin(db, id.output)) &&
    (await user_reaches_npo(db, user.id, id.output))
  ) {
    return redirect(landing_of(id.output));
  }
  return null;
};

export default function Page() {
  const [params] = useSearchParams();
  const name = params.get("name") || "Your organization";
  const id = params.get("id");
  return (
    // not a page container: a 32rem success card in the auth funnel, whose
    // chrome is flush-wide. it centers at every width.
    <div className="grid mx-auto px-5 max-w-lg justify-items-center">
      <CircleCheck className="text-success pictogram-lg" />
      <h1 className="text-3xl mt-10 text-center">
        {name}’s account has been created!
      </h1>
      <Link
        className="mt-6 link underline decoration-1 text-center text-lg transition duration-slow"
        to={`${href("/admin/:id/organization", { id: id ?? "invalid id" })}#page`}
      >
        Start filling out {name}’s Better Giving page and attract donors! Thank
        you!
      </Link>
    </div>
  );
}
