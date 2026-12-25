import {
  Slider,
  SliderControl,
  SliderIndicator,
  SliderThumb,
  SliderTrack,
} from "@ui-sdk/react/slider";
import { HandCoins, PiggyBank, Sprout } from "lucide-react";
import type { ReactNode } from "react";
import type { IAllocation } from "@/donations";

interface Props {
  disabled?: boolean;
  /** cash, liq, lock */
  value: IAllocation;
  onChange: (value: IAllocation) => void;
  classes?: string;
}

export type Boundary = [number, number];

const toBoundary = (val: IAllocation): Boundary => {
  return [val.cash, 100 - val.lock];
};

const toAlloc = ([b1, b2]: Boundary): IAllocation => {
  return {
    cash: b1,
    liq: b2 - b1,
    lock: 100 - b2,
  };
};

/** focus is on the range input inside the thumb, so the ring reads that */
const thumb =
  "size-5 rounded-full shadow-track-fill has-focus-visible:outline-2 has-focus-visible:outline-offset-2 has-focus-visible:outline-ring";

export function AllocationSlider({
  disabled = false,
  value,
  onChange,
  classes = "",
}: Props) {
  const boundary = toBoundary(value);

  return (
    <div
      className={`${classes} grid gap-y-4 border border-hairline p-4 rounded`}
    >
      {/** percentages */}
      <div className="grid grid-cols-[auto_auto_1fr_auto] gap-y-2">
        <Row
          title="Grant"
          icon={<HandCoins className="text-gray-11 icon-xl" />}
          pct={value.cash}
        />
        <Row
          title="Savings"
          icon={<PiggyBank width={20} className="text-warning" />}
          pct={value.liq}
        />
        <Row
          title="Investment"
          icon={<Sprout className="text-success icon-xl" />}
          pct={value.lock}
        />
      </div>

      {/** slider */}
      <Slider
        value={boundary}
        onValueChange={(v) => onChange(toAlloc(v as Boundary))}
        disabled={disabled}
        thumbAlignment="edge"
        aria-label="Allocation"
        className="mt-2 select-none"
      >
        <SliderControl className="flex min-h-5 w-full items-center">
          <SliderTrack
            style={
              disabled
                ? undefined
                : {
                    backgroundImage: `linear-gradient(to right, var(--gray-4) 0%, var(--gray-4) ${boundary[0]}%, var(--success) ${boundary[0]}%, var(--success) 100%)`,
                  }
            }
            className="inset-shadow-track bg-gray-4 data-disabled:bg-gray-3 grow rounded-full h-2"
          >
            <SliderIndicator className="bg-warning data-disabled:bg-gray-3 rounded-full h-full" />
            <SliderThumb
              index={0}
              aria-label="Split between Grant and Savings"
              className={`${thumb} bg-gray-11`}
            />
            <SliderThumb
              index={1}
              aria-label="Split between Savings and Investment"
              className={`${thumb} bg-surface border-2 border-gray-11 data-disabled:bg-gray-11`}
            />
          </SliderTrack>
        </SliderControl>
      </Slider>
    </div>
  );
}

interface IRow {
  title: string;
  icon: ReactNode;
  pct: number;
}

function Row(props: IRow) {
  return (
    <div className="grid grid-cols-subgrid col-span-full items-center gap-x-1">
      {props.icon}
      <p className="text-sm ml-2">{props.title}</p>
      <p className="text-right mr-2">{props.pct}%</p>
    </div>
  );
}
