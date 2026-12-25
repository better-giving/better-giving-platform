import { Field, FieldControl, FieldLabel } from "@ui-sdk/react/field";
import type { InputHTMLAttributes, ReactNode } from "react";

interface Props {
  classes?: string;
  input: ReactNode;
  label: string;
  error?: string;
  required?: boolean;
}

/** floating-label field. the label sits inside the control and rises on focus
    or once the input has content.

    use it for a GROUP of adjacent fields whose labels would otherwise stack
    into a column of repeated small text — first name / last name, street /
    city / zip. everywhere else the default is the top-label `Field` in
    `./field`. the two languages are both the system; the group is what picks
    between them. */
export function FloatingField({
  classes = "",
  input,
  error,
  label,
  required,
}: Props) {
  return (
    <Field invalid={!!error} className={`${classes} group/field relative`}>
      {input}
      <FieldLabel
        // here, not as a prop: the part writes `data-required` itself, from a
        // `required` this field never gives it
        render={(part) => (
          <label {...part} htmlFor={part.htmlFor} data-required={required} />
        )}
        className="label-floating"
      >
        {label}{" "}
        {error && (
          <span
            data-error
            className="text-destructive-subtle-fg mt-0.5 text-right text-xs font-normal"
          >
            {error}
          </span>
        )}
      </FieldLabel>
    </Field>
  );
}

interface IFloatingInput extends Omit<
  InputHTMLAttributes<HTMLInputElement>,
  "placeholder"
> {
  ref?: React.Ref<HTMLInputElement>;
}

/** the input half of the pair. placeholder is forced empty — the floating
    label recipe keys off `:placeholder-shown` to decide whether the label is
    resting or raised, so a real placeholder would pin it up permanently.
    `px-4`, not `.field-input`'s 10px: the resting label sits 16px in
    (`.label-floating`, styles/components.css), and the caret starts under it. */
export function FloatingInput({
  className = "",
  ref,
  ...props
}: IFloatingInput) {
  return (
    <FieldControl
      {...props}
      placeholder=""
      className={`${className} peer w-full py-2.5 text-sm rounded border border-input hover:border-input-hover bg-surface px-4 transition-colors outline-ring data-invalid:border-destructive`}
      ref={ref}
    />
  );
}
