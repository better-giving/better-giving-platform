import { supporter_page_changes } from "@/campaign/supporter";
import { report_error } from "@/errors/report";
import { msg } from "@/queue";
import { enqueue, schedule } from "./kit/queue";
import { sc_notice_facts } from "./pg/queries/supporter-campaign";
import { npo_admins } from "./pg/queries/user";

// the emails a supporter campaign sends. call each function only after its
// write has committed. a queue that fails is reported, so it never turns a
// press that worked into an error

/** what `sc_send` was given and answered */
interface IRequest {
  campaign_id: string;
  request_id: string;
}

/** what `sc_approve` or `sc_decline` was given and answered */
interface IAnswer extends IRequest {
  kind: "campaign" | "changes";
}

async function guarded(
  campaign_id: string,
  work: () => Promise<void>
): Promise<void> {
  try {
    await work();
  } catch (err) {
    report_error(err, { where: "supporter-campaign-notice", campaign_id });
  }
}

/** a page or changes went for approval: tells every admin of the nonprofit now,
 * and again in seven days if the request still waits then */
export async function notify_requested(request: IRequest): Promise<void> {
  const { campaign_id, request_id } = request;
  await guarded(campaign_id, () =>
    schedule(msg("supporter-campaign-reminder", { campaign_id, request_id }))
  );
  await guarded(campaign_id, async () => {
    const facts = await sc_notice_facts(campaign_id);
    if (facts?.request_id !== request_id) return;
    const { page, changes } = facts;
    const event = changes
      ? ({
          event: "changes_requested",
          changed: supporter_page_changes(page, changes),
        } as const)
      : ({ event: "requested" } as const);
    for (const { email } of await npo_admins(facts.npo.id)) {
      await guarded(campaign_id, () =>
        enqueue(
          msg("supporter-campaign-notice", {
            ...event,
            campaign_id,
            request_id,
            to: email,
          })
        )
      );
    }
  });
}

/** the nonprofit approved the page, or changes to it */
export const notify_approved = ({ campaign_id, request_id, kind }: IAnswer) =>
  guarded(campaign_id, () =>
    enqueue(
      msg("supporter-campaign-notice", {
        event: kind === "changes" ? "changes_approved" : "approved",
        campaign_id,
        request_id,
      })
    )
  );

export interface IDeclinedNotice extends IAnswer {
  /** what the nonprofit wrote */
  message: string | null;
}

/** the nonprofit declined the page, or changes to it */
export const notify_declined = ({
  campaign_id,
  request_id,
  kind,
  message,
}: IDeclinedNotice) =>
  guarded(campaign_id, () =>
    enqueue(
      msg("supporter-campaign-notice", {
        event: kind === "changes" ? "changes_declined" : "declined",
        campaign_id,
        request_id,
        message,
      })
    )
  );

export interface IEndedNotice {
  campaign_id: string;
  /** what the nonprofit wrote */
  message: string | null;
}

/** the nonprofit ended the campaign. not for a supporter who ends their own, or
 * an end date that passes: neither sends an email */
export const notify_ended = ({ campaign_id, message }: IEndedNotice) =>
  guarded(campaign_id, () =>
    enqueue(
      msg("supporter-campaign-notice", { event: "ended", campaign_id, message })
    )
  );
