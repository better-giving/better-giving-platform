import { Group, use_ask_prompt } from "@better-giving/ui";
import { useEffect, useRef } from "react";
import type { MetaFunction, ShouldRevalidateFunction } from "react-router";
import { href, useFetcher, useNavigate, useParams } from "react-router";
import { BankDetails, type OnSubmit } from "#/components/bank-details";
import { NestedHeader } from "#/components/nested-header";
import { submit_error_prompt } from "#/helpers/error-prompt";
import { admin_page_meta } from "#/routes/admin.$id/page-meta";
import { BankCodeStep, type ICodeStep } from "./code-step";
import { FormButtons } from "./form-buttons";

export { ErrorBoundary } from "#/components/error";
export { action, loader } from "./api";

// finishing a Set Default or a Delete posts to that bank account's own action.
// by then the code is spent, so this page's loader would read "no live code" and
// mail a new one. only a post to this page itself (the code form, the bank
// submit) reruns it
export const shouldRevalidate: ShouldRevalidateFunction = ({
  formAction,
  currentUrl,
  defaultShouldRevalidate,
}) => {
  if (!formAction) return defaultShouldRevalidate;
  const to = new URL(formAction, currentUrl);
  return to.pathname === currentUrl.pathname && defaultShouldRevalidate;
};

export const meta: MetaFunction = ({ matches }) =>
  admin_page_meta("Bank account details", matches);

export default function Banking({
  loaderData,
}: {
  loaderData?: { step: ICodeStep | null; finish?: string | null };
}) {
  const { id: endowIdParam = "" } = useParams();
  const fetcher = useFetcher();
  const ask_prompt = use_ask_prompt();

  const submit: OnSubmit = async (recipient, bankStatementUrl) => {
    const { id, details, currency } = recipient;
    //creating account return V1Recipient and doesn't have longAccount summary field
    const bankSummary = `${currency.toUpperCase()} account ending in ${
      details.accountNumber?.slice(-4) || "0000"
    } `;

    fetcher.submit(
      {
        wiseRecipientID: id.toString(),
        bankSummary,
        endowmentID: +endowIdParam,
        bankStatementFile: {
          name: bankStatementUrl,
          publicUrl: bankStatementUrl,
        },
      },
      { action: ".", method: "POST", encType: "application/json" }
    );
  };

  // a rejected submit resolves instead of throwing: the action returns a tagged
  // failure (`resp.fail`) the client reads off `fetcher.data`, while a landed
  // one redirects and never lands here.
  useEffect(() => {
    if (fetcher.state !== "idle" || !fetcher.data?.message) return;
    ask_prompt(
      submit_error_prompt(fetcher.data, {
        context: "submitting banking application",
      }),
      { key: "banking-submit-error" }
    );
  }, [fetcher.state, fetcher.data, ask_prompt]);

  // a Set Default, a Delete or connecting Stripe sent a person signed in
  // through their site here for the code: once it is in, the page finishes
  // what they asked for. the intent is signed by the server for this session
  const finish = loaderData?.finish;
  const finishing_now = !!finish && !loaderData?.step;
  const navigate = useNavigate();
  const finisher = useFetcher();
  const started = useRef(false);
  const was_busy = useRef(false);
  useEffect(() => {
    if (!finishing_now || !finish || started.current) return;
    started.current = true;
    if (finish.startsWith("stripe")) {
      window.location.assign(
        `/api/stripe-connect/start?kind=npo&npo_id=${endowIdParam}${finish === "stripe-replace" ? "&replace=1" : ""}`
      );
      return;
    }
    const [kind, bank_id] = finish.split(":");
    const to = href("/admin/:id/banking/:bank_id", {
      id: endowIdParam,
      bank_id,
    });
    finisher.submit(
      null,
      kind === "delete"
        ? { method: "DELETE", action: `${to}/delete` }
        : { method: "POST", action: to }
    );
  }, [finishing_now, finish, endowIdParam, finisher]);
  // a Set Default answers with its notice and no redirect: back to the banking
  // page, where the notice shows
  useEffect(() => {
    if (finisher.state !== "idle") was_busy.current = true;
    else if (was_busy.current) {
      navigate(href("/admin/:id/banking", { id: endowIdParam }));
    }
  }, [finisher.state, navigate, endowIdParam]);

  // a person signed in through their site enters the emailed code first
  if (loaderData?.step) {
    return (
      <div className="px-4 py-4 md:px-10 md:py-8">
        <NestedHeader
          parents={[
            {
              label: "Banking",
              to: href("/admin/:id/banking", { id: endowIdParam }),
            },
          ]}
          title="Bank account details"
          classes="mb-6"
        />
        <BankCodeStep step={loaderData.step} />
      </div>
    );
  }

  // finishing what they asked for: the add-account form is not what they came
  // for, so it is not shown while that runs
  if (finishing_now) {
    return (
      <div className="px-4 py-4 md:px-10 md:py-8">
        <NestedHeader
          parents={[
            {
              label: "Banking",
              to: href("/admin/:id/banking", { id: endowIdParam }),
            },
          ]}
          title="Bank account details"
          classes="mb-6"
        />
      </div>
    );
  }

  return (
    <div className="px-4 py-4 md:px-10 md:py-8">
      <NestedHeader
        parents={[
          {
            label: "Banking",
            to: href("/admin/:id/banking", { id: endowIdParam }),
          },
        ]}
        title="Add bank account"
        classes="mb-6"
      />
      <Group
        card={false}
        heading_level={2}
        classes="max-w-2xl"
        title="Bank account details"
        description="The following information will be used to register your bank account that will be used to withdraw your funds."
      >
        <BankDetails
          verified
          FormButtons={FormButtons}
          onSubmit={submit}
          is_loading={fetcher.state !== "idle"}
        />
      </Group>
    </div>
  );
}
