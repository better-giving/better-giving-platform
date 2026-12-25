import { Tooltip, TooltipContent } from "@better-giving/ui";
import { useEffect, useRef } from "react";

// Tooltip owns its `open` state internally (no `open` prop), so a static
// preview has to trigger it: the trigger opens on click, and the harness
// screenshots after mount. the tip has to be a `TooltipContent`: that is the
// part that floats, and anything else is drawn in the page, always.
function useAutoOpen() {
  const box = useRef<HTMLDivElement>(null);
  useEffect(() => {
    const t = box.current?.querySelector<HTMLElement>(
      '[data-slot="tooltip-trigger"]'
    );
    t?.click();
  }, []);
  return box;
}

export const Open = () => {
  const box = useAutoOpen();
  return (
    <div ref={box} className="pt-2 pb-24">
      <Tooltip
        tip={
          <TooltipContent className="text-sm">
            Verified nonprofit
          </TooltipContent>
        }
      >
        <button type="button" className="btn btn-secondary">
          Rainforest Trust
        </button>
      </Tooltip>
    </div>
  );
};

export const LongTip = () => {
  const box = useAutoOpen();
  return (
    <div ref={box} className="pt-2 pb-32">
      <Tooltip
        tip={
          <TooltipContent className="text-sm max-w-xs">
            Savings earn variable interest. Better Giving is not a bank.
          </TooltipContent>
        }
      >
        <button type="button" className="btn btn-secondary">
          Savings balance
        </button>
      </Tooltip>
    </div>
  );
};

export const OnFigure = () => {
  const box = useAutoOpen();
  return (
    <div ref={box} className="pt-2 pb-28">
      <div className="rounded-card bg-card p-4 w-72">
        <h4 className="font-medium">Payouts</h4>
        <p className="text-lg font-medium mt-2">$1,200.00</p>
        <div className="mt-3 flex items-center">
          <Tooltip
            tip={
              <TooltipContent className="text-sm max-w-xs">
                Settled transfers to your bank account, net of processing fees.
              </TooltipContent>
            }
          >
            <button type="button" className="text-gray-11 text-sm underline">
              How is this calculated?
            </button>
          </Tooltip>
        </div>
      </div>
    </div>
  );
};
