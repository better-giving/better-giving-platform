import { Actions, Badge, Button, Modal, PageHeader } from "@better-giving/ui";
import { type ReactNode, useEffect, useRef, useState } from "react";
import { ChangeTable } from "#/components/supporter-campaign/change-table";
import { Notice } from "#/components/supporter-campaign/notice";
import {
  ended_title,
  type IChangeRow,
} from "#/components/supporter-campaign/page";
import { Raised, Tile } from "#/components/supporter-campaign/parts";
import {
  type IPagePreview,
  PagePreview,
} from "#/components/supporter-campaign/preview";
import { use_now } from "#/hooks/use-now";
import { focus_without_ring } from "#/hooks/use-route-focus";
import {
  donor_label,
  format_ended_date,
  time_left,
} from "#/routes/org.$org.$campaign/format";
import type { TSupporterCampaignStatus } from "@/campaign/supporter";
import { Share } from "./share";

export type TIntent = "withdraw" | "end" | "dismiss";

export interface ICampaignStatus extends Pick<
  IPagePreview,
  "name" | "supporter_name" | "npo" | "image" | "goal"
> {
  status: Exclude<TSupporterCampaignStatus, "draft">;
  /** the preview's story, while there is a preview */
  story: string | null;
  raised: number;
  donors: number;
  ends_at: string | null;
  edit_to: string;
  public_url: string;
  /** what the waiting changes would change */
  changes: IChangeRow[] | null;
  /** the nonprofit's last no */
  answer: {
    kind: "declined" | "changes_declined";
    message: string | null;
  } | null;
  ended: {
    by: "npo" | "supporter" | "date";
    at: string;
    message: string | null;
  } | null;
  /** the server's time */
  now: string;
  /** the action on its way */
  pending: TIntent | null;
  on_action: (intent: TIntent) => void;
}

const focus_heading = () => {
  const h1 = document.querySelector("h1");
  if (h1) focus_without_ring(h1);
};

/** a supporter's campaign after it was sent: what its status is, and what they
 * can do about it */
export function CampaignStatus(props: ICampaignStatus) {
  const { status, name, npo, pending, on_action } = props;
  const [first_status] = useState(status);
  const [ending, set_ending] = useState(false);
  const now = use_now(
    props.now,
    props.ends_at ? new Date(props.ends_at) : undefined
  );

  // the button that changed the status may have left with it
  useEffect(() => {
    if (status !== first_status && document.activeElement === document.body) {
      focus_heading();
    }
  }, [status, first_status]);

  const notice = to_notice(props);
  const is_open = status === "live" || status === "changes_waiting";
  const is_preview = status === "waiting" || status === "declined";
  const badge =
    is_open || (status === "declined" && props.answer?.message) ? (
      <Badge variant={is_open ? "success" : "destructive"}>
        {is_open ? "Live" : "Declined"}
      </Badge>
    ) : undefined;
  const actions = !is_preview && (
    <>
      {status === "live" && (
        <Button variant="secondary" to={props.edit_to}>
          Edit
        </Button>
      )}
      <Button
        variant={status === "live" ? "primary" : "secondary"}
        to={new URL(props.public_url).pathname}
      >
        View page
      </Button>
    </>
  );

  return (
    <div className="@container grid max-w-6xl gap-6">
      <div className="flex flex-wrap items-center gap-x-6 gap-y-3">
        <PageHeader
          parents={[{ label: "My campaigns", to: "/dashboard/funds" }]}
          title={name}
          badge={badge}
          classes="grow basis-80"
        />
        {actions && <div className="flex gap-2 max-sm:hidden">{actions}</div>}
      </div>
      <p role="status" className="sr-only">
        {status === first_status ? "" : (notice?.title ?? "Live")}
      </p>
      {notice && (
        <Notice
          tone={notice.tone}
          title={notice.title}
          body={notice.body}
          action={
            notice.withdraw ? (
              <Button
                variant="secondary"
                is_loading={pending === "withdraw"}
                loading_text="Withdrawing…"
                disabled={pending !== null && pending !== "withdraw"}
                onClick={() => on_action("withdraw")}
              >
                {notice.withdraw}
              </Button>
            ) : (
              notice.edit && (
                <Button variant={notice.edit} to={props.edit_to}>
                  Edit campaign
                </Button>
              )
            )
          }
          on_dismiss={
            notice.can_dismiss
              ? () => {
                  on_action("dismiss");
                  focus_heading();
                }
              : undefined
          }
        />
      )}
      {is_preview ? (
        <PagePreview
          heading={status === "waiting" ? "Page preview" : "The page you sent"}
          name={name}
          supporter_name={props.supporter_name}
          npo={npo}
          image={props.image}
          story={props.story ?? "[]"}
          goal={props.goal}
          ends={
            props.ends_at
              ? `Ends ${format_ended_date(props.ends_at)}`
              : undefined
          }
          classes="mt-2"
        />
      ) : (
        <Columns
          photo={
            <Tile
              src={props.image}
              name={name}
              classes="aspect-video w-full rounded-card text-3xl"
            />
          }
          photo_beside={status === "changes_waiting"}
          main={
            is_open && (
              <>
                {props.changes && (
                  <ChangeTable rows={props.changes} to_label="Your change" />
                )}
                <Share campaign={name} url={props.public_url} />
              </>
            )
          }
          side={
            <>
              <div className="grid gap-3">
                <Raised raised={props.raised} goal={props.goal} />
                <div className="grid gap-1 text-sm text-gray-11 empty:hidden">
                  {props.donors > 0 && <p>{donor_label(props.donors)}</p>}
                  {is_open &&
                    props.ends_at &&
                    time_left(props.ends_at, now) && (
                      <p>{time_left(props.ends_at, now)}</p>
                    )}
                </div>
              </div>
              <div className="grid auto-cols-fr grid-flow-col gap-3 sm:hidden">
                {actions}
              </div>
              {is_open && (
                <button
                  type="button"
                  onClick={() => set_ending(true)}
                  className="btn btn-ghost text-destructive-subtle-fg justify-self-center sm:-ms-4 sm:justify-self-start"
                >
                  End campaign
                </button>
              )}
            </>
          }
        />
      )}
      <EndDialog
        name={name}
        open={ending && is_open}
        busy={pending === "end"}
        on_close={() => set_ending(false)}
        on_confirm={() => on_action("end")}
      />
    </div>
  );
}

interface INoticeText {
  tone: "info" | "destructive";
  title: string;
  body?: string;
  /** the withdraw button's label */
  withdraw?: string;
  /** the edit link's rank */
  edit?: "primary" | "secondary";
  can_dismiss?: boolean;
}

const quoted = (message: string | null | undefined) =>
  message ? `“${message}”` : undefined;

function to_notice(props: ICampaignStatus): INoticeText | null {
  const { status, answer, ended, npo } = props;
  if (status === "waiting") {
    return {
      tone: "info",
      title: `${npo.name} is reviewing your page`,
      body: "We'll email you when they answer.",
      withdraw: "Withdraw to edit",
    };
  }
  if (status === "changes_waiting") {
    return {
      tone: "info",
      title: `${npo.name} is reviewing your changes`,
      body: "Donors see your current page until these changes are approved.",
      withdraw: "Withdraw changes",
    };
  }
  if (status === "declined") {
    return {
      tone: "destructive",
      title: answer?.message
        ? `Message from ${npo.name}`
        : `${npo.name} declined your page`,
      body: quoted(answer?.message) ?? "You can edit it and send it again.",
      edit: "primary",
    };
  }
  if (status === "ended") {
    return (
      ended && {
        tone: "info",
        title: ended_title(ended, npo.name),
        body: quoted(ended.message),
      }
    );
  }
  if (answer?.kind !== "changes_declined" || props.pending === "dismiss") {
    return null;
  }
  return {
    tone: "destructive",
    title: `${npo.name} declined your changes`,
    body: quoted(answer.message),
    edit: "secondary",
    can_dismiss: true,
  };
}

interface IColumns {
  main: ReactNode;
  photo: ReactNode;
  /** the photo tops the narrow column */
  photo_beside: boolean;
  side: ReactNode;
}

const Columns = ({ main, photo, photo_beside, side }: IColumns) => (
  <div className="mt-2 grid gap-8 @4xl:grid-cols-[1fr_21rem] @4xl:items-start @4xl:gap-12">
    <div className="grid min-w-0 gap-8 @4xl:gap-10">
      {main}
      {!photo_beside && photo}
    </div>
    <div className="grid min-w-0 gap-6">
      {photo_beside && photo}
      {side}
    </div>
  </div>
);

interface IEndDialog {
  name: string;
  open: boolean;
  busy: boolean;
  on_close: () => void;
  on_confirm: () => void;
}

function EndDialog({ name, open, busy, on_close, on_confirm }: IEndDialog) {
  const cancel_ref = useRef<HTMLButtonElement>(null);
  return (
    <Modal
      open={open}
      onClose={on_close}
      busy={busy}
      initialFocusEl={() => cancel_ref.current}
      returnFocusFallback={() => document.querySelector("h1")}
      classes="bg-popover text-gray-12"
    >
      <div className="grid gap-2 p-6 sm:p-8">
        <h3 className="text-lg font-bold">End this campaign?</h3>
        <p className="text-sm text-pretty wrap-anywhere text-gray-11">
          {name} stops taking gifts and can't be reopened. Anyone with the link
          can still see it.
        </p>
      </div>
      <Actions band>
        <button
          ref={cancel_ref}
          type="button"
          disabled={busy}
          onClick={on_close}
          className="btn btn-secondary"
        >
          Cancel
        </button>
        <Button
          variant="destructive"
          is_loading={busy}
          loading_text="Ending…"
          onClick={on_confirm}
        >
          End campaign
        </Button>
      </Actions>
    </Modal>
  );
}
