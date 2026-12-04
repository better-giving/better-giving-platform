import { usePasswordInput } from "@ark-ui/react/password-input";
import { Eye, EyeOff } from "lucide-react";
import { type InputHTMLAttributes, type MouseEvent, useId } from "react";
import { BareIconButton } from "./bare-icon-button";

type Props = Omit<
  InputHTMLAttributes<HTMLInputElement>,
  "className" | "type" | "autoComplete" | "id" | "name"
> & {
  /** the field's name, drawn above the control. */
  label?: string;
  /** help under the label ("At least 12 characters, with a number."); the
   *  input is described by it. */
  hint?: string;
  /** the message under the control: the edge turns destructive and the input
   *  is `aria-invalid`. the app writes it. */
  error?: string;
  /** `"new-password"` on sign-up and reset, so a password manager offers to
   *  generate and save one; `"current-password"` on sign-in.
   *  @default "current-password" */
  autoComplete?: "current-password" | "new-password";
  /** the input's own id, for an outside `<label for>` or an error summary's
   *  link. absent, one is minted. */
  id?: string;
  name?: string;
  ref?: React.Ref<HTMLInputElement>;
  /** appended last, on the field's root. */
  classes?: string;
};

/** full literal class strings, never composed: tailwind v4 is a jit over
 *  source text. the control is the field edge as a row: the input takes the
 *  free width with the field's 10px start inset, the eye sits 8px after it and
 *  10px in from the end. Edge's own reveal and clear buttons are hidden, so only
 *  the registry's eye is drawn. hover, the ring, invalid, read-only and disabled are
 *  `.field-input-container`'s, keyed off the input inside, so the eye taking
 *  focus draws its own ring and leaves the field's alone. */
const control =
  "field-input-container flex min-block-(--field-size) items-center-safe gap-2 pe-2.5";
const input =
  "block min-inline-0 flex-1 border-0 bg-transparent py-2.5 ps-2.5 pe-0 outline-none placeholder:text-gray-11 [&::-ms-clear]:hidden [&::-ms-reveal]:hidden";

/** a password in the field anatomy with a show and hide toggle at its end. */
export function PasswordField({
  label,
  hint,
  error,
  autoComplete = "current-password",
  id,
  name,
  disabled,
  required,
  readOnly,
  ref,
  classes = "",
  ...rest
}: Props) {
  const uid = useId();
  const hint_id = `${uid}hint`;
  const error_id = `${uid}error`;
  const api = usePasswordInput({
    autoComplete,
    name,
    disabled,
    invalid: !!error,
    // a caller id on the input itself would break the label's htmlFor and the
    // toggle's aria-controls, which zag derives from `ids`
    ids: id ? { input: id } : undefined,
    // read-only and required stay off the machine: zag's read-only stops the
    // toggle, and native required raises the browser's bubble before the
    // app's own check runs. the input takes both below.
  });
  // zag's trigger is pointer-only and out of the tab order, and says
  // aria-expanded, which is the bare icon button's held-open accent look; the
  // swapped label already says the state
  const {
    "aria-expanded": _expanded,
    tabIndex: _tab,
    ...trigger
  } = api.getVisibilityTriggerProps();
  const described =
    [hint ? hint_id : undefined, error ? error_id : undefined]
      .filter(Boolean)
      .join(" ") || undefined;

  return (
    <div {...api.getRootProps()} className={`min-inline-0 ${classes}`}>
      {label ? (
        // biome-ignore lint/a11y/noLabelWithoutControl: zag's label props carry htmlFor
        <label
          {...api.getLabelProps()}
          data-required={required}
          className={`label ${hint ? "" : "mbe-1"}`}
        >
          {label}
        </label>
      ) : null}
      {hint ? (
        <p id={hint_id} className="text-gray-11 text-sm mbe-2 break-words">
          {hint}
        </p>
      ) : null}
      <div {...api.getControlProps()} className={control}>
        <input
          {...api.getInputProps()}
          {...rest}
          ref={ref}
          readOnly={readOnly}
          aria-required={required || undefined}
          aria-describedby={described}
          // only while the message shows: it names the element that holds it
          {...(error && { "aria-errormessage": error_id })}
          className={input}
        />
        <BareIconButton
          {...trigger}
          tip={false}
          aria-label={api.visible ? "Hide password" : "Show password"}
          icon={api.visible ? <EyeOff /> : <Eye />}
          // a key's Enter or Space is a click with no pointer before it
          onClick={(e: MouseEvent) => {
            if (e.detail === 0) api.toggleVisible();
          }}
        />
      </div>
      {error ? (
        <p id={error_id} className="field-err mbs-1">
          {error}
        </p>
      ) : null}
    </div>
  );
}
