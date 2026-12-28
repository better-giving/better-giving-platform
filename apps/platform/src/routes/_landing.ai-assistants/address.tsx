import { Button } from "@better-giving/ui";
import { Copy } from "lucide-react";
import { useEffect, useRef, useState } from "react";
import { CONNECTOR_URL } from "#/routes/agents/connector";

const DONE_MS = 2000;

// where a narrow box may break the address
const cut = CONNECTOR_URL.indexOf("better.giving");

export function Address() {
  const [copied, set_copied] = useState(false);
  const address = useRef<HTMLElement>(null);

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
      // no clipboard here: selected, the address is one key press from copied
      if (address.current) {
        window.getSelection()?.selectAllChildren(address.current);
      }
    }
  };

  return (
    <div className="mt-3 grid grid-cols-[minmax(0,1fr)] gap-3 rounded border border-gray-7 bg-surface p-3.5 md:flex md:w-fit md:items-center md:gap-4 md:p-2 md:ps-4">
      <code
        ref={address}
        className="text-base/6 wrap-anywhere select-all max-[359px]:text-sm/6"
      >
        {CONNECTOR_URL.slice(0, cut)}
        <wbr />
        {CONNECTOR_URL.slice(cut)}
      </code>
      <Button
        type="button"
        variant="secondary"
        is_done={copied}
        onClick={copy}
        classes="min-h-12 whitespace-normal [--btn-icon:--spacing(3.5)] md:min-h-11 md:min-w-41.25"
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
