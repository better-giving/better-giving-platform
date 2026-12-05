import { Switch } from "@better-giving/ui";
import { useState } from "react";

export const On = () => {
  const [on, set] = useState(true);
  return (
    <Switch
      classes="w-96"
      checked={on}
      onChange={(e) => set(e.target.checked)}
      hint="First names appear under the campaign."
    >
      Show the supporter list
    </Switch>
  );
};

export const Off = () => {
  const [on, set] = useState(false);
  return (
    <Switch classes="w-96" checked={on} onChange={(e) => set(e.target.checked)}>
      Set custom allocation
    </Switch>
  );
};

export const Small = () => (
  <div className="flex w-80 flex-col divide-y divide-hairline">
    <Switch size="sm" name="alert_donation" defaultChecked>
      Gift alerts
    </Switch>
    <Switch size="sm" name="alert_banking">
      Payout alerts
    </Switch>
  </div>
);

export const Disabled = () => (
  <div className="flex w-96 flex-col">
    <Switch disabled>Let donors cover processing fees</Switch>
    <Switch disabled defaultChecked>
      Show the supporter list
    </Switch>
  </div>
);
