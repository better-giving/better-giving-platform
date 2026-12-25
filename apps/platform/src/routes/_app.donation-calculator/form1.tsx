import { MaskedInput } from "@better-giving/ui";
import { dollar } from "@better-giving/ui/masks";
import { Arrow, Content, Tooltip } from "@better-giving/ui/tooltip";
import { CircleHelpIcon } from "lucide-react";
import { useId } from "react";
import { methods, methodsArr, type OgInput } from "#/types/donation-calculator";
import { PctSlider } from "./pct-slider";

interface Props {
  classes?: string;
  state: OgInput;
  setState: (x: OgInput) => void;
}

export function Form1({ classes = "", state, setState }: Props) {
  const covered_id = useId();
  const covered_sub_id = `${covered_id}sub`;
  return (
    <form className={`${classes} p-6 @container`}>
      <h2 className="text-lg sm:text-xl mb-4">
        How Do You Manage Online Donations Today?
      </h2>

      <MaskedInput
        id="annual-online-donations"
        inputMode="decimal"
        mask={dollar}
        value={dollar.mask(state.amnt)}
        onChange={(x) => setState({ ...state, amnt: +dollar.unmask(x) })}
        label="Annual Online Donations"
        placeholder="$"
        classes={{
          label: "label",
          input: "field-input",
          container: "mb-4",
        }}
        sub="Total amount received through online platforms"
      />

      <PctSlider
        range={[0, 0.1]}
        label="Average Processing Fees"
        classes="mt-8"
        value={+state.processingFeeRate}
        onChange={(x) => setState({ ...state, processingFeeRate: x })}
        tooltip="Processing fees are charges imposed by third-party payment processors (like banks and credit card companies) for handling online transactions."
      />
      <PctSlider
        range={[0, 0.1]}
        label="Donation Platform Fees"
        classes="mt-8"
        value={+state.platformFeeRate}
        onChange={(x) => setState({ ...state, platformFeeRate: x })}
        tooltip="Platform fees are additional charges imposed by donation platform providers, separate from payment processing fees. These may include per-transaction fees or percentage-based platform fees."
      />

      <MaskedInput
        id="annual-platform-subscription-cost"
        inputMode="decimal"
        mask={dollar}
        value={dollar.mask(state.subsCost)}
        onChange={(x) => setState({ ...state, subsCost: +dollar.unmask(x) })}
        label="Annual Platform Subscription Cost"
        placeholder="$"
        classes={{
          label: "label",
          input: "field-input",
          container: "mt-6",
        }}
      />

      <div className="mt-6">
        <div className="flex items-center gap-2">
          <input
            id={covered_id}
            aria-describedby={covered_sub_id}
            checked={state.processingFeeCovered}
            onChange={(e) => {
              setState({
                ...state,
                processingFeeCovered: e.target.checked,
              });
            }}
            type="checkbox"
            className="checkbox"
          />
          <label htmlFor={covered_id} className="label text-sm">
            Donors can cover processing fees
          </label>
        </div>
        <p id={covered_sub_id} className="text-gray-11 mt-1 text-sm">
          Better Giving enables donors to cover fees, and our data shows 80% opt
          to do so.
        </p>
      </div>

      <p className="mt-6 label ">
        Donation types currently accepted
        <Tooltip
          tip={
            <Content className="max-w-xs text-center text-xs">
              Based on industry data, each payment type represents a portion of
              potential donations: Credit Card (63%), Bank/ACH (10%), Digital
              Wallets (7%), DAF (12%), Stocks (6%), Crypto (2%). Better Giving
              enables all these payment methods.
              <Arrow />
            </Content>
          }
        >
          <CircleHelpIcon className="relative inline bottom-px ml-1 icon-sm" />
        </Tooltip>
      </p>
      <div className="grid gap-y-1 mt-2 @md:grid-cols-2 @lg:grid-cols-3">
        {methodsArr.map((m) => {
          return (
            <label key={m} className="flex items-center gap-2">
              <input
                type="checkbox"
                className="checkbox"
                checked={state.donMethods.includes(m)}
                onChange={(x) => {
                  if (x.target.checked) {
                    setState({
                      ...state,
                      donMethods: [...state.donMethods, m],
                    });
                  } else if (state.donMethods.length === 1) {
                    // do nothing, at least 1 method must be selected
                  } else {
                    setState({
                      ...state,
                      donMethods: state.donMethods.filter((d) => d !== m),
                    });
                  }
                }}
              />
              <span className="text-sm">{methods[m]}</span>
            </label>
          );
        })}
      </div>
    </form>
  );
}
