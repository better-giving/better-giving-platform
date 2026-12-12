import { valibotResolver } from "@hookform/resolvers/valibot";
import type { ActionFunction } from "react-router";
import { getValidatedFormData } from "remix-hook-form";
import { report_error } from "#/errors/report";
import { email_subs, type IEmailSubs } from "#/types/hubspot-subscription";
import { hubspot as hubspot_env } from "$/env";
import { hubspot_form_submit } from "$/kit/hubspot";

export const action: ActionFunction = async ({ request }) => {
  const type = request.headers.get("content-type") ?? "";
  if (
    !type.includes("application/x-www-form-urlencoded") &&
    !type.includes("multipart/form-data")
  ) {
    return new Response("Unsupported content type", { status: 400 });
  }

  const r = request.clone();
  const form = await r.formData();
  const intent = form.get("intent");

  if (intent === "subscribe") {
    const fv = await getValidatedFormData<IEmailSubs>(
      form,
      valibotResolver(email_subs)
    );
    if (fv.errors) return fv;

    try {
      await hubspot_form_submit(
        hubspot_env.portal_id,
        hubspot_env.subs_form_id,
        [{ name: "email", value: fv.data.email }]
      );
    } catch (err) {
      report_error(err, { during: "newsletter signup" });
      return "error";
    }
    return "success";
  }

  return new Response("Invalid intent", { status: 400 });
};
