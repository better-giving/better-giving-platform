import {
  SelectContent,
  SelectItem,
  SelectItemText,
  SelectLabel,
  SelectTrigger,
  Select as UiSelect,
} from "@ui-sdk/react/select";
import {
  type ReactNode,
  type Ref,
  useId,
  useImperativeHandle,
  useRef,
  useState,
} from "react";
import { unpack } from "../../helpers/unpack";
import { DrawerIcon } from "../icon";
import { option_cls } from "./classes";
import { popup_class } from "./internal/popup";
import type { FieldProps } from "./types";

/** call sites of `Select` name the control class `button`; it is the same slot
    as `FieldProps["classes"].control` on the shared interface. */
type Classes = Omit<NonNullable<FieldProps["classes"]>, "control"> & {
  button?: string;
};

export interface Props<T extends string> extends Omit<
  FieldProps,
  "classes" | "popup_vars"
> {
  classes?: Classes;
  value: T | undefined;
  onChange: (opt: T) => void;
  options: T[];
  option_disp: (opt: T) => ReactNode;
  children?: (selected: T | undefined) => ReactNode;
  /** omits `.field-input`, which pins the trigger to `--field-size` (42px). */
  compact?: boolean;
}

export function Select<T extends string>({
  ref,
  ...props
}: Props<T> & { ref?: Ref<Pick<HTMLButtonElement, "focus" | "scrollTo">> }) {
  const cls = unpack(props.classes);
  const err_id = useId();
  const btn_ref = useRef<HTMLButtonElement>(null);
  useImperativeHandle(ref, () => ({
    focus: () => btn_ref.current?.focus(),
    scrollTo: () => btn_ref.current?.scrollIntoView({ block: "nearest" }),
  }));

  const [open, set_open] = useState(false);
  // what a form reset hands back. frozen: the reset follows `defaultValue`
  const [first] = useState(props.value ?? null);

  return (
    <UiSelect<T>
      // type-ahead on the closed trigger reads these, before a row mounts
      items={props.options.map((v) => {
        const text = props.option_disp(v);
        return { value: v, label: typeof text === "string" ? text : v };
      })}
      value={props.value ?? null}
      defaultValue={first}
      onValueChange={(next, d) => {
        if (next === null) return d.cancel();
        props.onChange(next);
      }}
      open={open}
      onOpenChange={set_open}
      disabled={props.disabled}
      // the ends stop, and a press outside reaches what it lands on
      loop={false}
      modal={false}
    >
      <div className={cls.container}>
        {props.label != null && (
          <SelectLabel
            render={
              <span
                data-required={props.required}
                className={`label empty:hidden w-fit mb-2 ${cls.label}`}
              />
            }
          >
            {props.label}
          </SelectLabel>
        )}
        {/* the list is drawn in place, so it sits in the trigger's box and
            adds nothing to the field's own children */}
        <div>
          <SelectTrigger
            ref={btn_ref}
            render={(part) => (
              // see `form/fieldset-controls.test.tsx`: its own `disabled` lags
              // behind the fieldset's, and focus sent here would be lost
              <button {...part} disabled={props.disabled} />
            )}
            aria-required={props.required || undefined}
            aria-invalid={props.error ? true : undefined}
            aria-describedby={props.error ? err_id : undefined}
            className={
              props.compact
                ? `${cls.button} selector-btn min-h-8 py-1.5 px-3 text-sm focus-visible:outline-2 data-open:outline-2 outline-ring`
                : `${cls.button} selector-btn field-input focus-visible:outline-2 data-open:outline-2 outline-ring`
            }
          >
            {props.value != null ? (
              props.option_disp(props.value)
            ) : (
              <span className="text-gray-11">{props.placeholder}</span>
            )}
            <DrawerIcon
              is_open={open}
              // `ms-auto`: an empty value renders no text to push it to the end
              className="icon-xl ms-auto shrink-0"
            />
          </SelectTrigger>
          <SelectContent
            sideOffset={8}
            className={popup_class(
              // a compact trigger is as wide as its value ("All"), and at that
              // width its options wrap word by word; a full field keeps the
              // field's width
              props.compact
                ? "w-max min-w-(--anchor-width) max-w-(--available-width)"
                : undefined,
              cls.options
            )}
          >
            {props.options.map((v) => {
              const text = props.option_disp(v);
              return (
                <SelectItem<T>
                  key={v}
                  value={v}
                  label={typeof text === "string" ? text : undefined}
                  className={`${option_cls} ${cls.option}`}
                >
                  <SelectItemText>{text}</SelectItemText>
                </SelectItem>
              );
            })}
          </SelectContent>
        </div>
        <p id={err_id} className="field-err mt-1 empty:hidden">
          {props.error}
        </p>
        {props.children?.(props.value)}
      </div>
    </UiSelect>
  );
}
