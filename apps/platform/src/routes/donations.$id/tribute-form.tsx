import { Checkbox, Field } from "@better-giving/ui";
import { useState } from "react";
import { type FetcherWithComponents, Form, useFetcher } from "react-router";
import { useRemixForm } from "remix-hook-form";
import { from_msg_max_length, type ITribute } from "@/donations/schema";
import type { TributeFv } from "./schema";

interface Props {
  init?: ITribute;
  classes?: string;
}
type TributeResult = { notification_error?: string };

export function TributeForm({ init, classes }: Props) {
  // Keep the email outcome visible when the saved tribute replaces the draft fields.
  const fetcher = useFetcher<TributeResult>();
  return (
    <>
      <TributeFields
        key={`${init?.full_name ?? ""}:${!!init?.notif}`}
        init={init}
        classes={classes}
        fetcher={fetcher}
      />
      <p
        role="alert"
        className="field-err text-destructive-subtle-fg mt-2 empty:hidden"
      >
        {fetcher.data?.notification_error}
      </p>
    </>
  );
}

function TributeFields({
  classes = "",
  init,
  fetcher,
}: Props & { fetcher: FetcherWithComponents<TributeResult> }) {
  const {
    handleSubmit,
    register,
    watch,
    formState: { errors },
  } = useRemixForm<TributeFv>({
    fetcher,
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
        disabled={
          fetcher.state !== "idle" || (!!init?.full_name && !!init.notif)
        }
        type="submit"
        className="btn btn-primary mt-4 justify-self-end"
      >
        Submit
      </button>
    </Form>
  );
}
