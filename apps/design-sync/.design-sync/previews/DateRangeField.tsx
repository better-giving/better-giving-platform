import { DateRangeField } from "@better-giving/ui";
import { useState } from "react";

// max_today defaults to true, so both ends must sit on or before the current
// date to render without the invalid edge.
export const Filled = () => {
  const [range, set] = useState({ start: "2024-03-01", end: "2024-05-10" });
  return (
    <DateRangeField
      label="Application date"
      start={range.start}
      end={range.end}
      on_change={(start, end) => set({ start, end })}
    />
  );
};

export const Empty = () => {
  const [range, set] = useState({ start: "", end: "" });
  return (
    <DateRangeField
      label="Application date"
      start={range.start}
      end={range.end}
      on_change={(start, end) => set({ start, end })}
    />
  );
};

export const StartOnly = () => (
  <DateRangeField
    label="Payouts settled between"
    start="2024-01-01"
    end=""
    on_change={() => {}}
  />
);

export const WithError = () => (
  <DateRangeField
    label="Application date"
    start="2024-03-01"
    end=""
    on_change={() => {}}
    error="Choose an end date"
  />
);
