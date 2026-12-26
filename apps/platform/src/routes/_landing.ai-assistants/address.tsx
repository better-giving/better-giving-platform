import { Button } from "@better-giving/ui";
import { Copy } from "lucide-react";
import { useEffect, useState } from "react";
import { CONNECTOR_URL } from "#/routes/agents/connector";

const DONE_MS = 2000;

// where a narrow box may break the address
const cut = CONNECTOR_URL.indexOf("better.giving");

interface IAddress {
  /** secondary where the step already has a primary action */
  variant: "primary" | "secondary";
}

export function Address({ variant }: IAddress) {
  const [copied, set_copied] = useState(false);

  useEffect(() => {
    if (!copied) return;
    const timer = setTimeout(() => set_copied(false), DONE_MS);
    return () => clearTimeout(timer);
  }, [copied]);

  const copy = async () => {
    try {
      await navigator.clipboard.writeText(CONNECTOR_URL);
      set_copied(true);
    } catch {
      // no clipboard here: the address beside the button selects in one tap
    }
  };

  return (
    <div className="mt-3 grid gap-3.5 rounded bg-band p-4 sm:grid-cols-[minmax(0,1fr)_auto] sm:items-center sm:p-2 sm:ps-4">
      <code className="font-mono text-base wrap-anywhere select-all max-[359px]:text-sm">
        {CONNECTOR_URL.slice(0, cut)}
        <wbr />
        {CONNECTOR_URL.slice(cut)}
      </code>
      <Button
        type="button"
        variant={variant}
        is_done={copied}
        onClick={copy}
        classes="min-h-11 [--btn-icon:--spacing(3.5)] sm:min-w-44"
      >
        {copied ? (
          "Copied"
        ) : (
          <>
            <Copy />
            Copy address
          </>
        )}
      </Button>
      <span role="status" className="sr-only">
        {copied ? "Copied to clipboard" : ""}
      </span>
    </div>
  );
}
