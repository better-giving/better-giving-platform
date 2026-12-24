import { npo_new } from "#/routes/platform.applications_.$id.$verdict/npo-new";
import { report_error } from "@/errors/report";
import { Progress } from "@/reg/progress";
import { base_url, stripe as stripe_env } from "$/env";
import { bg_sales } from "$/kit/slack";
import { reg_get } from "$/pg/queries/registration";

/** approves the application whose agreement was just signed: staff passed it
 * when they sent the agreement. reads the row again, since staff can have
 * rejected or approved it while the message was in the queue. nothing retries
 * a failure, so staff are told to approve it by hand */
export const approve_signed = async (id: string) => {
  try {
    const reg = await reg_get(id);
    if (
      reg?.status !== "02" ||
      !reg.fsa_released_at ||
      !reg.o_fsa_signed_doc_url
    ) {
      return;
    }
    const routing_on = stripe_env.connect_routing;
    const r = new Progress(reg, routing_on).banking_with(routing_on);
    if (!r) throw new Error("signed registration has incomplete steps");
    console.info("NPO approved:", await npo_new(r));
  } catch (err) {
    // `npo_new` refuses with a `Response`
    const cause =
      err instanceof Response
        ? new Error(`${err.status}: ${await err.clone().text()}`)
        : err;
    report_error(cause, { reg_id: id, during: "approval on signature" });
    try {
      await bg_sales.send_alert({
        from: "Better Giving registration",
        title: "A signed application needs approval by hand",
        body: "The applicant signed the fiscal sponsorship agreement, but the approval didn't go through.",
        fields: [{ name: "Registration ID", value: id }],
        action: {
          text: "Review application",
          url: new URL(`/platform/applications/${id}`, base_url).toString(),
        },
      });
    } catch (alert_err) {
      report_error(alert_err, { reg_id: id, during: "signed alert" });
    }
  }
};
