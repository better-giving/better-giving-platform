import { Dialog } from "@ark-ui/react/dialog";
import { Button, Modal, ModalFoot } from "@better-giving/ui";
import { type RefObject, useEffect, useId, useRef, useState } from "react";
import { useFetcher } from "react-router";
import type { IReg } from "@/reg";
import { is_wired } from "@/reg/schema";

interface IPayoutSwitch {
  reg: IReg;
  /** the section's heading: focus goes there once the application is marked */
  heading: RefObject<HTMLElement | null>;
}

/** staff's button that sets an application to manual wire, and sets it back.
 * marking is asked about first, since it changes what the applicant is asked;
 * setting it back is undone by marking it again */
export function PayoutSwitch({ reg, heading }: IPayoutSwitch) {
  const wired = is_wired(reg);
  const fetcher = useFetcher<{ message: string } | null>();
  const busy = fetcher.state !== "idle";
  const failure = busy ? undefined : fetcher.data?.message;
  const [is_open, set_open] = useState(false);

  const mark_button = useRef<HTMLButtonElement>(null);
  const err_id = useId();
  const [was_wired, set_was_wired] = useState(wired);
  if (was_wired !== wired) {
    set_was_wired(wired);
    set_open(false);
  }
  const prev_wired = useRef(wired);
  useEffect(() => {
    const changed = prev_wired.current !== wired;
    prev_wired.current = wired;
    // the button that was pressed is gone. marking closes a dialog, which
    // moves focus itself
    if (changed && !wired) mark_button.current?.focus();
  }, [wired]);

  const set = (payout_method: "wise" | "manual_wire") =>
    fetcher.submit(
      { payout_method },
      { method: "POST", encType: "application/json" }
    );

  if (wired) {
    const stripe_only = !reg.o_bank_id && !!reg.o_stripe_account_id;
    return (
      <div className="grid justify-items-start @lg:justify-items-end">
        <Button
          key="unmark"
          variant="secondary"
          size="sm"
          is_loading={busy}
          aria-describedby={failure ? err_id : undefined}
          onClick={() => set("wise")}
        >
          {stripe_only ? "Switch back to Stripe only" : "Switch back to Wise"}
        </Button>
        <p
          id={err_id}
          role="alert"
          className="mt-1 empty:m-0 text-xs text-destructive-11 @lg:text-end"
        >
          {failure}
        </p>
      </div>
    );
  }

  const close = () => {
    set_open(false);
    fetcher.reset();
  };
  return (
    <>
      <Button
        key="mark"
        ref={mark_button}
        variant="secondary"
        size="sm"
        onClick={() => set_open(true)}
      >
        Mark as manual wire
      </Button>
      <Modal
        open={is_open}
        onClose={close}
        busy={busy}
        returnFocusFallback={() => heading.current}
        classes="bg-popover p-6 text-gray-12"
      >
        <h2 className="font-display text-lg font-bold">Mark as manual wire?</h2>
        <Dialog.Description className="mt-1 text-sm text-gray-11">
          {reg.wire_confirmed_at
            ? "Their confirmed bank statement will be used again."
            : reg.o_bank_id
              ? "The applicant will only need to upload a bank statement. Their saved bank details will no longer be used."
              : "The applicant will only need to upload a bank statement."}
        </Dialog.Description>
        <p
          id={err_id}
          role="alert"
          className={failure ? "mt-3 text-sm text-destructive-11" : "sr-only"}
        >
          {failure}
        </p>
        <ModalFoot>
          <Button variant="secondary" disabled={busy} onClick={close}>
            Cancel
          </Button>
          <Button
            variant="primary"
            is_loading={busy}
            aria-describedby={failure ? err_id : undefined}
            onClick={() => set("manual_wire")}
          >
            Mark as manual wire
          </Button>
        </ModalFoot>
      </Modal>
    </>
  );
}
