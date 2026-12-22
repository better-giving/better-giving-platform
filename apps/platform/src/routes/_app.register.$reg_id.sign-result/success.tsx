import { ArrowDownToLine, CircleCheck, LoaderCircle } from "lucide-react";
import { useEffect, useState } from "react";
import {
  href,
  Link,
  useNavigation,
  useRevalidator,
  useRouteLoaderData,
} from "react-router";
import { steps } from "#/pages/registration/routes";
import type { Reg$IdData } from "#/pages/registration/types";
import { Progress } from "@/reg/progress";
import type { SignerCompleteQueryParams } from "./types";

const RECHECK_MS = 2_000;
const SLOW_AFTER_MS = 30_000;

export default function Success({
  documentGroupEid,
}: SignerCompleteQueryParams) {
  const navigation = useNavigation();
  const { revalidate, state } = useRevalidator();
  const { reg, connect_routing } = useRouteLoaderData(
    "routes/_app.register.$reg_id"
  ) as Reg$IdData;
  const step = new Progress(reg, connect_routing).step;
  const saved = !!reg.o_fsa_signed_doc_url;

  // anvil returns the signer here before its webhook saves the signed
  // agreement, and banking opens only once it is saved
  useEffect(() => {
    if (saved || state !== "idle") return;
    const id = setTimeout(revalidate, RECHECK_MS);
    return () => clearTimeout(id);
  }, [saved, state, revalidate]);

  const [slow, set_slow] = useState(false);
  useEffect(() => {
    if (saved) return;
    const id = setTimeout(() => set_slow(true), SLOW_AFTER_MS);
    return () => clearTimeout(id);
  }, [saved]);

  const is_loading = navigation.state === "loading";

  return (
    <>
      {/* stays mounted, so the change from waiting to saved is announced */}
      <div role="status" className="grid justify-items-center text-center">
        {saved ? (
          <>
            <CircleCheck className="text-success pictogram-lg" />
            <h1 className="text-2xl mt-10 mb-4">
              Fiscal Sponsorship Agreement signature was successfully saved!
            </h1>
          </>
        ) : (
          <>
            <LoaderCircle className="text-primary pictogram-lg animate-spin" />
            <h1 className="text-2xl mt-10 mb-4">Saving your signature</h1>
            {slow ? (
              <p>
                This is taking longer than usual. You can leave and come back to
                your application later. If it still asks you to sign, email{" "}
                <a className="link" href="mailto:hi@better.giving">
                  hi@better.giving
                </a>
                .
              </p>
            ) : (
              <p>Keep this page open. You don't need to sign again.</p>
            )}
          </>
        )}
      </div>

      {saved && (
        <>
          <a
            download
            href={`/api/anvil-doc/${documentGroupEid}`}
            className="link mb-4 inline-block"
          >
            <ArrowDownToLine className="icon-lg inline bottom-px relative mr-1" />
            <span className="text-sm font-semibold">Download</span>
          </a>
          <Link
            aria-disabled={is_loading}
            className="w-full max-w-105 btn btn-primary mt-4"
            to={`${href("/register/:reg_id", {
              reg_id: reg.id,
            })}/${step === 5 ? steps.summary : steps.banking}`}
          >
            {is_loading ? "Loading..." : "Continue"}
          </Link>
        </>
      )}
    </>
  );
}
