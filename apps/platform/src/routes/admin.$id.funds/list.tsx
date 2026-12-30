import { BareIconButton, EmptyState, show_toast } from "@better-giving/ui";
import { Star } from "lucide-react";
import { useEffect, useId, useState } from "react";
import { href, Link, useFetcher, useFetchers } from "react-router";
import { FundCreator } from "#/components/campaign";
import {
  CampaignTable,
  type ICampaignColumn,
  type ICampaignTableRow,
  RaisedCell,
  RowAction,
} from "#/components/supporter-campaign/campaign-table";
import { MessageDialog } from "#/components/supporter-campaign/message-dialog";
import { quiet_destructive } from "#/components/supporter-campaign/parts";
import type { IRefusal } from "#/components/supporter-campaign/schema";
import type { IListedCampaign } from "#/routes/admin.$id.campaigns/api";
import {
  fund_row_status,
  STATUS_WORD,
} from "#/routes/admin.$id.campaigns/copy";
import {
  format_ended_date,
  goal_amount,
} from "#/routes/org.$org.$campaign/format";
import type { IFundItem } from "@/campaign";
import { MAX_EXPIRATION_ISO } from "@/campaign/schema";
import { GENERIC_ERROR_MESSAGE } from "@/constants/common";
import { FundActions } from "./fund-item";

interface ISupporterCampaigns {
  to_review: IListedCampaign[];
  live: IListedCampaign[];
  ended: IListedCampaign[];
  /** fundraisers, which need no approval from the nonprofit */
  funds: IFundItem[];
  endow: {
    id: number;
    fund_opt_in: boolean | null;
    /** at most one of the two is set */
    featured_campaign_id: string | null;
    featured_fund_id: string | null;
  };
  platform_admin: boolean;
}

// each table draws its own columns; the shared widths line them up
const SECOND = "@5xl:w-46";
const THIRD = "@5xl:w-34";
const FOURTH = "@5xl:w-32";
const ACTIONS = "@5xl:w-62";

const SUPPORTER: ICampaignColumn = {
  label: "Supporter",
  narrow: "byline",
  classes: SECOND,
};
const REVIEW_COLUMNS: ICampaignColumn[] = [
  SUPPORTER,
  // a list reads the kind of request before its date
  { label: "Sent", classes: `${THIRD} @max-5xl:order-3` },
  { label: "Request", classes: FOURTH },
];
const COLUMNS: ICampaignColumn[] = [
  SUPPORTER,
  { label: "End date", classes: THIRD },
  { label: "Raised", numeric: true, classes: FOURTH },
];

const NO_END_MS = Date.parse(MAX_EXPIRATION_ISO);

/** the campaigns supporters started for a nonprofit, by what it can do next */
export function SupporterCampaigns(props: ISupporterCampaigns) {
  const { endow, to_review, funds } = props;
  const npo_id = String(endow.id);
  const featured_id = use_shown_featured(
    endow.featured_campaign_id ?? endow.featured_fund_id
  );
  const end = useFetcher<IRefusal | null>();
  const [ending, set_ending] = useState<IListedCampaign | null>(null);
  const [asking, set_asking] = useState(false);

  useEffect(() => {
    if (end.state !== "idle" || end.data === undefined) return;
    if (end.data?.failed) {
      show_toast({ type: "error", message: GENERIC_ERROR_MESSAGE });
    } else set_asking(false);
  }, [end.state, end.data]);

  const end_button = (x: IListedCampaign, name_id: string) => (
    <EndButton
      name_id={name_id}
      on_press={() => {
        set_ending(x);
        set_asking(true);
      }}
    />
  );

  const review_rows = to_review.map((x): ICampaignTableRow => {
    const to = `${href("/admin/:id/campaigns/review/:campaign_id", {
      id: npo_id,
      campaign_id: x.id,
    })}?${new URLSearchParams({ request: x.request_id ?? "" })}`;
    return {
      id: x.id,
      name: x.name,
      to,
      image: x.image,
      cells: [
        x.supporter_name,
        x.sent_at && format_ended_date(x.sent_at),
        x.has_changes ? "Changes" : "New campaign",
      ],
      actions: (name_id) => (
        <>
          <RowAction name_id={name_id} to={to} label="Review" />
          {/* changes are to a page that is live meanwhile */}
          {x.has_changes && end_button(x, name_id)}
        </>
      ),
    };
  });

  const public_row = (x: IListedCampaign, live: boolean) => ({
    id: x.id,
    name: x.name,
    to: x.public_to,
    new_tab: true,
    image: x.image,
    cells: [
      x.supporter_name,
      x.ends_at && format_ended_date(x.ends_at),
      <RaisedCell key="raised" raised={x.raised} goal={x.goal} />,
    ],
    actions: (name_id: string) => (
      <>
        {live && (
          <CampaignStar
            id={x.id}
            name={x.name}
            featured={x.id === featured_id}
          />
        )}
        <RowAction name_id={name_id} to={x.public_to} new_tab label="View" />
        {live && end_button(x, name_id)}
      </>
    ),
  });

  const fund_rows = (...words: string[]) =>
    funds
      .filter((x) => words.includes(fund_row_status(x)))
      .map((x): ICampaignTableRow => {
        const is_self = x.npo_owner === endow.id;
        return {
          id: x.id,
          name: x.name,
          to: x.published
            ? href("/campaigns/:fund_id", { fund_id: x.id })
            : undefined,
          new_tab: true,
          image: x.banner || x.logo || null,
          cells: fund_cells(x),
          actions: (name_id) => (
            <FundActions
              {...x}
              name_id={name_id}
              isEditor={props.platform_admin || is_self}
              isSelf={is_self}
              featured={x.id === featured_id}
            />
          ),
        };
      });

  const sections = [
    { heading: "To review", columns: REVIEW_COLUMNS, rows: review_rows },
    {
      heading: "Live",
      columns: COLUMNS,
      rows: [
        ...props.live.map((x) => public_row(x, true)),
        ...fund_rows(STATUS_WORD.live),
      ],
    },
    {
      heading: "Draft",
      columns: COLUMNS,
      rows: fund_rows(STATUS_WORD.draft),
    },
    {
      heading: "Ended",
      columns: COLUMNS,
      rows: [
        ...props.ended.map((x) => public_row(x, false)),
        ...fund_rows(STATUS_WORD.ended, STATUS_WORD.closed),
      ],
    },
  ].filter((x) => x.rows.length > 0);

  return (
    <>
      {sections.length === 0 ? (
        <EmptyState heading="No supporter campaigns yet">
          {endow.fund_opt_in ? (
            "When a supporter writes a page for you, it shows here for you to approve."
          ) : (
            <>
              Supporters can't start campaigns for you.{" "}
              <Link
                to={`${href("/admin/:id/settings", { id: npo_id })}?tab=campaigns`}
                className="link"
              >
                Change in Settings
              </Link>
            </>
          )}
        </EmptyState>
      ) : (
        <div className="grid gap-12 pt-3 md:pt-4">
          {sections.map((x) => (
            <CampaignTable key={x.heading} {...x} actions_classes={ACTIONS} />
          ))}
        </div>
      )}
      <MessageDialog
        open={asking}
        title="End this campaign?"
        body={`${ending?.name} stops taking gifts and can't be reopened. We'll email ${ending?.supporter_name}.`}
        supporter_name={ending?.supporter_name ?? ""}
        confirm={{
          label: "End campaign",
          pending_label: "Ending…",
          variant: "destructive",
        }}
        busy={end.state !== "idle"}
        on_close={() => set_asking(false)}
        on_confirm={(message) =>
          end.submit(
            { intent: "end", campaign_id: ending?.id ?? "", message },
            { method: "POST" }
          )
        }
      />
    </>
  );
}

function fund_cells(x: IFundItem) {
  const ends_ms = x.expiration * 1000;
  // one its members closed early ended on no known day
  const has_end =
    ends_ms < NO_END_MS && (x.active || ends_ms <= new Date().getTime());
  const raised = x.donation_total_usd;
  return [
    <FundCreator
      key="supporter"
      name={x.creator_name}
      id={x.creator_id}
      classes="inline"
    />,
    has_end && format_ended_date(new Date(ends_ms).toISOString()),
    <RaisedCell
      key="raised"
      raised={raised}
      goal={goal_amount(x.target, raised)}
    />,
  ];
}

interface ICampaignStar {
  id: string;
  name: string;
  featured: boolean;
}

function CampaignStar({ id, name, featured }: ICampaignStar) {
  const fetcher = useFetcher<IRefusal | null>({ key: `feature-${id}` });
  const answer = fetcher.data;
  useEffect(() => {
    if (answer?.failed) {
      show_toast({ type: "error", message: GENERIC_ERROR_MESSAGE });
    }
  }, [answer]);
  return (
    <BareIconButton
      aria-label={`Feature ${name}`}
      aria-pressed={featured}
      icon={<Star />}
      size="xs"
      onClick={() => {
        if (fetcher.state !== "idle") return;
        fetcher.submit(
          // the state asked for, so a repeated post lands the same
          { intent: "feature", campaign_id: id, featured: String(!featured) },
          { method: "POST" }
        );
      }}
    />
  );
}

interface IEndButton {
  name_id: string;
  on_press: () => void;
}

function EndButton({ name_id, on_press }: IEndButton) {
  const id = useId();
  return (
    <button
      type="button"
      aria-labelledby={`${id} ${name_id}`}
      onClick={on_press}
      className={`${quiet_destructive} @max-5xl:ms-auto`}
    >
      <span id={id}>End campaign</span>
    </button>
  );
}

/** the featured id the rows show: the latest star press in flight, until the
 * reload confirms it, so moving the star never shows two starred rows */
function use_shown_featured(featured_id: string | null): string | null {
  const pressed = useFetchers()
    .map((f) => f.formData)
    .filter(
      (fd) => fd?.has("feature_fund_id") || fd?.get("intent") === "feature"
    )
    .at(-1);
  if (!pressed) return featured_id;
  const id = String(
    pressed.get("feature_fund_id") ?? pressed.get("campaign_id")
  );
  if (pressed.get("featured") === "true") return id;
  return id === featured_id ? null : featured_id;
}
