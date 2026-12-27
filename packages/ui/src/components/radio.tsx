import {
  type ComponentProps,
  createContext,
  type ReactNode,
  useContext,
  useEffect,
  useId,
  useState,
} from "react";

type Group = { name: string; invalid: boolean };
const GroupContext = createContext<Group | null>(null);

type GroupProps = Omit<ComponentProps<"fieldset">, "className"> & {
  /** the question the group asks, drawn as its legend. */
  legend: ReactNode;
  /** the name every radio in the group submits under. */
  name: string;
  /** the predicate, lowercase: "required". the group is refused as a whole, so
   *  it is said once, under the legend, in red words, and no radio turns red. */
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
  onChange,
  ...props
}: GroupProps) {
  const error_id = useId();
  // an error that clears as a radio is picked leaves its height until the form
  // is sent. sooner, the radios would jump up under the pointer, and a press on
  // the send button would miss it
  const [held, set_held] = useState<{
    line: string;
    form: HTMLFormElement | null;
  } | null>(null);
  const line = error || held?.line;
  useEffect(() => {
    const form = held?.form;
    if (!form) return;
    const release = () => set_held(null);
    form.addEventListener("submit", release);
    return () => form.removeEventListener("submit", release);
  }, [held]);
  return (
    <fieldset
      {...props}
      onChange={(event) => {
        if (error) set_held({ line: error, form: event.currentTarget.form });
        onChange?.(event);
      }}
      aria-describedby={
        [described_by, error ? error_id : undefined]
          .filter(Boolean)
          .join(" ") || undefined
      }
      className={`check-group m-0 min-inline-0 border-0 p-0 ${classes}`}
    >
      <legend className={`label p-0 ${line ? "mbe-1" : "mbe-2"}`}>
        {legend}
      </legend>
      {line && (
        <p
          id={error_id}
          className={`field-err mbe-2 ${error ? "" : "invisible"}`}
        >
          {line}
        </p>
      )}
      <GroupContext value={{ name, invalid: !!error }}>{children}</GroupContext>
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
 *  `RadioGroup` it takes the group's name, and `aria-invalid` when the group is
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
