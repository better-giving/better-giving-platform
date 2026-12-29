import {
  type ComponentProps,
  type ReactNode,
  useCallback,
  useId,
  useLayoutEffect,
  useRef,
} from "react";

type Props = Omit<
  ComponentProps<"input">,
  "type" | "className" | "children"
> & {
  /** the words beside the box; they are its accessible name. */
  children: ReactNode;
  /** neither checked nor unchecked: a "select all" over a partial set. the
   *  box shows a bar and reads as mixed; it is the caller's to clear on the
   *  next change. */
  indeterminate?: boolean;
  /** the predicate under the row, lowercase: "required". for a group
   *  refused as a whole, put `check-group` on its fieldset and pass each box
   *  `aria-invalid` and the message's id in `aria-describedby` instead. */
  error?: string;
  /** appended last, on the root. */
  classes?: string;
};

/** a native checkbox in its own label, so the text beside it is its name and
 *  its target: the row is at least 24px tall. space toggles it. */
export function Checkbox({
  children,
  indeterminate = false,
  error,
  classes = "",
  ref,
  "aria-describedby": described_by,
  "aria-invalid": aria_invalid,
  ...props
}: Props) {
  const error_id = useId();
  const input = useRef<HTMLInputElement>(null);
  // indeterminate is a property, never an attribute: only script sets it. no
  // deps: a press clears it behind react's back, so every commit sets it again
  useLayoutEffect(() => {
    if (input.current) input.current.indeterminate = indeterminate;
  });
  // stable while the caller's ref is, so a re-render does not detach it
  const attach = useCallback(
    (el: HTMLInputElement) => {
      input.current = el;
      if (typeof ref === "function") {
        const cleanup = ref(el);
        return () => {
          if (typeof cleanup === "function") cleanup();
          else ref(null);
        };
      }
      if (ref) ref.current = el;
      return () => {
        if (ref) ref.current = null;
      };
    },
    [ref]
  );
  return (
    <div className={classes}>
      <label className="grid min-block-[var(--ds-hit-target,--spacing(6))] cursor-pointer grid-cols-[auto_1fr] items-center-safe gap-x-3 text-sm has-[:disabled,[aria-disabled=true]]:cursor-not-allowed has-[:disabled,[aria-disabled=true]]:text-gray-11">
        <input
          {...props}
          ref={attach}
          type="checkbox"
          className="checkbox"
          aria-invalid={aria_invalid ?? (error ? true : undefined)}
          aria-describedby={
            [described_by, error ? error_id : undefined]
              .filter(Boolean)
              .join(" ") || undefined
          }
        />
        <span>{children}</span>
      </label>
      {error && (
        <p id={error_id} className="field-err mbs-1">
          {error}
        </p>
      )}
    </div>
  );
}
