import { Badge, Button, EmptyState, PageHeader } from "@better-giving/ui";
import { href } from "react-router";
import { status_fn } from "#/components/campaign";
import {
  CampaignTable,
  type ICampaignColumn,
  type ICampaignTableRow,
  RaisedCell,
  RowAction,
} from "#/components/supporter-campaign/campaign-table";
import { status_badges } from "#/components/supporter-campaign/page";
import { edit_href } from "#/routes/_app.campaigns.new/schema";
import {
  format_ended_date,
  goal_amount,
} from "#/routes/org.$org.$campaign/format";
import { MAX_EXPIRATION_ISO } from "@/campaign/schema";
import type { TSupporterCampaignStatus } from "@/campaign/supporter";

export interface IMyCampaignRow {
  id: string;
  status: TSupporterCampaignStatus;
  name: string;
  npo_name: string;
  image: string | null;
  ends_at: string | null;
  /** null until the campaign has been live */
  raised: number | null;
  goal: number | null;
  created_at: string;
}

/** a fundraiser from before nonprofits approved campaigns */
export interface IFundraiserRow {
  id: string;
  name: string;
  logo: string;
  banner: string;
  expiration: string | null;
  active: boolean;
  donation_total_usd: number;
  target: string | undefined;
  created_at: string;
}

export interface IMyCampaigns {
  /** in the order they show */
  campaigns: IMyCampaignRow[];
  funds: IFundraiserRow[];
  /** the time to render by */
  now: string;
}

const COLUMNS: ICampaignColumn[] = [
  { label: "Status", narrow: "with_actions", classes: "@4xl:w-50" },
  { label: "End date", classes: "@4xl:w-34" },
  { label: "Raised", numeric: true, classes: "@4xl:w-24" },
];

const NO_END_MS = Date.parse(MAX_EXPIRATION_ISO);

interface ISortedRow extends ICampaignTableRow {
  created_at: string;
}

/** what waits on a live page is said beside its badge, not as a second one */
function Badges({ status }: { status: TSupporterCampaignStatus }) {
  const [badge, ...more] = status_badges(status);
  return (
    <span className="flex items-center gap-2.5 whitespace-nowrap @4xl:flex-col @4xl:items-start @4xl:gap-1.5">
      {badge && <Badge variant={badge.variant}>{badge.label}</Badge>}
      {more.map((x) => (
        <span key={x.label} className="text-sm text-gray-11">
          {x.label}
        </span>
      ))}
    </span>
  );
}

function campaign_row(x: IMyCampaignRow): ISortedRow {
  const own = href("/dashboard/funds/:id", { id: x.id });
  const to = x.status === "draft" ? edit_href(x.id) : own;
  const to_edit = x.status === "draft" || x.status === "declined";
  return {
    id: x.id,
    name: x.name,
    to,
    image: x.image,
    under: x.npo_name,
    cells: [
      <Badges key="status" status={x.status} />,
      x.ends_at && format_ended_date(x.ends_at),
      x.raised !== null && (
        <RaisedCell key="raised" raised={x.raised} goal={x.goal} />
      ),
    ],
    actions: (name_id) => (
      <RowAction name_id={name_id} to={to} label={to_edit ? "Edit" : "View"} />
    ),
    created_at: x.created_at,
  };
}

function fund_row(x: IFundraiserRow, live: boolean): ISortedRow {
  const to = href("/campaigns/:fund_id", { fund_id: x.id });
  const raised = x.donation_total_usd;
  const has_end = x.expiration && Date.parse(x.expiration) < NO_END_MS;
  return {
    id: x.id,
    name: x.name,
    to,
    image: x.banner || x.logo || null,
    cells: [
      <Badges key="status" status={live ? "live" : "ended"} />,
      has_end && x.expiration && format_ended_date(x.expiration),
      <RaisedCell
        key="raised"
        raised={raised}
        goal={goal_amount(x.target, raised)}
      />,
    ],
    actions: (name_id) => (
      <>
        <RowAction name_id={name_id} to={to} label="View" />
        {live && (
          <RowAction
            name_id={name_id}
            to={href("/campaigns/:fund_id/edit", { fund_id: x.id })}
            label="Edit"
          />
        )}
      </>
    ),
    created_at: x.created_at,
  };
}

/** what the person acts on, then what is live, then what ended; fundraisers
 * fall in by age beside the campaigns in the same state */
function in_order({ campaigns, funds, now }: IMyCampaigns) {
  const time = new Date(now);
  const is_live = (x: IFundraiserRow) =>
    status_fn(x.expiration ?? undefined, x.active, x.donation_total_usd, time)
      .active;
  const newest = (rows: ISortedRow[]) =>
    rows.sort((a, b) => Date.parse(b.created_at) - Date.parse(a.created_at));
  const of = (...status: TSupporterCampaignStatus[]) =>
    campaigns.filter((x) => status.includes(x.status)).map(campaign_row);
  const older = (live: boolean) =>
    funds.filter((x) => is_live(x) === live).map((x) => fund_row(x, live));
  return [
    ...of("declined", "draft", "waiting", "changes_waiting"),
    ...newest([...of("live"), ...older(true)]),
    ...newest([...of("ended"), ...older(false)]),
  ];
}

export function MyCampaigns(props: IMyCampaigns) {
  const rows = in_order(props);
  const start = (
    <Button to={href("/campaigns/new")} variant="primary">
      Start a campaign
    </Button>
  );
  if (rows.length === 0) {
    return (
      <>
        <PageHeader title="My campaigns" />
        <div className="card">
          <EmptyState heading="No campaigns yet" action={start}>
            <span className="block">Pick a nonprofit and write your page.</span>
            <span className="block">It goes live once they approve it.</span>
          </EmptyState>
        </div>
      </>
    );
  }
  return (
    <>
      <PageHeader title="My campaigns" primary={start} classes="mb-6" />
      <CampaignTable
        columns={COLUMNS}
        // an older fundraiser's row can carry both View and Edit
        actions_classes={props.funds.length > 0 ? "@4xl:w-40" : "@4xl:w-27"}
        rows={rows}
      />
    </>
  );
}
