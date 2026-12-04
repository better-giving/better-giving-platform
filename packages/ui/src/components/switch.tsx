import { type ComponentProps, type ReactNode, useId } from "react";

type Size = "md" | "sm";

type Props = Omit<
  ComponentProps<"input">,
  // aria-label and aria-labelledby: the words are the name, and a second one
  // would be overwritten or outranked
  | "type"
  | "role"
  | "size"
  | "className"
  | "children"
  | "aria-label"
  | "aria-labelledby"
> & {
  /** the words before the switch; they are its accessible name. */
  children: ReactNode;
  /** a sentence under the words, read as the switch's description. */
  hint?: ReactNode;
  /** md: 44x24 on a form row at least 50px tall, its own height and not
   *  the field's. sm: 36x20 on a compact list row. */
  size?: Size;
  /** appended last, on the root. */
  classes?: string;
};

const ROW: Record<Size, string> = {
  md: "min-block-[calc(var(--spacing)*12+2px)] items-start py-3",
  sm: "min-block-[var(--ds-hit-target,--spacing(6))] items-center-safe py-1.5",
};

/** a native checkbox with role=switch, at the end of its own label, so the
 *  words and the hint are its target. space toggles it, and it posts with its
 *  form like any checkbox. the name is the words alone: the hint sits in the
 *  same label, so the input is labelled by the words' id and described by the
 *  hint's. */
export function Switch({
  children,
  hint,
  size = "md",
  classes = "",
  "aria-describedby": described_by,
  ...props
}: Props) {
  const label_id = useId();
  const hint_id = useId();
  return (
    <label
      className={`grid cursor-pointer grid-cols-[1fr_auto] gap-4 has-disabled:cursor-not-allowed has-disabled:text-gray-11 ${ROW[size]} ${classes}`}
    >
      <span className="flex flex-col gap-0.5">
        <span id={label_id} className="text-sm font-medium">
          {children}
        </span>
        {hint && (
          <span id={hint_id} className="text-xs text-gray-11">
            {hint}
          </span>
        )}
      </span>
      <input
        {...props}
        type="checkbox"
        // biome-ignore lint/a11y/useAriaPropsForRole: the checked state is native; ARIA in HTML forbids aria-checked on a checkbox
        role="switch"
        className={size === "sm" ? "switch switch-sm" : "switch"}
        aria-labelledby={label_id}
        aria-describedby={
          [described_by, hint ? hint_id : undefined]
            .filter(Boolean)
            .join(" ") || undefined
        }
      />
    </label>
  );
}
