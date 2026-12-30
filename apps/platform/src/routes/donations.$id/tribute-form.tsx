import { EMAILS } from "@better-giving/brand";
import { Checkbox, Field } from "@better-giving/ui";
import { useEffect, useId, useRef, useState } from "react";
import type { FieldErrors } from "react-hook-form";
import { type FetcherWithComponents, Form, useFetcher } from "react-router";
import { useRemixForm } from "remix-hook-form";
import { from_msg_max_length, type ITribute } from "@/donations/schema";
import type { TributeFv } from "./schema";

interface Props {
  init?: ITribute;
  classes?: string;
}
type TributeResult = {
  error?: string;
  notification_error?: string;
  errors?: FieldErrors<TributeFv>;
};

export function TributeForm({ init, classes }: Props) {
  // the fetcher outlives the draft fields so the email error stays visible
  const fetcher = useFetcher<TributeResult>();
  return (
    <TributeFields
      key={`${init?.full_name ?? ""}:${!!init?.notif}`}
      init={init}
      classes={classes}
      fetcher={fetcher}
    />
  );
}

function TributeFields({
  classes = "",
  init,
  fetcher,
}: Props & {
  fetcher: FetcherWithComponents<TributeResult>;
}) {
  // validation from an earlier draft does not apply to the saved fields
  const [initial_result] = useState(fetcher.data);
  const is_initial_result = fetcher.data === initial_result;
  const error_id = useId();
  const notification_error = fetcher.data?.notification_error;
  let error = notification_error ?? fetcher.data?.error;
  if (is_initial_result && initial_result?.errors && init) {
    error = init.notif
      ? "This tribute already has a recipient. Your changes weren't saved."
      : "This donation is already dedicated. Your changes weren't saved.";
  }
  const result = useRef<HTMLDivElement>(null);
  useEffect(() => {
    if (error && fetcher.state === "idle") {
      result.current?.scrollIntoView({ block: "nearest" });
    }
  }, [error, fetcher.state]);
  const {
    handleSubmit,
    register,
    watch,
    formState: { errors },
  } = useRemixForm<TributeFv>({
    fetcher: is_initial_result ? { ...fetcher, data: {} } : fetcher,
    defaultValues: { ...init, type: "tribute" },
  });

  const [with_notif, set_with_notif] = useState(!!init?.notif);

  const message_length = watch("notif.from_msg")?.trim().length ?? 0;

  return (
    <Form onSubmit={handleSubmit} method="POST" className={`${classes}`}>
      <Field
        {...register("full_name")}
        disabled={!!init?.full_name}
        label="Honoree's name"
        placeholder="e.g. Jane Doe"
        classes={{ container: "[&_input]:bg-surface" }}
        required
        error={errors.full_name?.message}
      />
      <Checkbox
        disabled={!!init?.notif}
        checked={with_notif}
        onChange={(x) => {
          set_with_notif(x.target.checked);
        }}
        classes="col-span-full mt-3 text-sm"
      >
        Notify someone about this tribute
      </Checkbox>

      {with_notif && (
        <div className="grid gap-y-3 mt-4">
          <Field
            {...register("notif.to_fullname", { shouldUnregister: true })}
            disabled={!!init?.notif}
            label="Recipient name"
            placeholder="e.g. Jane Doe"
            classes={{ container: "[&_label]:text-sm [&_input]:text-sm" }}
            required
            error={errors.notif?.to_fullname?.message}
          />
          <Field
            {...register("notif.to_email", { shouldUnregister: true })}
            disabled={!!init?.notif}
            label="Email address"
            placeholder="e.g. janedoe@better.giving"
            classes={{ container: "[&_label]:text-sm [&_input]:text-sm" }}
            required
            error={errors.notif?.to_email?.message}
          />
          <Field
            {...register("notif.from_msg", { shouldUnregister: true })}
            disabled={!!init?.notif}
            rows={2}
            type="textarea"
            label="Custom message"
            placeholder="Message to recipient"
            classes={{ container: "[&_label]:text-sm [&_textarea]:text-sm" }}
            required={false}
            error={errors.notif?.from_msg?.message}
          />
          <p
            data-exceed={message_length > from_msg_max_length}
            className="text-xs text-gray-11 -mt-2 data-[exceed='true']:text-destructive-subtle-fg"
          >
            {message_length}/{from_msg_max_length}
          </p>
        </div>
      )}
      <button
        aria-describedby={error ? error_id : undefined}
        disabled={
          fetcher.state !== "idle" || (!!init?.full_name && !!init.notif)
        }
        type="submit"
        className="btn btn-primary mt-4 justify-self-end"
      >
        Submit
      </button>
      <div ref={result}>
        <p
          id={error_id}
          role="alert"
          className="field-err text-destructive-subtle-fg not-empty:mt-2"
        >
          {error}
        </p>
        {notification_error && (
          <p className="field-help mt-1">
            <a className="link" href={`mailto:${EMAILS.support}`}>
              Email support
            </a>
          </p>
        )}
      </div>
    </Form>
  );
}
