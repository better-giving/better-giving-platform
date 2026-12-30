import { ExtLink, Field, Select } from "@better-giving/ui";
import { useEffect, useId, useRef } from "react";
import { useController } from "react-hook-form";
import { type FetcherWithComponents, useParams } from "react-router";
import { useRemixForm } from "remix-hook-form";
import { CountryCombo } from "#/components/country-combo";
import { states } from "#/constants/us-states";
import { PRIVACY_POLICY, TERMS_OF_USE_DONOR } from "@/constants/urls";
import type { KycLoaderData } from "../api";
import type { FV } from "../schema";
import { Tooltip } from "./tooltip";

export const form_style = "w-full p-3";

interface IForm {
  classes?: string;
  user: KycLoaderData;
  fetcher: FetcherWithComponents<unknown>;
}
export function Form({ classes = "", user, fetcher }: IForm) {
  const params = useParams();
  const error_id = useId();

  const init: FV = {
    name: { first: user.first_name, last: user.last_name },
    address: { street: "", complement: "" },
    city: "",
    postal_code: "",
    country: "",
    email: user.email,
    state: "",
    us_state: "",
  };
  const {
    handleSubmit,
    resetField,
    register,
    formState: { errors },
    control,
  } = useRemixForm<FV>({
    defaultValues: init,
    fetcher,
  });

  const { field: country } = useController<FV, "country">({
    control,
    name: "country",
  });
  const { field: us_state } = useController<FV, "state">({
    control,
    name: "state",
  });

  const isUS = /united states/i.test(country.value);
  const result = useRef<HTMLDivElement>(null);
  const error = errors.root?.server?.message;
  useEffect(() => {
    if (error) result.current?.scrollIntoView({ block: "nearest" });
  }, [error]);

  return (
    <fetcher.Form
      method="PUT"
      onSubmit={handleSubmit}
      className={`${classes} ${form_style} grid gap-5 p-4`}
      autoComplete="off"
      autoSave="off"
    >
      <Tooltip txId={params.id ?? ""} classes="col-span-full" />
      <Field
        {...register("name.first")}
        label="First name"
        placeholder="e.g. John"
        required
        error={errors.name?.first?.message}
      />
      <Field
        {...register("name.last")}
        label="Last name"
        placeholder="e.g. Doe"
        required
        error={errors.name?.last?.message}
      />
      <Field
        {...register("address.street")}
        label="Address"
        placeholder="e.g. Street Rd 9920"
        required
        error={errors.address?.street?.message}
      />
      <Field
        {...register("address.complement")}
        label="Address Line 2"
        placeholder="e.g. PO Box 1234"
        error={errors.address?.complement?.message}
      />
      <Field
        {...register("city")}
        label="City"
        placeholder="e.g. London"
        required
        error={errors.city?.message}
      />
      <Field
        {...register("postal_code")}
        label="Zip code"
        placeholder="e.g. 1080"
        required
        error={errors.postal_code?.message}
      />

      <CountryCombo
        label="Country"
        required
        clearable
        flags={false}
        ref={country.ref}
        value={country.value || undefined}
        on_change={(c) => country.onChange(c ?? "")}
        on_reset={() => resetField("us_state")}
        error={errors.country?.message}
      />
      {isUS ? (
        <Select
          required={false}
          label="State"
          onChange={us_state.onChange}
          value={us_state.value}
          options={states}
          classes={{ options: "text-sm" }}
          option_disp={(s) => s}
        />
      ) : (
        <Field
          {...register("state", { shouldUnregister: true })}
          label="State"
          required={false}
          placeholder="e.g. England"
          error={errors.state?.message}
        />
      )}

      <Field
        {...register("email")}
        label="Email address"
        placeholder="e.g. johndoe@mail.com"
        classes={{ container: "col-span-full" }}
        required
        error={errors.email?.message}
      />
      <p className="text-sm col-span-full">
        By submitting this information, you agree to our{" "}
        <ExtLink href={PRIVACY_POLICY} className="link">
          Privacy Policy
        </ExtLink>{" "}
        and{" "}
        <ExtLink href={TERMS_OF_USE_DONOR} className="link">
          Terms of Use
        </ExtLink>
        .
      </p>

      <div ref={result} className="col-span-full grid">
        <button
          className="btn btn-primary"
          aria-describedby={error ? error_id : undefined}
          disabled={fetcher.state !== "idle"}
          type="submit"
        >
          {fetcher.state !== "idle" ? "Processing..." : "Submit"}
        </button>
        <p
          id={error_id}
          role="alert"
          className="field-err text-destructive-subtle-fg not-empty:mt-2"
        >
          {error}
        </p>
      </div>
    </fetcher.Form>
  );
}
