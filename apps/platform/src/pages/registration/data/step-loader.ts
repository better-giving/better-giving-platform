import { eq, isNull } from "drizzle-orm";
import {
  type LoaderFunction,
  type LoaderFunctionArgs,
  redirect,
} from "react-router";
import { safeParse } from "valibot";
import { to_auth } from "#/.server/auth";
import { reg_user } from "#/pages/registration/data/reg-user";
import type { Reg$IdData } from "#/pages/registration/types";
import { resp } from "@/helpers/https";
import { Progress } from "@/reg/progress";
import { GRANT_STEP, grant_open, routes, steps } from "@/reg/routes";
import { open_docs, type IReg, reg_id, type TStatus } from "@/reg/schema";
import { stripe as stripe_env } from "$/env";
import { db } from "$/pg/db";
import { is_held_shut } from "$/pg/queries/npo-access";
import { reg_get } from "$/pg/queries/registration";
import { registrations } from "$/pg/schema/registration";

/** matches the row only while it is still the version `reg` was read at */
export const current_version = (reg: IReg) =>
  reg.updated_at == null
    ? isNull(registrations.updated_at)
    : eq(registrations.updated_at, reg.updated_at);

/** which child of `/register/:reg_id` this request matched. `params` says
 * nothing about it — the layout wraps every child alike — so the grant it hands
 * down has to name the one it is for off the url. */
const matched_child = (url: URL, rid: string): string => {
  const path = url.pathname.replace(/\/$/, "");
  const segs = path.split("/");
  const i = segs.lastIndexOf(rid);
  return i < 0 ? "" : segs.slice(i + 1).join("/");
};

/** the chrome the grant-open children render inside, so it answers to the same
 * authority they do — and to no more of them than they do. */
export const reg_loader: LoaderFunction = async ({ params, request, url }) => {
  const p = safeParse(reg_id, params.reg_id);
  if (p.issues) throw resp.status(400, p.issues[0].message);
  const rid = p.output;

  const ru = await reg_user(request, grant_open.has(matched_child(url, rid)));
  if (!ru) return to_auth(url);
  const { user } = ru;

  const row = await reg_get(rid);
  // a stale reference is a 404 the applicant can read, not a `{status:404}`
  // the chrome below then destructures a missing row out of
  if (!row) throw resp.status(404, `reg:${rid} not found`);
  const reg = await as_applicant_sees(row);
  // only owner or admin can view
  if (reg.r_id !== user.email && user.role !== "admin") {
    throw resp.status(403);
  }
  return {
    user,
    reg,
    connect_routing: stripe_env.connect_routing,
  } satisfies Reg$IdData;
};

interface IWizardExitRow {
  id: string;
  status?: TStatus | null;
  o_name?: string | null;
  status_approved_npo_id?: number | null;
}

/** where a request goes once the application has left the editable states: in
 * review, to the summary that shows it; approved, to the success page. nothing
 * while it is still editable, or for the summary screen (`step` 5) in review.
 * a write names no `step` — it has no screen to stay on. */
export const wizard_exit = (
  reg: IWizardExitRow,
  step?: Progress["step"]
): string | undefined => {
  if (reg.status === "02" && step !== 5) {
    return `/register/${reg.id}/${steps.summary}`;
  }
  if (reg.status === "03") {
    const q = new URLSearchParams({
      name: reg.o_name ?? "",
      id: `${reg.status_approved_npo_id ?? ""}`,
    });
    return `/register/${routes.success}?${q}`;
  }
};

/** an accepted application reads as in review until the nonprofit's hosted site
 * is ready: the applicant gets no admin and no email before that, and staff
 * handle a setup that failed */
const as_applicant_sees = async (reg: IReg): Promise<IReg> => {
  const npo_id = reg.status === "03" ? reg.status_approved_npo_id : null;
  if (npo_id == null || !(await is_held_shut(db, npo_id))) return reg;
  return { ...reg, status: "02", status_approved_npo_id: undefined };
};

/** where a request about signing goes unless staff sent a document that is
 * still unsigned. a draft goes to the summary too, which sends it on to the
 * step it is at. */
export const sign_exit = (
  reg: IWizardExitRow & Parameters<typeof open_docs>[0]
): string | undefined =>
  open_docs(reg).length > 0
    ? undefined
    : (wizard_exit(reg) ?? `/register/${reg.id}/${steps.summary}`);

export const step_loader =
  (this_step: Progress["step"]) =>
  async ({ params, request, url }: LoaderFunctionArgs) => {
    const ru = await reg_user(request, this_step === GRANT_STEP);
    if (!ru) return to_auth(url);
    const { user } = ru;
    const p = safeParse(reg_id, params.reg_id);
    if (p.issues) throw resp.status(400, p.issues[0].message);
    const rid = p.output;

    const row = await reg_get(rid);
    if (!row) throw resp.status(404);
    const reg = await as_applicant_sees(row);
    // only owner or admin can view
    if (reg.r_id !== user.email && user.role !== "admin") {
      throw resp.status(403);
    }

    const exit = wizard_exit(reg, this_step);
    if (exit) return redirect(exit);

    // in review, only the summary gets this far, and it shows what was
    // submitted. payout details can stop meeting `Progress` after submission
    // (routing turned off, or its only stripe account disconnected), and
    // sending it back to a step would loop: `wizard_exit` returns it here.
    if (reg.status === "02") return reg;

    const r = new Progress(reg, stripe_env.connect_routing);
    if (this_step > r.step) {
      return redirect(`../${r.step}`);
    }

    return reg;
  };
