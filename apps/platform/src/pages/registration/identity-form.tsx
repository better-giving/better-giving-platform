import { RadioGroup } from "@ark-ui/react/radio-group";
import { Field, LoadText, MaskedInput, RadioTiles } from "@better-giving/ui";
import { ein } from "@better-giving/ui/masks";
import { valibotResolver } from "@hookform/resolvers/valibot";
import { type ReactNode, useState } from "react";
import { useController } from "react-hook-form";
import type { FetcherWithComponents } from "react-router";
import { useRemixForm } from "remix-hook-form";
import { use_submit_event } from "#/analytics";
import { CountryCombo } from "#/components/country-combo";
import type { IRegStartFv } from "@/reg";
import {
  ein_type,
  org_type_labels,
  reg_start_fv,
  type TOrgType,
  US_COUNTRY,
} from "@/reg/schema";

type TBase = "us" | "intl";
type TUsType = Exclude<TOrgType, "other">;

const base_opts: { value: TBase; label: string }[] = [
  { value: "us", label: "United States" },
  { value: "intl", label: "Another country" },
];

const us_type_opts: { value: TUsType; label: string; description: string }[] = [
  {
    value: "501c3",
    label: org_type_labels["501c3"],
    description: "You have an IRS determination letter.",
  },
  {
    value: "us-npo-no-irs-letter",
    label: org_type_labels["us-npo-no-irs-letter"],
    description:
      "Your IRS application is pending or you haven't applied. You'll apply for fiscal sponsorship.",
  },
  {
    value: "us-model-c",
    label: org_type_labels["us-model-c"],
    description:
      "Not a nonprofit corporation. You'll apply for fiscal sponsorship.",
  },
];

const chip =
  "flex items-center rounded-full border border-gray-7 px-4 py-2 text-sm font-semibold select-none cursor-pointer hover:not-data-[state=checked]:border-primary data-[state=checked]:border-primary data-[state=checked]:bg-primary data-[state=checked]:text-primary-fg data-focus-visible:outline-2 data-focus-visible:outline-offset-2 data-focus-visible:outline-ring";

interface IIdentityForm {
  /** owned by the caller so it can read `duplicate` off `fetcher.data` and
   * decide what to show for it — both creating an application and changing
   * one can come back blocked. */
  fetcher: FetcherWithComponents<any>;
  /** where the form posts. the first screen has to name it to keep its
   * `referrer` query; left out, the submission goes to the route it's in. */
  action?: string;
  values: Partial<IRegStartFv>;
  submit_text: string;
  classes?: string;
  /** rendered after the form, never inside it — the first screen's resume
   * strip is a form of its own and must not nest. */
  children?: ReactNode;
  /** dataLayer event pushed once a submission passes validation. named by the
   * caller because this form both creates an application and corrects one;
   * left out, nothing is tracked. */
  event?: string;
}

/** where the org is based, its type and the identity it implies: the only
 * questions asked before an application exists, and the only ones that can be
 * corrected after. shared by the create and the change path, so the two can
 * never drift apart on what a valid identity is */
export function IdentityForm({
  fetcher,
  action,
  values,
  submit_text,
  classes = "",
  children,
  event,
}: IIdentityForm) {
  const busy = fetcher.state !== "idle";

  const {
    register,
    control,
    handleSubmit,
    formState: { errors, isSubmitSuccessful },
  } = useRemixForm<IRegStartFv>({
    fetcher,
    resolver: valibotResolver(reg_start_fv),
    // without it the resolver aborts the pipe on the first failing check, so
    // an untouched international form reports the country and stays silent
    // about the registration number until the country is fixed
    criteriaMode: "all",
    defaultValues: values,
    submitConfig: { action, method: "post" },
    submitHandlers: {
      onInvalid(errors, event) {
        if (errors.o_type && event?.target instanceof HTMLFormElement) {
          event.target
            .querySelector<HTMLInputElement>(
              'input[type="radio"][value="501c3"]'
            )
            ?.focus();
        }
      },
    },
  });

  const { field: o_type } = useController({ control, name: "o_type" });
  const { field: country } = useController({ control, name: "o_hq_country" });
  const { field: o_ein } = useController({ control, name: "o_ein" });
  const type = o_type.value;
  const base: TBase = type === "other" ? "intl" : "us";
  // the u.s. card picked last, restored when the applicant switches back
  const [us_type, set_us_type] = useState<TUsType | undefined>(
    type === "other" ? undefined : type
  );

  use_submit_event(isSubmitSuccessful, event, () => ({
    org_type: o_type.value,
  }));

  return (
    <>
      <fetcher.Form method="POST" onSubmit={handleSubmit} className={classes}>
        <RadioGroup.Root
          value={base}
          onValueChange={(e) => {
            if (e.value === "intl") {
              if (country.value === US_COUNTRY) country.onChange("");
              o_type.onChange("other");
            } else {
              o_type.onChange(us_type ?? null);
            }
          }}
        >
          <RadioGroup.Label className="label mb-2">
            Where are you based?
          </RadioGroup.Label>
          <div className="flex flex-wrap gap-2">
            {base_opts.map((o) => (
              <RadioGroup.Item key={o.value} value={o.value} className={chip}>
                <RadioGroup.ItemText>{o.label}</RadioGroup.ItemText>
                <RadioGroup.ItemHiddenInput />
              </RadioGroup.Item>
            ))}
          </div>
        </RadioGroup.Root>

        {base === "us" ? (
          <>
            <p aria-hidden className="label mt-6 mb-2" data-required="true">
              Organization type
            </p>
            <RadioTiles
              label="Organization type"
              className="[&_svg]:size-3.5"
              hideLabel
              items={us_type_opts}
              value={us_type}
              onValueChange={(t) => {
                set_us_type(t);
                o_type.onChange(t);
              }}
            />
            {errors.o_type && (
              <p
                role="alert"
                className="field-err text-destructive-subtle-fg mt-1"
              >
                Choose your organization type.
              </p>
            )}
            {ein_type(type) && (
              <MaskedInput
                id="o_ein"
                ref={o_ein.ref}
                mask={ein}
                value={ein.format(o_ein.value)}
                onChange={o_ein.onChange}
                onBlur={o_ein.onBlur}
                inputMode="numeric"
                label="Employer Identification Number (EIN)"
                required
                sub="The 9-digit number the IRS issued to your organization."
                placeholder="12-3456789"
                classes={{ container: "mt-6" }}
                error={errors.o_ein?.message}
              />
            )}
          </>
        ) : (
          <>
            <p className="text-sm text-gray-11 mt-2">
              Individuals and unincorporated groups must be U.S.-based.
            </p>
            <CountryCombo
              ref={country.ref}
              exclude_country={US_COUNTRY}
              value={country.value || undefined}
              on_change={(c) => country.onChange(c ?? "")}
              required
              clearable
              label="Country of registration"
              classes={{ container: "mt-6", control: "[&_svg]:size-3.5" }}
              error={errors.o_hq_country?.message}
            />
            <Field
              {...register("o_registration_number")}
              label="Registration number"
              required
              placeholder="e.g. 1234567"
              classes={{ container: "mt-4" }}
              error={errors.o_registration_number?.message}
            />
          </>
        )}

        <button
          type="submit"
          disabled={busy}
          className="btn btn-primary w-full mt-6"
        >
          <LoadText is_loading={busy}>{submit_text}</LoadText>
        </button>
      </fetcher.Form>

      {children}
    </>
  );
}
