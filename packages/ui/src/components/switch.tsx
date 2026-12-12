import { type ComponentProps, type ReactNode, useId } from "react";

type Size = "md" | "sm" | "xs";
type Layout = "end" | "inline";

type Common = Omit<
  ComponentProps<"input">,
  // aria-label and aria-labelledby: on a switch with words the words are the
  // name, and a second one would be overwritten or outranked
  | "type"
  | "role"
  | "size"
  | "className"
  | "children"
  | "aria-label"
  | "aria-labelledby"
> & {
  /** appended last, on the root. */
  classes?: string;
};

type Labelled = Common & {
  /** the words beside the switch; they are its accessible name. a switch with
   *  words beside it is always the extra-small track, 26x14, never taller than
   *  the 14px words, so it takes no `size`. */
  children: Exclude<ReactNode, null | undefined | boolean>;
  /** a sentence under the words, read as the switch's description. */
  hint?: ReactNode;
  /** end: the words, then the switch at the far end of the row. inline: the
   *  switch right after the words on one line, the hint under both. */
  layout?: Layout;
  size?: never;
};

type Bare = Common & {
  /** the switch alone, named by `aria-label` or `aria-labelledby`, for a
   *  place with no visible words beside it, as in a table cell. md: 44x24.
   *  sm: 36x20. xs: 26x14, with a hit area of the minimum target. */
  size?: Size;
  children?: never;
  hint?: never;
  layout?: never;
} & (
    | { "aria-label": string; "aria-labelledby"?: never }
    | { "aria-labelledby": string; "aria-label"?: never }
  );

type Props = Labelled | Bare;

// the row of a labelled end layout: at least 24px, 44px under a coarse pointer
// (`--ds-hit-target`, with the same fallback as `switch-xs`), the switch on the
// words' first 20px line. under a coarse pointer the top padding is 12px, so
// the 44px hit area, centred 22px down, never reaches into the next row
const ROW =
  "grid-cols-[1fr_auto] items-start gap-4 min-block-[var(--ds-hit-target,--spacing(6))] pbs-1.5 pbe-1.5 pointer-coarse:min-block-[var(--ds-hit-target,--spacing(11))] pointer-coarse:pbs-3 [&>input]:[margin-block:calc((var(--spacing)*5-var(--switch-h))/2)]";

// the switch is centred on the words' first 20px line and the hint spans all
// three columns, the empty third taking what a long hint adds so the words'
// column never widens; the row is as wide as its content (the switch plus the
// third column's 8px gap, or a wider hint), and all of it is the label, so a
// long hint puts the line past the switch inside it; 12px above and 2px below
// hold the 24px hit area, which reaches 2px past the 20px line; no minimum
// height but the coarse-pointer one below. under a coarse pointer the row is
// at least 44px, so it is a 44px target and holds the 44px hit area, centred
// 22px down (12px padding, half the 20px line), so the box never reaches into
// the next row. the fallback serves a `variables` copy older than 1.3.0
const INLINE =
  "inline-fit grid-cols-[auto_auto_1fr] items-start gap-x-2 gap-y-0.5 pbs-3 pbe-0.5 pointer-coarse:min-block-[var(--ds-hit-target,--spacing(11))] [&>input]:[margin-block:calc((var(--spacing)*5-var(--switch-h))/2)]";

const TRACK: Record<Size, string> = {
  md: "switch",
  sm: "switch switch-sm",
  xs: "switch switch-xs",
};

/** a native checkbox with role=switch. with words it sits in its own label, so
 *  the words and the hint are its target, always as the extra-small track:
 *  a switch with words beside it is never taller than them. without words it is
 *  the bare input at any `size`, named by `aria-label` or `aria-labelledby`.
 *  space toggles it, and it posts with its form like any checkbox. the name of
 *  a labelled one is the words alone: the hint sits in the same label, so the
 *  input is labelled by the words' id and described by the hint's. */
export function Switch(props: Props) {
  if (props.children == null || typeof props.children === "boolean")
    return <BareSwitch {...(props as Bare)} />;
  return <LabelledSwitch {...(props as Labelled)} />;
}

// children, hint and layout are never on the input: a script that passes them
// to a bare switch gets the bare input alone
function BareSwitch({
  size = "md",
  classes = "",
  children: _children,
  hint: _hint,
  layout: _layout,
  ...props
}: Bare) {
  return (
    <input
      {...props}
      type="checkbox"
      // oxlint-disable-next-line jsx-a11y/role-has-required-aria-props -- the checked state is native; ARIA in HTML forbids aria-checked on a checkbox
      role="switch"
      className={`${TRACK[size]} ${classes}`}
    />
  );
}

function LabelledSwitch({
  children,
  hint,
  layout = "end",
  classes = "",
  // a script that passes a size gets the extra-small track and no stray
  // attribute on the input
  size: _size,
  "aria-describedby": described_by,
  ...props
}: Labelled) {
  const label_id = useId();
  const hint_id = useId();
  const inline = layout === "inline";
  const words = (
    <span id={label_id} className="text-sm font-medium">
      {children}
    </span>
  );
  const note = hint && (
    <span
      id={hint_id}
      className={`text-xs text-gray-11 ${inline ? "col-span-full" : ""}`}
    >
      {hint}
    </span>
  );
  // busy only while enabled, so a disabled switch keeps the not-allowed cursor
  const row = `grid cursor-pointer has-[[aria-busy=true]:enabled]:cursor-progress has-disabled:cursor-not-allowed has-disabled:text-gray-11 ${inline ? INLINE : ROW} ${classes}`;
  return (
    <label className={row}>
      {inline ? (
        words
      ) : (
        <span className="flex flex-col gap-0.5">
          {words}
          {note}
        </span>
      )}
      <input
        {...props}
        type="checkbox"
        // oxlint-disable-next-line jsx-a11y/role-has-required-aria-props -- the checked state is native; ARIA in HTML forbids aria-checked on a checkbox
        role="switch"
        className={TRACK.xs}
        aria-labelledby={label_id}
        aria-describedby={
          [described_by, hint ? hint_id : undefined]
            .filter(Boolean)
            .join(" ") || undefined
        }
      />
      {inline && note}
    </label>
  );
}
