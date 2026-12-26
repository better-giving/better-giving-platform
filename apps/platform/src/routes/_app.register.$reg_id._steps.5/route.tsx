import { useEffect, useRef } from "react";
import { Outlet, useFetcher } from "react-router";
import { step_loader } from "#/pages/registration/data/step-loader";
import type { IReg } from "@/reg";
import { all_signed, open_docs, sign_docs } from "@/reg/schema";
import type { Route } from "./+types/route";
import { Application } from "./application";
import { Documents } from "./documents";
import { Group, Item } from "./group";

export { ErrorBoundary } from "#/components/error";
export { submit_action as action } from "./submit-action";
export const loader = step_loader(5);

const headline = (reg: IReg, refused: boolean): string => {
  if (reg.status === "04") return "Your application was rejected";
  if (reg.status !== "02") {
    return refused ? "Your application wasn't submitted" : "Ready to submit";
  }
  const [to_sign, next] = open_docs(reg);
  if (next) return "Your documents are ready to sign";
  if (to_sign === "w9") return "Your W-9 is ready to sign";
  if (to_sign) return "Your fiscal sponsorship agreement is ready to sign";
  return sign_docs(reg).length > 0 && all_signed(reg)
    ? "Your application is in final review"
    : "Your application is in review";
};

export default function Page({ loaderData: reg }: Route.ComponentProps) {
  const fetcher = useFetcher({ key: "reg-sub" });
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

  // a refusal is `resp.fail`'s body; a landed submit answers `{ first }`
  const refusal: string | undefined =
    fetcher.state === "idle" ? fetcher.data?.message : undefined;

  const in_review = reg.status === "02";
  // with no document to sign, nothing is left unsigned
  const signed = all_signed(reg);
  const deciding = in_review && signed;

  return (
    <div>
      <h2
        className={`px-4 md:px-6 text-2xl font-semibold text-balance ${
          reg.status === "04" ? "text-destructive-subtle-fg" : ""
        }`}
      >
        {headline(reg, !!refusal)}
      </h2>
      {!in_review && <Rejection reg={reg} />}

      <div className="grid gap-2 mt-6">
        <Application reg={reg} refusal={refusal} />
        <Documents reg={reg} current={in_review && !signed} />
        <Group
          title="Approval"
          current={deciding}
          items={
            <Item done={false}>
              <p className={deciding ? "font-semibold" : ""}>
                Decision by Better Giving
              </p>
              {deciding && (
                <p className="mt-0.5 text-sm text-gray-11">
                  We'll email it to you.
                </p>
              )}
            </Item>
          }
        />
      </div>
      {/** render prompts */}
      <Outlet />
    </div>
  );
}

/** staff's words, as the rejection mail quoted them. a saved change reopens the
 * application as a draft and keeps the reason, which the next submit clears */
function Rejection({ reg }: { reg: IReg }) {
  const reason = reg.status_rejected_reason?.trim();
  const rejected = reg.status === "04";
  if (!reason) {
    return rejected ? (
      <p className="mt-4 px-4 md:px-6">The email we sent you says why.</p>
    ) : null;
  }
  return (
    <div className="mt-4 px-4 md:px-6">
      <p className="text-sm text-gray-11">
        {rejected
          ? "Why we rejected it"
          : "Why we rejected your application last time"}
      </p>
      <p className="mt-0.5 max-w-140 whitespace-pre-line wrap-anywhere">
        {reason}
      </p>
    </div>
  );
}
