import { BareIconButton } from "@better-giving/ui";
import { Copy } from "lucide-react";
import { useEffect, useState } from "react";
import type { IWireDetails } from "./api";

interface IProps {
  wire: IWireDetails;
}

export function WireDetails({ wire }: IProps) {
  const rows = [
    ["Account holder name", wire.account_holder],
    ["Account number or IBAN", wire.account_number, wire.staff],
    ["SWIFT / BIC", wire.swift_bic, true],
    ["Routing number", wire.routing_number, true],
    ["Bank name", wire.bank_name],
    ["Bank address", wire.bank_address],
    ["Account holder address", wire.holder_address],
    ["Intermediary bank", wire.intermediary_bank],
    ["Currency", wire.currency],
  ] as const;

  return (
    <dl
      aria-label="Bank account"
      className={
        wire.staff
          ? "grid max-w-3xl gap-x-4 gap-y-2 text-sm text-gray-12 md:grid-cols-[max-content_minmax(0,1fr)] md:pointer-coarse:gap-y-6"
          : "grid max-w-3xl gap-x-4 gap-y-2 text-sm text-gray-12 md:grid-cols-[max-content_minmax(0,1fr)]"
      }
    >
      {rows.map(([label, value, mono]) =>
        value ? (
          <div
            key={label}
            className="col-span-full grid min-w-0 md:grid-cols-subgrid"
          >
            <dt className="text-gray-11">{label}</dt>
            <dd className="min-w-0">
              {wire.staff ? (
                <CopyValue
                  key={value}
                  label={label}
                  value={value}
                  mono={mono}
                />
              ) : (
                <span
                  className={mono ? "wrap-anywhere font-mono" : "wrap-anywhere"}
                >
                  {value}
                </span>
              )}
            </dd>
          </div>
        ) : null
      )}
      {wire.staff && wire.note && (
        <div className="col-span-full grid min-w-0 md:grid-cols-subgrid">
          <dt className="text-gray-11">Staff note</dt>
          <dd className="wrap-anywhere whitespace-pre-wrap">{wire.note}</dd>
        </div>
      )}
    </dl>
  );
}

interface CopyProps {
  label: string;
  value: string;
  mono?: boolean;
}

// clipboard access can be denied, so only a finished write shows as copied
function CopyValue({ label, value, mono }: CopyProps) {
  const [state, set_state] = useState<"idle" | "pending" | "copied" | "failed">(
    "idle"
  );
  useEffect(() => {
    if (state !== "copied") return;
    const timer = setTimeout(() => set_state("idle"), 2000);
    return () => clearTimeout(timer);
  }, [state]);

  async function copy() {
    set_state("pending");
    try {
      await navigator.clipboard.writeText(value);
      set_state("copied");
    } catch {
      set_state("failed");
    }
  }

  return (
    <>
      <div className="flex items-start gap-2">
        <span
          className={
            mono
              ? "wrap-anywhere whitespace-pre-wrap font-mono"
              : "wrap-anywhere whitespace-pre-wrap"
          }
        >
          {value}
        </span>
        <span className="lead-1lh">
          <BareIconButton
            aria-label={`Copy ${label}`}
            icon={<Copy aria-hidden />}
            size="xs-plus"
            tip={false}
            aria-busy={state === "pending"}
            aria-disabled={state === "pending"}
            is_done={state === "copied"}
            onClick={copy}
          />
        </span>
      </div>
      <span
        role="status"
        className={state === "failed" ? "text-destructive-11" : "sr-only"}
      >
        {state === "copied"
          ? "Copied to clipboard"
          : state === "failed"
            ? "Copy failed. Try again."
            : ""}
      </span>
    </>
  );
}
