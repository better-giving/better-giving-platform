import { data } from "react-router";
import { resp } from "@/helpers/https";
import { site_form_of } from "$/hosting/public";
import { db } from "$/pg/db";
import { type FormRow, form_get } from "$/pg/queries/form";
import { npo_get } from "$/pg/queries/npo";
import type { Route } from "./+types/route";

export const headers: Route.HeadersFunction = ({ loaderHeaders }) => ({
  "cache-control":
    loaderHeaders.get("cache-control") ??
    "public, s-maxage=60, stale-while-revalidate=300",
});

export interface IRecipient {
  name: string;
  hide_bg_tip?: boolean;
  donor_address_required?: boolean;
}

// the anonymous, cdn-cached payload: only what the donation widget renders
type FormPublic = Pick<
  FormRow,
  | "id"
  | "name"
  | "status"
  | "accent_primary"
  | "accent_secondary"
  | "donate_methods"
  | "increments"
  | "freq_opts"
  | "defaults"
  | "success_redirect"
  | "recipient_npo_id"
  | "recipient_fund_id"
  | "program_id"
  | "program_name"
>;

export interface ILoader extends FormPublic {
  recipient_details: IRecipient;
  base_url: string;
  /** the address of the hosted site's form to show in place of this one */
  site_form?: string;
}

export const loader = async ({ params, url }: Route.LoaderArgs) => {
  const form = await form_get(params.id);
  if (!form) throw resp.err(404, "form not found");

  const x = await npo_get(form.recipient_npo_id ?? 0);
  if (!x) throw resp.err(404, "recipient not found");

  const d: ILoader = {
    id: form.id,
    name: form.name,
    status: form.status,
    accent_primary: form.accent_primary,
    accent_secondary: form.accent_secondary,
    donate_methods: form.donate_methods,
    increments: form.increments,
    freq_opts: form.freq_opts,
    defaults: form.defaults,
    success_redirect: form.success_redirect,
    recipient_npo_id: form.recipient_npo_id,
    recipient_fund_id: form.recipient_fund_id,
    program_id: form.program_id,
    program_name: form.program_name,
    recipient_details: {
      name: x.name,
      hide_bg_tip: x.hide_bg_tip,
      donor_address_required: x.donor_address_required,
    },
    base_url: url.origin,
  };

  // a form that is off stays off, and a fund's form has no one site to go to
  const site_form =
    form.status !== "inactive" && form.recipient_npo_id
      ? await site_form_of(db, form.recipient_npo_id, form.site_form_id)
      : null;
  if (!site_form) return d;

  // never cached: a site that is paused or failed must stop getting donors at once
  return data(
    { ...d, site_form },
    { headers: { "cache-control": "private, no-store" } }
  );
};
