import { Badge, ExtLink } from "@better-giving/ui";
import { SquareArrowOutUpRight } from "lucide-react";
import { type Ref, useId } from "react";
import { doc_href } from "@/docs";
import { BANK_PAYOUT_SENTENCE, BY_HAND_PAYOUT_SENTENCE } from "./rows";

export interface ISavedBank {
  /** the recipient account's id at the payout provider */
  account_id: string;
  /** the statement as the record stores it; this card turns it into the
   * `/api/docs` link. empty means no statement on file, and no link. */
  statement_ref: string;
  /** staff send this nonprofit's payouts by hand, on no schedule */
  by_hand?: boolean;
  onChange: () => void;
  /** focus lands here once a save replaces the form this card stands in for */
  heading_ref?: Ref<HTMLHeadingElement>;
  /** outer placement only — margin, grid placement */
  classes?: string;
}

/** registration step 4's saved bank payout, under the Bank option */
export function SavedBank({
  account_id,
  statement_ref,
  by_hand = false,
  onChange,
  heading_ref,
  classes = "",
}: ISavedBank) {
  const heading_id = useId();
  return (
    <section
      aria-labelledby={heading_id}
      className={`${classes} card grid gap-3 text-sm`}
    >
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div className="flex items-center gap-2">
          <h3
            id={heading_id}
            ref={heading_ref}
            tabIndex={-1}
            className="text-lg font-semibold outline-0"
          >
            Bank payout
          </h3>
          <Badge variant="success">Saved</Badge>
        </div>
        <button
          type="button"
          className="btn btn-secondary btn-sm"
          onClick={onChange}
        >
          Change
        </button>
      </div>
      <p className="text-gray-11">
        {by_hand ? BY_HAND_PAYOUT_SENTENCE : BANK_PAYOUT_SENTENCE}
      </p>
      <p>
        <span className="font-semibold">Account ID:</span>{" "}
        <span className="text-gray-11">{account_id}</span>
      </p>
      {statement_ref && (
        <ExtLink
          href={doc_href(statement_ref)}
          className="flex items-center gap-2 link justify-self-start"
        >
          <SquareArrowOutUpRight aria-hidden className="icon-md" />
          <span>Bank statement</span>
        </ExtLink>
      )}
    </section>
  );
}
