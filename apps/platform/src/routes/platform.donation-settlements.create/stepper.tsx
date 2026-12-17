import { CheckIcon, ChevronRightIcon } from "lucide-react";
import type { TBankStep } from "./types";

type TStepperActive = TBankStep | "confirm";

interface IBankStepperProps {
  active: TStepperActive;
  on_select?: (step: TBankStep) => void;
}

const ORDER: { id: TStepperActive; label: string }[] = [
  { id: "bank", label: "Bank transfer" },
  { id: "donor", label: "Donor & receipt" },
  { id: "confirm", label: "Confirm" },
];

/**
 * single-line 3-step indicator for offline ACH and wire settlements.
 * completed steps are clickable buttons so finance can jump back without losing entries.
 */
export function BankStepper({ active, on_select }: IBankStepperProps) {
  const active_idx = ORDER.findIndex((s) => s.id === active);

  return (
    <nav
      aria-label="Settlement steps"
      className="flex items-center gap-1.5 sm:gap-2 border-b border-hairline"
    >
      {ORDER.map((step, idx) => {
        const is_done = idx < active_idx;
        const is_current = idx === active_idx;
        return (
          <div
            key={step.id}
            className="inline-flex items-center gap-1.5 sm:gap-2"
          >
            {idx > 0 && (
              <ChevronRightIcon
                aria-hidden
                className="icon-xs text-gray-11 mb-2.5"
              />
            )}
            {is_done && on_select && step.id !== "confirm" ? (
              <button
                type="button"
                onClick={() => on_select(step.id as TBankStep)}
                className="inline-flex items-center gap-1 sm:gap-1.5 px-0.5 pb-2.5 -mb-px text-xs font-medium text-accent-11 border-b-2 border-transparent whitespace-nowrap cursor-pointer rounded focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-ring"
              >
                <CheckIcon aria-hidden className="icon-xs text-success" />
                {step.label}
              </button>
            ) : (
              <span
                aria-current={is_current ? "step" : undefined}
                className={`inline-flex items-center gap-1 sm:gap-1.5 px-0.5 pb-2.5 -mb-px text-xs whitespace-nowrap border-b-2 ${
                  is_current
                    ? "font-bold text-gray-12 border-primary"
                    : "font-normal text-gray-11 border-transparent"
                }`}
              >
                {step.label}
              </span>
            )}
          </div>
        );
      })}
    </nav>
  );
}
