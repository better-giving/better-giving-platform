import { Radio, RadioGroup } from "@better-giving/ui";
import { Arrow, Content, Tooltip } from "@better-giving/ui/tooltip";
import { CircleHelp } from "lucide-react";
import { type ReactNode, useId } from "react";
import type { TargetType } from "./types";

const options: { value: TargetType; label: string; tip?: ReactNode }[] = [
  {
    value: "smart",
    label: "Use smart milestones",
    tip: (
      <Tooltip
        tip={
          <Content className="max-w-xs text-center text-xs">
            Smart milestones will dynamically update your goal amount as donors
            contribute, providing a moving target that grows with your success
            <Arrow />
          </Content>
        }
      >
        <CircleHelp className="relative inline icon-sm" />
      </Tooltip>
    ),
  },
  { value: "none", label: "No goal or progress bar" },
  { value: "fixed", label: "Set my own goal" },
];

interface Props {
  value: TargetType;
  onChange: (type: TargetType) => void;
  /** names the group; a caller with its own field label passes that text */
  legend?: ReactNode;
  classes?: string;
}
export function GoalSelector(props: Props) {
  const id = useId();
  return (
    <RadioGroup
      legend={props.legend ?? "Goal"}
      name="target_type"
      classes={props.classes}
    >
      {options.map((o) => (
        <Radio
          key={o.value}
          value={o.value}
          checked={props.value === o.value}
          onChange={() => props.onChange(o.value)}
          // the label also holds the tip's trigger, whose own name would join
          // the radio's
          aria-labelledby={`${id}-${o.value}`}
        >
          <span id={`${id}-${o.value}`}>{o.label}</span>
          {o.tip && <> {o.tip}</>}
        </Radio>
      ))}
    </RadioGroup>
  );
}
