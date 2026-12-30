import { ExtLink, Field, Form } from "@better-giving/ui";
import { valibotResolver } from "@hookform/resolvers/valibot";
import { InfoIcon } from "lucide-react";
import { useForm } from "react-hook-form";
import { type FVAdv, schema_adv } from "./types";

interface Props extends FVAdv {
  classes?: string;
  is_submitting: boolean;
  on_submit: (fv: FVAdv) => void;
}

export function SettingsAdv({
  classes = "",
  on_submit,
  is_submitting,
  ...fv
}: Props) {
  const {
    handleSubmit,
    reset: hookFormReset,
    formState: { isDirty, errors, isSubmitting },
    register,
  } = useForm<FVAdv>({
    resolver: valibotResolver(schema_adv),
    //set new config as default, so user would need to make a change to be able to update again
    values: fv,
  });

  return (
    <Form
      disabled={isSubmitting}
      className={`${classes} @container/configurer card self-start`}
      onSubmit={handleSubmit((x) => on_submit(x))}
      onReset={(e) => {
        e.preventDefault();
        hookFormReset();
      }}
    >
      <h5>Advanced Settings</h5>
      <p className="mb-4">
        <InfoIcon className="relative inline bottom-px icon-sm" />{" "}
        <span className="text-sm">
          For automatic redirects, save the URL below. Then replace your plain
          iframe with the container and add the script as shown.
        </span>
      </p>
      <Field
        sub={
          <p className="text-sm mb-2">
            For redirects to external sites, the{" "}
            <ExtLink
              className="font-mono link text-xs"
              href="https://developer.mozilla.org/en-US/docs/Web/API/URLSearchParams"
            >
              URL parameters
            </ExtLink>{" "}
            include{" "}
            <code className="text-xs text-warning-subtle-fg bg-gray-3 p-0.5 rounded">
              donation_id
            </code>
            ,{" "}
            <code className="text-xs text-warning-subtle-fg bg-gray-3 p-0.5 rounded">
              donation_amount
            </code>
            ,{" "}
            <code className="text-xs text-warning-subtle-fg bg-gray-3 p-0.5 rounded">
              donation_currency
            </code>
            ,{" "}
            <code className="text-xs text-warning-subtle-fg bg-gray-3 p-0.5 rounded">
              payment_method
            </code>
            , and{" "}
            <code className="text-xs text-warning-subtle-fg bg-gray-3 p-0.5 rounded">
              donor_name
            </code>{" "}
            when known. Links to Better Giving pages omit these details.
          </p>
        }
        {...register("success_redirect")}
        label="Custom success redirect URL"
        placeholder="e.g. https://yoursite.com/thank-you"
        classes={{ container: "" }}
        error={errors.success_redirect?.message}
      />

      <button
        disabled={!isDirty}
        type="submit"
        className="justify-self-end mt-6 btn btn-primary"
      >
        {isSubmitting ? "Saving.." : "Save"}
      </button>
    </Form>
  );
}
