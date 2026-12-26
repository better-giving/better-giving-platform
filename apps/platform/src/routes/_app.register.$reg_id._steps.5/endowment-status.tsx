import { Button } from "@better-giving/ui";
import { CircleAlert, Hourglass } from "lucide-react";
import { useEffect, useRef } from "react";
import { href, useFetcher } from "react-router";
import type { IReg } from "@/reg";
import { steps } from "@/reg/routes";
import { all_signed, is_fs_type, open_docs, sign_docs } from "@/reg/schema";
import type { submit_action } from "./submit-action";

const doc_names = { w9: "W-9", fsa: "agreement" };

/** in review with nothing open to sign: once one document is signed, names it
 * and the one still to come */
const in_review_text = (reg: IReg) => {
  const docs = sign_docs(reg);
  const signed = docs.find((d) => d.signed_url);
  const next = docs.find((d) => !d.signed_url);
  return signed && next
    ? `We have your signed ${doc_names[signed.doc]}. We'll email you when your ${doc_names[next.doc]} is ready to sign.`
    : "We're reviewing your application. We'll email you when there's a document to sign.";
};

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

  const [to_sign] = open_docs(reg);
  if (to_sign) {
    return (
      <div className={`grid justify-items-start ${classes}`}>
        {/* a full page load: the w-9 opens on anvil's site, and the browser
            shows the wait for it */}
        <Button
          variant="primary"
          href={href("/register/:reg_id/sign", { reg_id: reg.id })}
          classes="min-w-32"
        >
          {to_sign === "w9" ? "Sign your W-9" : "Sign your agreement"}
        </Button>
      </div>
    );
  }

  if (status === "02") {
    const text = !is_fs_type(reg.o_type)
      ? "Your application has been submitted for review"
      : all_signed(reg)
        ? "Everything is signed. Your application is with us for final approval."
        : in_review_text(reg);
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
