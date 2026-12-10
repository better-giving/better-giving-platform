import { ExtLink, Field } from "@better-giving/ui";
import { Form, href, Link, redirect, useNavigation } from "react-router";
import { app_name } from "#/constants/env";
import { db } from "$/pg/db";
import { site_exists } from "$/site-auth/flow";
import type { Route } from "./+types/route";

export { ErrorBoundary } from "#/components/error";

export const meta: Route.MetaFunction = () => [
  { title: `Sign in with your hosted site - ${app_name}` },
  { name: "robots", content: "noindex" },
];

const SITE_LABEL = /^[a-z0-9]+(-[a-z0-9]+)*$/;

/** the address as typed: a bare label, or the full `<label>.better.giving` */
const label_of = (raw: string) =>
  raw
    .trim()
    .toLowerCase()
    .replace(/^https?:\/\//, "")
    .replace(/\.better\.giving\/?$/, "");

/** the first step of signing in through a site: a live site at that address
 * sends the person to its sign-in (`/auth/site/<label>`); none says so */
export const action = async ({ request }: Route.ActionArgs) => {
  const form = await request.formData();
  const typed = String(form.get("site") ?? "");
  const label = label_of(typed);
  const found = SITE_LABEL.test(label) ? await site_exists(db, label) : null;
  if (!found) {
    return {
      site: typed,
      error: "No hosted site has that address. Check it and try again.",
    };
  }
  return redirect(href("/auth/site/:label", { label: found }));
};

export default function Page({ actionData }: Route.ComponentProps) {
  const nav = useNavigation();
  const busy = nav.state !== "idle";
  return (
    <div className="grid justify-items-center gap-3.5 px-4 py-14 text-gray-11">
      <Form method="POST" className="solo-card">
        <h1 className="text-center text-2xl sm:text-3xl font-bold text-gray-12">
          Sign in with
          <br />
          your hosted site
        </h1>
        <p className="text-center text-balance max-sm:text-sm mt-2">
          Enter your site's address and we'll take you to its sign-in page.
        </p>
        <Field
          label="Site address"
          name="site"
          id="site-address"
          placeholder="lantern-street"
          suffix=".better.giving"
          defaultValue={actionData?.site}
          error={actionData?.error}
          autoComplete="off"
          classes="mt-6"
        />
        <button
          type="submit"
          disabled={busy}
          className="btn btn-field btn-primary w-full mt-6"
        >
          Continue
        </button>
        <Link
          to={href("/login")}
          className="mt-5 link font-medium underline text-center max-sm:text-sm justify-self-center"
        >
          Back to log in
        </Link>
      </Form>
      <span className="text-xs sm:text-sm text-center w-80">
        By signing in, you agree to our{" "}
        <ExtLink href={href("/privacy-policy")} className="link">
          Privacy Policy
        </ExtLink>
        ,{" "}
        <ExtLink href={href("/terms-of-use")} className="link">
          Terms of Use (Donors)
        </ExtLink>
        , and{" "}
        <ExtLink href={href("/terms-of-use-npo")} className="link">
          Terms of Use (Nonprofits)
        </ExtLink>
      </span>
    </div>
  );
}
