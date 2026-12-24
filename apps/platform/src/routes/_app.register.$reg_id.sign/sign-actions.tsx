import { Actions, LoadText } from "@better-giving/ui";
import { useState } from "react";
import { Link, useFetcher } from "react-router";
import { FormNotice } from "#/pages/@sections/form-notice";
import type { IFsaDocs, IReg } from "@/reg";
import { steps } from "@/reg/routes";

/** sends the agreement's answers and hands over to the signing link that comes
 * back. saved answers nobody changed go straight to the link they have. */
export const use_sign = (reg: IReg) => {
  // a refusal is `resp.fail`'s body; a landed post redirects
  const fetcher = useFetcher<{ message?: string }>();
  const [is_leaving, set_is_leaving] = useState(false);

  const send = (docs: IFsaDocs, is_dirty: boolean) => {
    if (!is_dirty && reg.o_fsa_signing_url) {
      set_is_leaving(true);
      window.location.href = reg.o_fsa_signing_url;
      return;
    }
    fetcher.submit(
      { ...docs },
      { encType: "application/json", method: "POST" }
    );
  };

  return {
    send,
    pending: is_leaving || fetcher.state !== "idle",
    refusal: fetcher.state === "idle" ? fetcher.data?.message : undefined,
  };
};

interface ISignActions {
  label: string;
  pending: boolean;
  refusal?: string;
}

export function SignActions({ label, pending, refusal }: ISignActions) {
  return (
    <>
      {refusal && <FormNotice classes="mt-6">{refusal}</FormNotice>}
      <Actions classes="mt-8">
        <Link
          aria-disabled={pending}
          onClick={pending ? (event) => event.preventDefault() : undefined}
          to={`../${steps.summary}`}
          className="min-w-32 btn-secondary btn"
        >
          Back
        </Link>
        <button
          disabled={pending}
          type="submit"
          className="min-w-32 btn btn-primary"
        >
          <LoadText is_loading={pending} text="Opening...">
            {label}
          </LoadText>
        </button>
      </Actions>
    </>
  );
}
