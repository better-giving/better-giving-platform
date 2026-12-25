import {
  Actions,
  type AskProps,
  BareIconButton,
  Modal,
  use_ask,
} from "@better-giving/ui";
import { LoaderCircle, Star } from "lucide-react";
import { useId, useRef } from "react";
import { href, useFetcher, useParams } from "react-router";
import { RowAction } from "#/components/supporter-campaign/campaign-table";
import { quiet_destructive } from "#/components/supporter-campaign/parts";
import {
  fund_row_status,
  STATUS_WORD,
} from "#/routes/admin.$id.campaigns/copy";
import type { IFundItem } from "@/campaign";

interface IFundActions extends IFundItem {
  /** the id of the campaign's name in its row */
  name_id: string;
  isSelf: boolean;
  isEditor: boolean;
  /** the one the nonprofit shows first on its Better Giving page, as the list
   * shows it: a star press in flight already counts */
  featured?: boolean;
}

/** what a nonprofit can do with a fundraiser a supporter runs for it */
export const FundActions = ({ name_id, ...props }: IFundActions) => {
  const fetcher = useFetcher({ key: `fund-${props.id}` });
  const feature_fetcher = useFetcher({ key: `feature-${props.id}` });
  const { id: npo_id } = useParams();
  // both posts are the funds route's; the row shows on another
  const action = npo_id && href("/admin/:id/funds", { id: npo_id });
  const ask = use_ask();
  const leave_label_id = useId();
  const status = fund_row_status(props);
  const editable = status === STATUS_WORD.live || status === STATUS_WORD.draft;
  const busy = fetcher.state !== "idle";
  // a campaign that can't show on the page (ended, closed, a draft) or that
  // the nonprofit runs itself can't be starred; one already featured stays
  // starrable, so it can be unstarred
  const over = (status !== STATUS_WORD.live || props.isSelf) && !props.featured;
  const toggle_feature = () => {
    if (over || feature_fetcher.state !== "idle") return;
    feature_fetcher.submit(
      {
        // not `fund_id`: that field is the leave's (see the funds action)
        feature_fund_id: props.id,
        // the state asked for, so a repeated post lands the same
        featured: String(!props.featured),
      },
      { method: "POST", action }
    );
  };
  const leave = () => {
    void ask(LeaveConfirm, {
      name: props.name,
      creator_name: props.creator_name,
      on_leave: () => {
        fetcher.submit({ fund_id: props.id }, { method: "POST", action });
      },
    });
  };

  return (
    <>
      <BareIconButton
        aria-label={`Feature ${props.name}`}
        aria-pressed={!!props.featured}
        aria-disabled={over || undefined}
        icon={<Star />}
        size="xs"
        onClick={toggle_feature}
      />
      {props.published && (
        <RowAction
          name_id={name_id}
          to={href("/campaigns/:fund_id", { fund_id: props.id })}
          new_tab
          label="View"
        />
      )}
      {props.isEditor && editable && (
        <RowAction
          name_id={name_id}
          to={href("/campaigns/:fund_id/edit", { fund_id: props.id })}
          label="Edit"
        />
      )}
      {!props.isSelf && (
        // held, not `disabled`, while the leave is in flight: `disabled`
        // would drop the dialog's return focus onto `<body>`
        <button
          type="button"
          className={`${quiet_destructive} inline-flex items-center gap-2 @max-4xl:ms-auto${busy ? " pending" : ""}`}
          disabled={!props.active}
          aria-disabled={busy || undefined}
          aria-busy={busy}
          aria-labelledby={`${leave_label_id} ${name_id}`}
          onClick={() => {
            if (busy) return;
            leave();
          }}
        >
          {busy && <LoaderCircle className="animate-spin icon-xs" />}
          <span id={leave_label_id}>
            {busy ? "Leaving…" : "Leave campaign"}
          </span>
        </button>
      )}
    </>
  );
};

interface ILeaveConfirm {
  name: string;
  creator_name: string;
  on_leave: () => void;
}

/** asked, never mounted directly. */
function LeaveConfirm({
  name,
  creator_name,
  on_leave,
  open,
  resolve,
  on_closed,
}: ILeaveConfirm & AskProps) {
  const cancel_ref = useRef<HTMLButtonElement>(null);
  // the card's in-flight lock arrives on the next render, so a second
  // press here would post twice
  const sent = useRef(false);
  return (
    <Modal
      open={open}
      onClose={() => resolve()}
      onExitComplete={on_closed}
      initialFocusEl={() => cancel_ref.current}
      returnFocusFallback={() => {
        const heading = document.querySelector("h1");
        return heading instanceof HTMLElement ? heading : null;
      }}
      classes="bg-popover text-gray-12"
    >
      <div className="p-6 sm:p-8 grid gap-2">
        <h3 className="text-lg font-bold">Leave {name}?</h3>
        <p className="text-sm text-gray-11">
          An email goes to {creator_name}. You will stop receiving from this
          campaign.
        </p>
      </div>
      <Actions band>
        <button
          ref={cancel_ref}
          type="button"
          className="btn btn-secondary"
          onClick={() => resolve()}
        >
          Cancel
        </button>
        <button
          type="button"
          className="btn btn-destructive"
          onClick={() => {
            if (sent.current) return;
            sent.current = true;
            on_leave();
            resolve();
          }}
        >
          Leave campaign
        </button>
      </Actions>
    </Modal>
  );
}
