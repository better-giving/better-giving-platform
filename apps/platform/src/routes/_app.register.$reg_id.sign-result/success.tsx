import { LoadText } from "@better-giving/ui";
import { ArrowDownToLine, CircleCheck } from "lucide-react";
import { useEffect, useState } from "react";
import {
  href,
  Link,
  useNavigation,
  useRevalidator,
  useRouteLoaderData,
} from "react-router";
import type { Reg$IdData } from "#/pages/registration/types";
import { Progress } from "@/reg/progress";
import { all_signed } from "@/reg/schema";
import type { SignerCompleteQueryParams } from "./types";

const RECHECK_MS = 2_000;
const GIVE_UP_MS = 60_000;

export default function Success({
  documentGroupEid,
}: SignerCompleteQueryParams) {
  const navigation = useNavigation();
  const { revalidate } = useRevalidator();
  const { reg, connect_routing } = useRouteLoaderData(
    "routes/_app.register.$reg_id"
  ) as Reg$IdData;
  const step = new Progress(reg, connect_routing).step;
  // anvil can return the signer before its webhook saves the signature
  const is_saved = !!reg.o_fsa_signed_doc_url;

  const [gave_up, set_gave_up] = useState(false);
  useEffect(() => {
    if (is_saved) return;
    const id = setTimeout(() => set_gave_up(true), GIVE_UP_MS);
    return () => clearTimeout(id);
  }, [is_saved]);

  // one recheck at a time: a new one would cancel a slow one still in flight
  useEffect(() => {
    if (is_saved || gave_up) return;
    let stopped = false;
    let id = setTimeout(recheck, RECHECK_MS);
    async function recheck() {
      await revalidate();
      if (!stopped) id = setTimeout(recheck, RECHECK_MS);
    }
    return () => {
      stopped = true;
      clearTimeout(id);
    };
  }, [is_saved, gave_up, revalidate]);

  const is_loading = navigation.state === "loading";

  return (
    <>
      <CircleCheck className="text-success pictogram-lg" />
      {/* stays mounted, so each change is announced */}
      <div role="status" className="text-center mt-10 mb-4">
        <h1 className="text-2xl">
          {is_saved
            ? "Fiscal Sponsorship Agreement signature saved"
            : "Fiscal Sponsorship Agreement signed"}
        </h1>
        {is_saved && reg.status === "02" && all_signed(reg) && (
          <p className="mt-4">
            Everything is signed. Your application is with us for final
            approval.
          </p>
        )}
        {!is_saved && gave_up && (
          <p className="mt-4">
            Your signature is taking longer than usual to save. Check your
            application in a few minutes.
          </p>
        )}
      </div>

      <a
        download
        href={`/api/anvil-doc/${documentGroupEid}`}
        className="link mb-4 inline-block"
      >
        <ArrowDownToLine className="icon-lg inline bottom-px relative mr-1" />
        <span className="text-sm font-semibold">Download</span>
      </a>
      {is_saved || gave_up ? (
        <Link
          aria-disabled={is_loading}
          className="w-full max-w-105 btn btn-primary mt-4"
          to={`${href("/register/:reg_id", { reg_id: reg.id })}/${step}`}
        >
          {is_loading ? "Loading..." : "Continue"}
        </Link>
      ) : (
        <button
          type="button"
          disabled
          className="w-full max-w-105 btn btn-primary mt-4"
        >
          <LoadText is_loading text="Saving your signature...">
            Continue
          </LoadText>
        </button>
      )}
    </>
  );
}
