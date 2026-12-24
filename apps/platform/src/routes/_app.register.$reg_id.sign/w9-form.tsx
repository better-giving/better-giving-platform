import { LoadText } from "@better-giving/ui";
import { useFetcher } from "react-router";
import { FormNotice } from "#/pages/@sections/form-notice";

/** opens the w-9, which holds its own questions */
export function W9Form() {
  // a refusal is `resp.fail`'s body; a landed post redirects
  const fetcher = useFetcher<{ message?: string }>();
  const pending = fetcher.state !== "idle";
  const refusal = pending ? undefined : fetcher.data?.message;
  return (
    <fetcher.Form method="POST">
      <input type="hidden" name="doc" value="w9" />
      {refusal && <FormNotice classes="mt-6">{refusal}</FormNotice>}
      <button
        disabled={pending}
        type="submit"
        className="mt-6 min-w-32 btn btn-primary max-sm:w-full"
      >
        <LoadText is_loading={pending} text="Opening...">
          Open the W-9
        </LoadText>
      </button>
    </fetcher.Form>
  );
}
