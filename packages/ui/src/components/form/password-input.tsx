import {
  PasswordInputControl,
  PasswordInputToggle,
  PasswordInput as Root,
} from "@ui-sdk/react/password-input";
import { Eye, EyeOff, Lock } from "lucide-react";
import { type InputHTMLAttributes, useId } from "react";
import { ornament_end_field_cls } from "./ornament";

type El = HTMLInputElement;
interface Props extends Omit<
  InputHTMLAttributes<El>,
  "className" | "type" | "autoComplete" | "value" | "defaultValue"
> {
  /** `"new-password"` on a signup or reset field, so the password manager
   * offers to generate and save one instead of autofilling the old one */
  autoComplete?: "current-password" | "new-password";
  label?: string;
  error?: string;
  value?: string;
  defaultValue?: string;
  ref?: React.Ref<El>;
}

export function PasswordInput({
  autoComplete = "current-password",
  label,
  error,
  ref,
  id,
  name,
  value,
  defaultValue,
  disabled,
  required,
  readOnly,
  ...rest
}: Props) {
  const uid = useId();
  const input_id = id ?? `${uid}input`;
  const error_id = `${uid}error`;
  // see `field.tsx`: the errormessage relationship is the correct one and the
  // describedby is the one every screen reader reads. spread only with an
  // error: without one an enclosing `Field` may supply its own
  const error_aria = error
    ? {
        "aria-invalid": true,
        "aria-errormessage": error_id,
        "aria-describedby": error_id,
      }
    : {};
  return (
    <div>
      {label && (
        <label
          htmlFor={input_id}
          data-required={required || undefined}
          className="label mb-1"
        >
          {label}
        </label>
      )}
      <Root
        // the root owns these, not the input: it hands them to the toggle too
        value={value}
        defaultValue={defaultValue}
        autoComplete={autoComplete}
        name={name}
        disabled={disabled}
        required={required}
        readOnly={readOnly}
        className="relative"
      >
        <Lock className="text-gray-11 absolute top-1/2 -translate-y-1/2 start-2.5 icon-xl" />
        <PasswordInputControl
          ref={ref}
          {...rest}
          id={input_id}
          // both edges reserve their ornament's lane: the lock on the left,
          // the visibility toggle on the right. without the right one, a long
          // password runs under the eye — and the eye's hit area is the field's
          // full right edge, so a click meant to place the caret reveals it.
          // edge draws its own clear and reveal buttons, hidden for ours.
          className="w-full h-full field-input ps-10 pe-10 [&::-ms-clear]:hidden [&::-ms-reveal]:hidden"
          {...error_aria}
        />
        <PasswordInputToggle
          // the swapped name already says the state, so a screen reader would
          // hear it twice with `aria-pressed`
          render={({ "aria-pressed": _pressed, ...toggle }, { visible }) => (
            <button
              {...toggle}
              aria-controls={input_id}
              aria-label={visible ? "Hide password" : "Show password"}
            >
              {visible ? (
                <EyeOff className="icon-xl" />
              ) : (
                <Eye className="icon-xl" />
              )}
            </button>
          )}
          className={`${ornament_end_field_cls} text-gray-11 hover:text-gray-11 active:text-gray-12 rounded`}
        />
      </Root>
      {error && (
        <p id={error_id} className="field-err mt-1 empty:hidden">
          {error}
        </p>
      )}
    </div>
  );
}
