import {
  type ComponentProps,
  createContext,
  type ReactNode,
  useContext,
  useId,
} from "react";

type Group = { name: string; invalid: boolean };
const GroupContext = createContext<Group | null>(null);

type GroupProps = Omit<ComponentProps<"fieldset">, "className"> & {
  /** the question the group asks, drawn as its legend. */
  legend: ReactNode;
  /** the name every radio in the group submits under. */
  name: string;
  /** the predicate under the group, lowercase: "required". the group is
   *  refused as a whole, so it is said once, here. */
  error?: string;
  /** appended last, on the fieldset. */
  classes?: string;
};

/** a fieldset of native radios sharing one name: one tab stop for the group,
 *  on the checked radio or the first, and the arrow keys move and check. */
export function RadioGroup({
  legend,
  name,
  error,
  classes = "",
  children,
  "aria-describedby": described_by,
  ...props
}: GroupProps) {
  const error_id = useId();
  return (
    <fieldset
      {...props}
      aria-describedby={
        [described_by, error ? error_id : undefined]
          .filter(Boolean)
          .join(" ") || undefined
      }
      className={`m-0 min-inline-0 border-0 p-0 ${classes}`}
    >
      <legend className="label mbe-2 p-0">{legend}</legend>
      <GroupContext value={{ name, invalid: !!error }}>{children}</GroupContext>
      {error && (
        <p id={error_id} className="mbs-1 text-xs text-destructive-subtle-fg">
          {error}
        </p>
      )}
    </fieldset>
  );
}

type Props = Omit<
  ComponentProps<"input">,
  "type" | "className" | "children"
> & {
  /** the words beside the circle; they are its accessible name. */
  children: ReactNode;
  /** appended last, on the label. */
  classes?: string;
};

/** a native radio in its own label, on a row at least 24px tall. inside a
 *  `RadioGroup` it takes the group's name, and its edge when the group is
 *  refused. */
export function Radio({ children, classes = "", ...props }: Props) {
  const group = useContext(GroupContext);
  return (
    <label
      className={`radio min-block-[var(--ds-hit-target,--spacing(6))] cursor-pointer text-sm has-disabled:cursor-not-allowed has-disabled:text-gray-11 ${classes}`}
    >
      <input
        name={group?.name}
        aria-invalid={group?.invalid || undefined}
        {...props}
        type="radio"
      />
      <span>{children}</span>
    </label>
  );
}
