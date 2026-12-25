import { Fieldset } from "@ark-ui/react/fieldset";
import { Combo, Field, FloatingField, FloatingInput } from "@better-giving/ui";
import { valibotResolver } from "@hookform/resolvers/valibot";
import {
  type Control,
  type UseFormRegister,
  useController,
  useForm,
} from "react-hook-form";
import { states } from "#/constants/us-states";
import { country_names } from "@/constants/countries";
import { donor_fv, type IDonorFv as FV } from "@/donations/schema";
import { BackBtn } from "./common/back-btn";
import { use_donation } from "./context";
import { pin_bar } from "./pin";

interface Props {
  value: FV;
  on_back(): void;
  on_change(donor: FV): void;
  classes?: string;
}

export function DonorStep({ classes = "", on_change, value }: Props) {
  const { don, don_set } = use_donation();
  const {
    handleSubmit,
    register,
    control,
    formState: { errors, isSubmitting },
  } = useForm<FV>({
    resolver: valibotResolver(donor_fv),
    values: value,
    criteriaMode: "all",
  });

  // the picked row's fill, in the tenant's accent. set on the popup alone:
  // nothing else in the form follows it.
  const popup_vars = { "--secondary-active": don.config?.accent_secondary };

  const pin = don.pin === true;
  const on_submit = handleSubmit((x) => on_change(x));
  const fields = (
    <>
      <BackBtn
        className=""
        type="button"
        onClick={() =>
          don_set((x) => ({
            ...x,
            [x.method]: { ...x[x.method], step: "form" },
          }))
        }
      />

      <p className="label">Payment information</p>

      <Field
        label="Your email"
        required
        placeholder="e.g. john@doe.com"
        {...register("email")}
        error={errors.email?.message}
        classes={{}}
        sub="We'll send your donation receipt to this email."
      />

      <Fieldset.Root className="grid grid-cols-2 group gap-4">
        <Fieldset.Legend className="col-span-full label mb-3">
          Your name{" "}
          <span className="block text-sm text-gray-11 font-normal">
            as would appear in your tax receipt and donation record.
          </span>
        </Fieldset.Legend>
        <FloatingField
          required
          label="First name"
          input={<FloatingInput {...register("first_name")} />}
          error={errors.first_name?.message}
        />
        <FloatingField
          required
          label="Last name"
          input={<FloatingInput {...register("last_name")} />}
          error={errors.last_name?.message}
        />
      </Fieldset.Root>

      <Field
        label="Your employer"
        // promises the email, not a verdict — a match determination is only
        // deliverable for verified employers, so anything stronger is false
        // for most donors
        sub="Many employers match their employees' donations. Add yours and we'll email you what to do next."
        {...register("company_name")}
        error={errors.company_name?.message}
        classes={{}}
        // a real employer, never Better Giving — naming the platform's own
        // nonprofit is what taught donors to enter who they represent
        placeholder="e.g. Microsoft"
        // the fill rate here is what the whole matching pipeline depends
        // on, so this field opts into autofill where the rest of the form
        // does not
        autoComplete="organization"
      />

      {don.recipient.donor_address_required && (
        <AddressFields
          classes="mt-2"
          control={control}
          register={register}
          errors={errors}
          popup_vars={popup_vars}
        />
      )}
    </>
  );
  const cont = (
    <button
      disabled={isSubmitting}
      className={
        pin
          ? "btn btn-form-primary w-full"
          : "mt-auto btn btn-form-primary col-span-full"
      }
      type="submit"
    >
      Continue
    </button>
  );

  if (!pin) {
    return (
      <form
        onSubmit={on_submit}
        className={`flex flex-col p-4 @xl/steps:p-8 gap-4 content-start ${classes}`}
      >
        {fields}
        {cont}
      </form>
    );
  }

  return (
    <form
      onSubmit={on_submit}
      className={`flex min-h-full flex-1 flex-col ${classes}`}
    >
      <div className="flex min-h-0 flex-1 flex-col content-start gap-4 p-5 sm:p-6">
        {fields}
      </div>
      <div data-pin="" className={pin_bar}>
        {cont}
      </div>
    </form>
  );
}

const US_RE = /united states/i;

/** mounted only when address is required — keeps useController from registering address fields otherwise */
function AddressFields({
  control,
  register,
  errors,
  popup_vars,
  classes = "",
}: {
  control: Control<FV>;
  register: UseFormRegister<FV>;
  errors: ReturnType<typeof useForm<FV>>["formState"]["errors"];
  popup_vars: Record<string, string | undefined>;
  classes?: string;
}) {
  const { field: country } = useController<FV, "address.country">({
    control,
    name: "address.country",
  });

  const is_US = US_RE.test(country.value || "");

  const { field: state } = useController<FV, "address.state">({
    control,
    name: "address.state",
  });

  return (
    <Fieldset.Root className={`grid gap-4 ${classes}`}>
      <Fieldset.Legend className="label mb-3">Your address</Fieldset.Legend>
      <FloatingField
        required
        label="Street"
        input={<FloatingInput {...register("address.street")} />}
        error={errors.address?.street?.message}
      />
      <FloatingField
        required
        label="City"
        input={<FloatingInput {...register("address.city")} />}
        error={errors.address?.city?.message}
      />
      <FloatingField
        required
        label="Zip code"
        input={<FloatingInput {...register("address.zip_code")} />}
        error={errors.address?.zip_code?.message}
      />

      {/* both combos carry an empty placeholder, never none: the floating
          label reads `:placeholder-shown` to decide rest vs. raised. label,
          error and the asterisk belong to the wrapper — the control would
          render a second copy of each. */}
      <FloatingField
        required
        label="Country"
        error={errors.address?.country?.message}
        input={
          <Combo
            required
            ref={country.ref}
            // nested-optional in the schema, and the seam reads undefined as
            // nothing-selected
            value={country.value || undefined}
            on_change={(x) => {
              country.onChange(x ?? "");
              state.onChange("");
            }}
            options={country_names}
            placeholder=""
            popup_vars={popup_vars}
          />
        }
      />
      <FloatingField
        required={is_US}
        label="State"
        error={errors.address?.state?.message}
        input={
          <Combo
            required={is_US}
            ref={state.ref}
            value={state.value || undefined}
            on_change={(x) => state.onChange(x ?? "")}
            options={is_US ? states : []}
            // outside the US there is no list to pick from, so what the donor
            // types is the value
            allow_custom={!is_US}
            placeholder=""
            popup_vars={popup_vars}
          />
        }
      />
    </Fieldset.Root>
  );
}
