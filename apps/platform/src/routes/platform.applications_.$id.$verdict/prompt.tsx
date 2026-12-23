import { Actions, Badge, Field } from "@better-giving/ui";
import { valibotResolver } from "@hookform/resolvers/valibot";
import { ChevronRight, CircleAlert, Info, X } from "lucide-react";
import { useForm } from "react-hook-form";
import {
  Link,
  useFetcher,
  useLocation,
  useParams,
  useRouteLoaderData,
} from "react-router";
import { nonEmpty, object, pipe, string, trim } from "valibot";
import { RouteModal } from "#/components/route-modal";
import type { LoaderData } from "#/routes/platform.applications_.$id/api";
import { paid_by_hand } from "@/reg/schema";

function Content() {
  const { verdict } = useParams();
  const { search } = useLocation();
  const review = useRouteLoaderData<LoaderData>(
    "routes/platform.applications_.$id"
  );
  const org_name = review?.reg.o_name ?? "";

  const fetcher = useFetcher({ key: "application-review" });

  const {
    register,
    formState: { errors },
    handleSubmit,
  } = useForm({
    resolver: valibotResolver(
      object({
        reason:
          verdict === "approved"
            ? pipe(string(), trim())
            : pipe(string(), trim(), nonEmpty("required")),
      })
    ),
    defaultValues: { reason: "" },
  });

  return (
    <form
      onSubmit={handleSubmit((fv) =>
        fetcher.submit(fv, {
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
          Changing application status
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
      {verdict === "approved" ? (
        <Info className="my-6 text-primary pictogram-lg" />
      ) : (
        <CircleAlert className="my-6 text-destructive pictogram-lg" />
      )}

      <h3 className="text-center text-2xl mb-2 leading-tight px-3 sm:px-8">
        <div className="first-letter:uppercase">{verdict}</div>
        <div>Nonprofit</div>
      </h3>

      <p className="px-6 pb-4 text-center text-gray-11 mt-4">
        <span className="block">
          You are about to {verdict === "approved" ? "approve" : "reject"} the
          Application for
        </span>
        <span className="font-semibold block">{org_name}</span>
      </p>

      {verdict === "approved" ? (
        <div className="px-6 pb-4 text-center text-gray-11">
          {paid_by_hand(review?.reg.o_type)
            ? "No money is sent when you approve. Staff review the pending payouts, send one wire by hand and record that wire on the Manual wires page. Approving is irreversible."
            : review?.reg.o_bank_id
              ? "This will immediately payout all pending funds to newly linked bank account and is irreversible."
              : "This registration has a Stripe account and no bank account. Donations Stripe can't receive will wait in the nonprofit's balance until it adds a bank account. This is irreversible."}
        </div>
      ) : null}

      <div className="px-6 pb-4 text-center text-gray-11 font-bold">
        Please ensure you have confirmed all submitted details and supporting
        documentation before proceeding!
      </div>

      <div className="flex items-center gap-2 mb-6">
        <Badge>Under review</Badge>
        <ChevronRight className="icon-xl" />
        {verdict === "approved" ? (
          <Badge variant="success">Approved</Badge>
        ) : (
          <Badge variant="destructive">Rejected</Badge>
        )}
      </div>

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
          disabled={fetcher.state !== "idle"}
          type="submit"
          className="btn btn-primary"
        >
          Submit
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
