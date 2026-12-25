import { supporter_campaign_notif, supporter_campaign_npo_notif } from "emails";
import { campaign_link_base } from "#/routes/admin.$id.campaigns/link";
import type { TSupporterPageField } from "@/campaign/supporter";
import { report_error } from "@/errors/report";
import { to_utc_day } from "@/helpers/date";
import {
  type ISupporterCampaignNoticePayload,
  type ISupporterCampaignReminderPayload,
  msg,
} from "@/queue";
import { send_email_or_throw } from "$/email";
import { base_url } from "$/env";
import { enqueue } from "$/kit/queue";
import {
  date_passed,
  type ISupporterCampaign,
  sc_notice_facts,
} from "$/pg/queries/supporter-campaign";
import { npo_admins } from "$/pg/queries/user";

type TToAdmin = Extract<ISupporterCampaignNoticePayload, { to: string }>;
type TToSupporter = Exclude<ISupporterCampaignNoticePayload, TToAdmin>;

// the link is fixed once a page is live, so it never changes with the rest
const FIELD_IN_MAIL: Record<
  Exclude<TSupporterPageField, "slug">,
  supporter_campaign_npo_notif.TCampaignField
> = {
  name: "name",
  story: "story",
  videos: "videos",
  banner: "photo",
  goal: "goal",
  ends_at: "end_date",
  increments: "suggested_amounts",
};

export async function handle_supporter_campaign_notice(
  p: ISupporterCampaignNoticePayload
) {
  const facts = await sc_notice_facts(p.campaign_id);
  if (!facts) {
    // a retry cannot conjure the row
    report_error(new Error("supporter campaign of a notice is gone"), {
      campaign_id: p.campaign_id,
      event: p.event,
    });
    return;
  }
  if ("to" in p) await mail_admin(p, facts);
  else await mail_supporter(p, facts);
}

/** asks one admin for an answer, unless the request no longer waits for one */
async function mail_admin(p: TToAdmin, facts: ISupporterCampaign) {
  if (facts.request_id !== p.request_id) return;
  const { npo } = facts;
  const admin = (await npo_admins(npo.id)).find((a) => a.email === p.to);
  if (!admin) {
    report_error(new Error("admin of a supporter campaign notice is gone"), {
      campaign_id: facts.id,
      npo_id: npo.id,
    });
    return;
  }
  const { node, subject } = admin_mail(p, facts, admin.first_name || "there");
  const res = await send_email_or_throw({ node, subject, to: [admin.email] });
  console.info(`sent supporter campaign ${p.event} email:`, res);
}

function admin_mail(p: TToAdmin, facts: ISupporterCampaign, to_name: string) {
  const { npo, page, supporter } = facts;
  const mail = {
    to_name,
    npo_name: npo.name,
    campaign_name: page.name,
    supporter_name: supporter.name,
    url: `${base_url}/admin/${npo.id}/campaigns/review/${facts.id}?request=${p.request_id}`,
  };
  switch (p.event) {
    case "requested":
      return supporter_campaign_npo_notif.requested({
        ...mail,
        goal_usd: page.target_number ?? undefined,
        ends_on: page.ends_at ? to_utc_day(page.ends_at) : undefined,
      });
    case "changes_requested":
      return supporter_campaign_npo_notif.changes_requested({
        ...mail,
        changed: p.changed.flatMap((field) =>
          field === "slug" ? [] : [FIELD_IN_MAIL[field]]
        ),
      });
    case "reminder":
      return supporter_campaign_npo_notif.reminder({
        ...mail,
        kind: facts.changes ? "changes" : "campaign",
        sent_on: to_utc_day(facts.sent_at!),
      });
  }
}

/** tells the supporter what the nonprofit did */
async function mail_supporter(p: TToSupporter, facts: ISupporterCampaign) {
  const mail = supporter_mail(p, facts);
  if (!mail) return;
  const res = await send_email_or_throw({
    ...mail,
    to: [facts.supporter.email],
  });
  console.info(`sent supporter campaign ${p.event} email:`, res);
}

function supporter_mail(p: TToSupporter, facts: ISupporterCampaign) {
  const { npo, page, supporter, ended } = facts;
  const names = {
    to_name: supporter.first_name || "there",
    npo_name: npo.name,
    campaign_name: page.name,
  };
  const live = {
    ...names,
    url: `${campaign_link_base(base_url, npo.slug || String(npo.id))}${page.slug}`,
  };
  const status = { ...names, url: `${base_url}/dashboard/funds/${facts.id}` };
  switch (p.event) {
    case "approved":
      return supporter_campaign_notif.approved(live);
    case "changes_approved":
      return supporter_campaign_notif.changes_approved(live);
    case "declined":
      return supporter_campaign_notif.declined({
        ...status,
        message: p.message ?? undefined,
      });
    case "changes_declined":
      return supporter_campaign_notif.changes_declined({
        ...status,
        message: p.message ?? undefined,
      });
    case "ended":
      // nobody is told of an end they chose or a date they set
      if (ended?.by !== "npo") return;
      return supporter_campaign_notif.ended({
        ...live,
        message: p.message ?? undefined,
        ended_on: to_utc_day(ended.at),
        raised_usd: facts.campaign?.raised ?? 0,
        donors: facts.donors,
      });
  }
}

/** due seven days after a request: one notice for each admin there is by now,
 * so a retry never mails one twice. a page whose end date has passed can't be
 * approved any more, so nobody is asked to */
export async function handle_supporter_campaign_reminder({
  campaign_id,
  request_id,
}: ISupporterCampaignReminderPayload) {
  const facts = await sc_notice_facts(campaign_id);
  if (facts?.request_id !== request_id) return;
  if (date_passed(facts.changes ?? facts.page)) return;
  for (const { email } of await npo_admins(facts.npo.id)) {
    await enqueue(
      msg("supporter-campaign-notice", {
        event: "reminder",
        campaign_id,
        request_id,
        to: email,
      })
    );
  }
}
