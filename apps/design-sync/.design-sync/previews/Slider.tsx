import { Slider } from "@better-giving/ui";
import { useState } from "react";

export const Default = () => {
  const [value, set] = useState(0.029);
  return (
    <Slider
      classes="w-96"
      label="Processing fee"
      value={value}
      min={0}
      max={0.1}
      step={0.001}
      on_change={set}
      format={(v) => `${(v * 100).toFixed(1)}%`}
      show_readout
      show_ends
    />
  );
};

export const Range = () => {
  const [value, set] = useState<[number, number]>([3, 5]);
  return (
    <Slider
      classes="w-96"
      label="Gift size"
      hint="The smallest and largest single gift to include."
      stops={["$1", "$5", "$10", "$25", "$100", "$500", "$1,000", "$10,000"]}
      value={value}
      on_change={set}
      thumb_labels={["Smallest gift", "Largest gift"]}
      show_readout
      show_ends
    />
  );
};

export const Disabled = () => (
  <Slider
    classes="w-96"
    label="Projection years"
    value={10}
    min={5}
    max={20}
    step={5}
    on_change={() => {}}
    disabled
  />
);
