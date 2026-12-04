import { Radio, RadioGroup } from "@better-giving/ui";

export const Default = () => (
  <RadioGroup classes="w-80" legend="Fundraiser goal" name="goal">
    <Radio value="smart" defaultChecked>
      Use smart milestones
    </Radio>
    <Radio value="none">No goal or progress bar</Radio>
    <Radio value="fixed">Set my own goal</Radio>
  </RadioGroup>
);

export const DisabledOption = () => (
  <RadioGroup classes="w-80" legend="Payout schedule" name="schedule">
    <Radio value="monthly" defaultChecked>
      Monthly
    </Radio>
    <Radio value="quarterly">Quarterly</Radio>
    <Radio value="weekly" disabled>
      Weekly (available after 90 days)
    </Radio>
  </RadioGroup>
);

export const WithError = () => (
  <RadioGroup
    classes="w-80"
    legend="How should we send your receipt?"
    name="receipt"
    error="required"
  >
    <Radio value="email">Email</Radio>
    <Radio value="post">Postal mail</Radio>
  </RadioGroup>
);
