import { Switch, SwitchThumb } from "@ui-sdk/react/switch";
import { useId } from "react";

interface Props {
  classes?: string;
  checked: boolean;
  checked_changed: (checked: boolean) => void;
}

export function CpfToggle({ classes = "", checked, checked_changed }: Props) {
  const id = useId();
  return (
    <label
      htmlFor={id}
      className={`${classes} gap-x-1 flex items-center text-sm justify-self-start`}
    >
      <Switch
        id={id}
        checked={checked}
        onCheckedChange={checked_changed}
        className="group text-xs flex items-center h-lh w-8 rounded-full bg-gray-3 inset-ring inset-ring-gray-7 p-1 transition-colors data-checked:bg-form-primary data-checked:inset-ring-form-primary focus-visible:outline-2 focus-visible:outline-ring focus-visible:outline-offset-2 data-disabled:opacity-50"
      >
        <SwitchThumb className="pointer-events-none inline-block h-[0.8lh] aspect-square -translate-x-0.5 rounded-full bg-surface transition-transform group-data-checked:translate-x-3.5" />
      </Switch>
      <span className="whitespace-nowrap font-medium">
        Cover 3rd party processing fees
      </span>
    </label>
  );
}
