import { Actions, Badge, Field } from "@better-giving/ui";
import { valibotResolver } from "@hookform/resolvers/valibot";
import { ChevronRight, CircleAlert, Info, X } from "lucide-react";
import { useState } from "react";
import { useForm } from "react-hook-form";
import {
  Link,
  useFetcher,
  useLoaderData,
  useLocation,
  useOutletContext,
  useParams,
} from "react-router";
import { nonEmpty, object, pipe, string, trim } from "valibot";
import { RouteModal } from "#/components/route-modal";
import {
  fs_details_type,
  type IReg,
  open_docs,
  paid_by_hand,
  sign_docs,
  signing_status,
} from "@/reg/schema";

function Content() {
  const { verdict } = useParams();
  const { search } = useLocation();
  // the page can swap in newer answers under the open dialog, which keeps the
  // ones staff had read when they opened it: a send carries their version
  const [reg] = useState(useOutletContext<IReg>());
  const doc = sign_docs(reg).find((d) => `send-${d.doc}` === verdict);
  const doc_name = doc?.doc === "w9" ? "W-9" : "agreement";
  const settings = useLoaderData<{ template_ready: boolean } | null>();
  const missing_template = doc?.doc === "fsa" && !settings?.template_ready;

  const fetcher = useFetcher({ key: "application-review" });

  const {
    register,
    formState: { errors },
    handleSubmit,
  } = useForm({
    resolver: valibotResolver(
      object({
        reason:
          verdict === "approved" || doc
            ? pipe(string(), trim())
            : pipe(string(), trim(), nonEmpty("required")),
      })
    ),
    defaultValues: { reason: "" },
  });

  return (
    <form
      onSubmit={handleSubmit((fv) =>
        fetcher.submit(doc ? { updated_at: reg.updated_at } : fv, {
          encType: "application/json",
          method: "POST",
          // the list's view rides to the action, whose redirect carries it on
          action: `.${search}`,
        })
      )}
      className="contents"
    >
      <div className="relative w-full">
        <p className="sm:text-xl font-bold text-center border-b border-hairline px-16 py-5">
          {doc ? "Documents to sign" : "Changing application status"}
        </p>
        <Link
          aria-label="Close"
          aria-disabled={fetcher.state !== "idle"}
          preventScrollReset
          replace
          to={{ pathname: "..", search }}
          className="btn btn-icon btn-secondary absolute top-1/2 right-4 -translate-y-1/2 aria-disabled:pointer-events-none"
        >
          <X className="icon-xl" />
        </Link>
      </div>
      {verdict === "approved" || doc ? (
        <Info className="my-6 text-primary pictogram-lg" />
      ) : (
        <CircleAlert className="my-6 text-destructive pictogram-lg" />
      )}

      <h3 className="text-center text-2xl mb-2 leading-tight px-3 sm:px-8">
        <div className="first-letter:uppercase">
          {missing_template
            ? "Agreement not ready"
            : doc
              ? `Send the ${doc_name}${doc.sent_at ? " again" : ""}?`
              : verdict}
        </div>
        {!doc && <div>Nonprofit</div>}
      </h3>

      {!doc && (
        <p className="px-6 pb-4 text-center text-gray-11 mt-4">
          <span className="block">
            {`You are about to ${verdict === "approved" ? "approve" : "reject"} the Application for`}
          </span>
          <span className="font-semibold block">{reg.o_name}</span>
        </p>
      )}

      {doc && (
        <p className="px-6 pb-6 text-center text-gray-11 wrap-anywhere">
          {missing_template ? (
            "The agreement template isn't set up yet. Keep this application in review."
          ) : (
            <>
              We'll email <span className="text-gray-12">{reg.r_id}</span> a
              link to sign it.
            </>
          )}
        </p>
      )}

      {verdict === "approved" ? (
        <div className="px-6 pb-4 text-center text-gray-11">
          {paid_by_hand(reg.o_type)
            ? "No money is sent when you approve. Staff review the pending payouts, send one wire by hand and record that wire on the Manual wires page. Approving is irreversible."
            : reg.o_bank_id
              ? "This will immediately payout all pending funds to newly linked bank account and is irreversible."
              : "This registration has a Stripe account and no bank account. Donations Stripe can't receive will wait in the nonprofit's balance until it adds a bank account. This is irreversible."}
        </div>
      ) : null}

      {!missing_template && doc?.doc !== "w9" && (
        <div className="px-6 pb-4 text-center text-gray-11 font-bold">
          {doc && fs_details_type(reg.o_type)
            ? "Confirm all submitted details and documents, that both Terms are in effect, and that legal review of this agreement is complete."
            : "Please ensure you have confirmed all submitted details and supporting documentation before proceeding!"}
        </div>
      )}

      {/* a send while another document is out changes no status */}
      {!missing_template && !(doc && open_docs(reg).length > 0) && (
        <div className="flex items-center gap-2 mb-6">
          <Badge>{signing_status(reg) ?? "Under review"}</Badge>
          <ChevronRight className="icon-xs" />
          {doc ? (
            <Badge>Waiting for signature</Badge>
          ) : verdict === "approved" ? (
            <Badge variant="success">Approved</Badge>
          ) : (
            <Badge variant="destructive">Rejected</Badge>
          )}
        </div>
      )}

      {verdict === "rejected" && (
        <div className="px-6 w-full pb-6">
          <Field
            {...register("reason")}
            error={errors.reason?.message}
            required
            type="textarea"
            label="Reason for rejection:"
          />
        </div>
      )}

      <Actions band>
        <Link
          to={{ pathname: "..", search }}
          aria-disabled={fetcher.state === "submitting"}
          type="button"
          className="btn-secondary btn"
          preventScrollReset
          replace
        >
          Cancel
        </Link>
        <button
          disabled={fetcher.state !== "idle" || missing_template}
          type="submit"
          className="btn btn-primary"
        >
          {doc ? `Send ${doc_name}` : "Submit"}
        </button>
      </Actions>
    </form>
  );
}

export default function Prompt() {
  const { search } = useLocation();
  return (
    // Escape and an outside click close through this, so it keeps the view too
    <RouteModal
      to={`..${search}`}
      classes="grid content-start justify-items-center bg-popover"
    >
      <Content />
    </RouteModal>
  );
}
