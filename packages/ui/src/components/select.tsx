import { Portal } from "@ark-ui/react/portal";
import {
  Select as ArkSelect,
  createListCollection,
} from "@ark-ui/react/select";
import { Check, ChevronDown } from "lucide-react";
import {
  type ComponentProps,
  type ReactNode,
  type Ref,
  useCallback,
  useId,
  useMemo,
  useState,
} from "react";
import { use_theme_host } from "../helpers/theme-host";
import { Label } from "./form/label";
import { popup_anim } from "./popup";

type Size = "field" | "inline";

/** full literal class strings, never composed: tailwind v4 is a jit over
 *  source text. `field` is the input's box, held at exactly --field-size as
 *  `btn-field` is, so it lines up with the fields and buttons in its row;
 *  `inline` is the md button's 36px box for a select beside buttons: py-1.75
 *  is the button's 8px less the field's 1px edge, as the button takes its
 *  edge out. */
const native_class: Record<Size, string> = {
  field: "field-input block-(--field-size) pe-9.5",
  inline:
    "field-input min-inline-36 min-block-9 py-1.75 ps-3 pe-9 font-semibold",
};
const chevron_class: Record<Size, string> = {
  field: "icon-xl end-2.5",
  inline: "icon-md end-2.5",
};
// focus-visible, never focus: the ring the field's own control draws
const control =
  "appearance-none cursor-pointer text-ellipsis disabled:cursor-not-allowed focus-visible:outline-2";

type NativeProps = Omit<ComponentProps<"select">, "className" | "size"> & {
  /** the visible label; at the inline size it is read, not drawn. */
  label: string;
  /** the select's id, for an error summary's link. minted when absent. */
  id?: string;
  /** the predicate under the control, lowercase: "required". */
  error?: string;
  /** @default "field" */
  size?: Size;
  /** appended last, on the root. */
  classes?: string;
  /** the `<option>`s. */
  children: ReactNode;
};

/** the browser's own `<select>` on the field look. the OS draws the picker, so
 *  it is the one to use on touch, inside a host page's iframe (a popup may be
 *  clipped there) and for a short list of plain words. */
export function NativeSelect({
  label,
  error,
  size = "field",
  classes = "",
  required,
  children,
  "aria-describedby": described_by,
  id: id_prop,
  ...props
}: NativeProps) {
  const uid = useId();
  const id = id_prop ?? uid;
  const error_id = `${id}-error`;
  return (
    <div className={`${size === "inline" ? "inline-block" : ""} ${classes}`}>
      <Label
        htmlFor={id}
        required={required}
        className={size === "inline" ? "sr-only" : "mbe-1"}
      >
        {label}
      </Label>
      <div className="relative">
        <select
          {...props}
          id={id}
          // native `required` is withheld, as `Field` does: the browser would
          // refuse the submit in its own bubble before your validation runs
          aria-required={required || undefined}
          aria-invalid={!!error}
          aria-describedby={
            [described_by, error ? error_id : undefined]
              .filter(Boolean)
              .join(" ") || undefined
          }
          className={`${native_class[size]} ${control}`}
        >
          {children}
        </select>
        <ChevronDown
          aria-hidden
          className={`${chevron_class[size]} pointer-events-none absolute top-1/2 -translate-y-1/2 text-gray-11`}
        />
      </div>
      {error && (
        <p id={error_id} className="field-err mbs-1">
          {error}
        </p>
      )}
    </div>
  );
}

export type Option = {
  value: string;
  /** the first line, and what type-ahead matches. */
  label: string;
  /** an optional second line. */
  meta?: string;
  disabled?: boolean;
};

type Props = {
  label: string;
  options: Option[];
  /** the chosen option's value; null shows the placeholder. */
  value: string | null;
  on_change: (value: string) => void;
  /** @default "Select one" */
  placeholder?: string;
  /** the predicate under the control, lowercase: "required". */
  error?: string;
  disabled?: boolean;
  /** draws the label's marker and sets aria-required; never native `required`. */
  required?: boolean;
  /** submits the value with a form, through a hidden native select. */
  name?: string;
  /** appended last, on the root. */
  classes?: string;
  /** the trigger's id, for an error summary's link or another element's
   *  aria-describedby. the trigger is named by `label`. */
  id?: string;
  /** the trigger: focus it to move focus to the select. */
  ref?: Ref<HTMLButtonElement>;
};

/** zag marks the options with data-state="checked", data-highlighted and
 *  data-disabled. the meta line steps up to gray-12 on a highlighted or
 *  checked row: gray-11 on those tints is under the Lc a line of text needs. */
const option_class =
  "group selector-opt flex items-center-safe justify-between gap-3 rounded cursor-pointer data-disabled:pointer-events-none data-disabled:text-gray-11";
const meta_class =
  "block text-xs text-gray-11 group-data-highlighted:text-gray-12 group-data-[state=checked]:text-gray-12";

/** a listbox on Ark UI, controlled: for options with a second line, a long
 *  list, or a form that renders its own label and error. arrow keys move the
 *  highlight, Enter picks, Escape closes and type-ahead jumps; focus returns to
 *  the trigger on close. */
export function Select({
  label,
  options,
  value,
  on_change,
  placeholder = "Select one",
  error,
  disabled,
  required,
  name,
  classes = "",
  id,
  ref,
}: Props) {
  const error_id = useId();
  const [open, set_open] = useState(false);
  const theme = use_theme_host(open);
  const root_ref = useCallback(
    (el: HTMLDivElement | null) => {
      theme.anchor.current = el;
    },
    [theme.anchor]
  );
  const collection = useMemo(
    () =>
      createListCollection({
        items: options,
        itemToValue: (o) => o.value,
        itemToString: (o) => o.label,
        isItemDisabled: (o) => !!o.disabled,
      }),
    [options]
  );
  return (
    <ArkSelect.Root
      ref={root_ref}
      ids={id ? { trigger: id } : undefined}
      onOpenChange={(d) => {
        // before zag moves focus into the list, a frame from now
        if (d.open) theme.place();
        set_open(d.open);
      }}
      collection={collection}
      value={value === null ? [] : [value]}
      onValueChange={(d) => {
        if (d.value[0] !== undefined) on_change(d.value[0]);
      }}
      invalid={!!error}
      disabled={disabled}
      name={name}
      // fixed: a theme scope may clip with overflow, where body never did
      positioning={{ sameWidth: true, gutter: 4, strategy: "fixed" }}
      lazyMount
      unmountOnExit
      className={classes}
    >
      <ArkSelect.Label asChild>
        {/* zag's label props carry data-required (unset: native `required`
            stays off the root), and Label spreads them over its own; stated
            here, the child's value wins the asChild merge */}
        <Label required={required} data-required={required} className="mbe-1">
          {label}
        </Label>
      </ArkSelect.Label>
      <ArkSelect.Control>
        <ArkSelect.Trigger
          ref={ref}
          aria-required={required || undefined}
          aria-describedby={error ? error_id : undefined}
          className="field-input selector-btn block-(--field-size) gap-3 cursor-pointer text-start disabled:cursor-not-allowed focus-visible:outline-2 data-placeholder-shown:text-gray-11"
        >
          <ArkSelect.ValueText
            placeholder={placeholder}
            className="min-inline-0 truncate"
          />
          <ArkSelect.Indicator className="transition-transform duration-fast ease-in-out data-[state=open]:rotate-180">
            <ChevronDown aria-hidden className="icon-xl text-gray-11" />
          </ArkSelect.Indicator>
        </ArkSelect.Trigger>
      </ArkSelect.Control>
      {error && (
        <p id={error_id} className="field-err mbs-1">
          {error}
        </p>
      )}
      <Portal container={theme.host}>
        <ArkSelect.Positioner>
          <ArkSelect.Content
            className={`${popup_anim} flex max-block-80 flex-col gap-0.5 overflow-y-auto rounded-card border border-hairline bg-popover p-1 text-gray-12 shadow-floating outline-none z-floating`}
          >
            {collection.items.map((o) => (
              <ArkSelect.Item key={o.value} item={o} className={option_class}>
                <span className="min-inline-0">
                  <ArkSelect.ItemText className="block text-sm font-semibold">
                    {o.label}
                  </ArkSelect.ItemText>
                  {o.meta && <span className={meta_class}>{o.meta}</span>}
                </span>
                <ArkSelect.ItemIndicator>
                  <Check aria-hidden className="icon-md text-gray-12" />
                </ArkSelect.ItemIndicator>
              </ArkSelect.Item>
            ))}
          </ArkSelect.Content>
        </ArkSelect.Positioner>
      </Portal>
      <ArkSelect.HiddenSelect />
    </ArkSelect.Root>
  );
}
