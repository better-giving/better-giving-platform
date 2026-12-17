import { Slack } from "@/slack";
import { slack_channels } from "@/slack-channels";
import { slack } from "../env";

// when `SLACK_OPTIONAL=on`, a missing or stale token skips with a warning
// instead of failing the job that posts the alert; otherwise it throws.
const bot = (channel_id: string) =>
  new Slack(channel_id, slack.bot_token, slack.optional);

export const aws_monitor = bot(slack_channels.aws_monitor);
export const fiat_monitor = bot(slack_channels.fiat_monitor);
export const bg_sales = bot(slack_channels.bg_sales);
