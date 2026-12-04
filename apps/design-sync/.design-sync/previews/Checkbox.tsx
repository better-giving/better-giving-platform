import { Checkbox } from "@better-giving/ui";

export const Basic = () => (
  <Checkbox name="fund_opt_in" classes="font-medium">
    Include this fundraiser in the Better Giving index
  </Checkbox>
);

export const Checked = () => (
  <Checkbox name="hide_bg_tip" defaultChecked classes="font-medium">
    Opt out of the support contribution model
  </Checkbox>
);

export const Indeterminate = () => (
  <Checkbox name="all_gifts" indeterminate>
    All gifts
  </Checkbox>
);

export const WithError = () => (
  <Checkbox name="terms" error="required">
    I confirm Rainforest Trust is a registered 501(c)(3)
  </Checkbox>
);

export const Disabled = () => (
  <Checkbox name="tribute_notif" disabled defaultChecked>
    Notify someone about this tribute
  </Checkbox>
);

export const AlertPreferences = () => (
  <div className="flex flex-col gap-4">
    <Checkbox name="alert_donation" defaultChecked>
      Email me when a donation arrives
    </Checkbox>
    <Checkbox name="alert_banking">Email me when a payout is sent</Checkbox>
  </div>
);
