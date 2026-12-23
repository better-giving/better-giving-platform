import { valibotResolver } from "@hookform/resolvers/valibot";
import type { ActionFunction } from "react-router";
import { getValidatedFormData } from "remix-hook-form";
import { email_subs, type IEmailSubs } from "#/types/hubspot-subscription";
import { report_error } from "@/errors/report";
import { hubspot as hubspot_env } from "$/env";
import { hubspot_form_submit } from "$/kit/hubspot";
import { read_turnstile_token, verify_turnstile } from "$/turnstile";

export const action: ActionFunction = async ({ request }) => {
  // a json, bodiless or malformed post (multipart with no boundary) throws here
  const form = await request.formData().catch(() => null);
  if (!form) {
    return new Response("Unsupported content type", { status: 400 });
  }
  const intent = form.get("intent");

  if (intent === "subscribe") {
    const fv = await getValidatedFormData<IEmailSubs>(
      form,
      valibotResolver(email_subs)
    );
    if (fv.errors) return fv;

    const turnstile = await verify_turnstile({
      token: read_turnstile_token(form),
      request,
      action: "newsletter",
    });
    if (!turnstile.ok) return "turnstile-error";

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
