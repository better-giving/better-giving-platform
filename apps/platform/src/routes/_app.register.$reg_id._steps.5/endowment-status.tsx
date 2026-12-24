import { Button } from "@better-giving/ui";
import { CircleAlert, FileSignature, Hourglass } from "lucide-react";
import { useEffect, useRef } from "react";
import { useFetcher } from "react-router";
import type { IReg } from "@/reg";
import { routes, steps } from "@/reg/routes";
import { awaiting_signature, is_fs_type } from "@/reg/schema";
import type { submit_action } from "./submit-action";

type Props = {
  reg: IReg;
  classes?: string;
};

export function EndowmentStatus({ reg, classes = "" }: Props) {
  const { status } = reg;
  const fetcher = useFetcher<typeof submit_action>({ key: "reg-sub" });
  const is_submitting = fetcher.state !== "idle";
  const conversion_pushed = useRef(false);

  // gtm conversion, keyed to this fetcher's first-submit answer — not to status
  // "02", so a returning visitor opening an already-submitted application never re-fires it.
  // dataLayer only exists once consent init runs (prod), hence the optional call.
  useEffect(() => {
    if (conversion_pushed.current) return;
    if (fetcher.state !== "idle" || !fetcher.data?.first) return;
    conversion_pushed.current = true;
    window.dataLayer?.push({ event: "nonprofit_signup" });
  }, [fetcher.state, fetcher.data]);

  if (!status || status === "01") {
    return (
      <fetcher.Form method="POST" className={`actions ${classes}`}>
        <Button
          variant="secondary"
          to={`../${steps.banking}`}
          disabled={is_submitting}
          classes="min-w-32"
        >
          Back
        </Button>
        <Button
          variant="primary"
          type="submit"
          is_loading={is_submitting}
          classes="min-w-32"
        >
          Continue
        </Button>
      </fetcher.Form>
    );
  }

  if (status === "04") {
    return (
      <fetcher.Form
        method="POST"
        className={`max-sm:grid text-destructive-subtle-fg ${classes} content-start`}
      >
        <p className="mb-6 max-sm:grid justify-items-center gap-2">
          <CircleAlert className="inline relative bottom-px mr-2 icon-xl" />
          <span className="max-sm:text-center">
            Your nonprofit's application has been rejected.
          </span>
        </p>
        <Button
          variant="primary"
          type="submit"
          is_loading={is_submitting}
          classes="min-w-32"
        >
          Resubmit
        </Button>
      </fetcher.Form>
    );
  }

  if (awaiting_signature(reg)) {
    return (
      <div className={`grid justify-items-start gap-4 ${classes}`}>
        <p>
          <FileSignature
            className="icon-lg relative bottom-px inline mr-2 text-gray-11"
            aria-hidden
          />
          Your application passed review. Sign your fiscal sponsorship agreement
          and you're approved.
        </p>
        <Button variant="primary" to={`../${routes.sign}`} classes="min-w-32">
          Go to your agreement
        </Button>
      </div>
    );
  }

  if (status === "02") {
    const text = !is_fs_type(reg.o_type)
      ? "Your application has been submitted for review"
      : reg.o_fsa_signed_doc_url
        ? "Your agreement is signed and your application is with us for approval"
        : "Your application has been submitted for review. If it passes, we'll email you an agreement to sign.";
    return (
      <div
        className={`max-sm:grid justify-items-center gap-2 text-gray-11 ${classes}`}
      >
        <Hourglass className="icon-lg relative bottom-px inline mr-2" />
        <span className="max-sm:text-center">{text}</span>
      </div>
    );
  }
}
