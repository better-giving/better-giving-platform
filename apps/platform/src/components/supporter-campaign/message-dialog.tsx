import { Actions, Button, Field, Modal } from "@better-giving/ui";
import { type RefObject, useEffect, useRef, useState } from "react";
import { SUPPORTER_MESSAGE_MAX } from "@/campaign/supporter";

export interface IMessageDialog {
  open: boolean;
  title: string;
  body: string;
  /** who the message goes to */
  supporter_name: string;
  confirm: {
    label: string;
    /** the label while the answer is on its way */
    pending_label: string;
    variant: "primary" | "destructive";
  };
  busy: boolean;
  on_close: () => void;
  /** the message as typed; the server trims it */
  on_confirm: (message: string) => void;
}

/** a question to a nonprofit's admin that can carry a message to a supporter */
export function MessageDialog(props: IMessageDialog) {
  const field_ref = useRef<HTMLTextAreaElement | null>(null);
  const [has_text, set_has_text] = useState(false);
  return (
    <Modal
      open={props.open}
      onClose={props.on_close}
      // a press outside must not lose what was typed
      busy={props.busy || has_text}
      initialFocusEl={() => field_ref.current}
      returnFocusFallback={() => document.querySelector("h1")}
      classes="bg-popover text-gray-12"
    >
      <Content
        {...props}
        field_ref={field_ref}
        has_text={has_text}
        set_has_text={set_has_text}
      />
    </Modal>
  );
}

interface IContent extends Omit<IMessageDialog, "open"> {
  field_ref: RefObject<HTMLTextAreaElement | null>;
  has_text: boolean;
  set_has_text: (x: boolean) => void;
}

/** mounted while the dialog is, so each opening starts with an empty field */
function Content(props: IContent) {
  const { busy, confirm, has_text, set_has_text, on_close } = props;
  const [message, set_message] = useState("");
  useEffect(() => () => set_has_text(false), [set_has_text]);

  // while there is text the dialog ignores Escape as well as a press outside;
  // only the press can lose the text by accident, so Escape is put back here
  const on_escape = useRef(on_close);
  useEffect(() => {
    on_escape.current = on_close;
  });
  const holds_escape = has_text && !busy;
  useEffect(() => {
    if (!holds_escape) return;
    const on_key = (e: KeyboardEvent) => {
      if (e.key === "Escape" && !e.isComposing) on_escape.current();
    };
    document.addEventListener("keydown", on_key);
    return () => document.removeEventListener("keydown", on_key);
  }, [holds_escape]);

  return (
    <form
      onSubmit={(e) => {
        e.preventDefault();
        if (!busy) props.on_confirm(message);
      }}
    >
      <div className="grid gap-6 p-6 sm:p-8">
        <div className="grid gap-2">
          <h3 className="text-lg font-bold">{props.title}</h3>
          <p className="text-sm text-pretty wrap-anywhere text-gray-11">
            {props.body}
          </p>
        </div>
        <Field
          type="textarea"
          ref={props.field_ref}
          label={`Message to ${props.supporter_name} (optional)`}
          rows={5}
          maxLength={SUPPORTER_MESSAGE_MAX}
          value={message}
          readOnly={busy}
          onChange={(e) => {
            set_message(e.target.value);
            set_has_text(e.target.value !== "");
          }}
        />
      </div>
      <Actions band>
        <button
          type="button"
          disabled={busy}
          onClick={on_close}
          className="btn btn-secondary"
        >
          Cancel
        </button>
        <Button
          type="submit"
          variant={confirm.variant}
          is_loading={busy}
          loading_text={confirm.pending_label}
        >
          {confirm.label}
        </Button>
      </Actions>
    </form>
  );
}
