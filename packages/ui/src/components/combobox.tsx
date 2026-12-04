import {
  Combobox as ArkCombobox,
  createListCollection,
  useCombobox,
} from "@ark-ui/react/combobox";
import { Check, Search } from "lucide-react";
import {
  type ReactNode,
  type Ref,
  useEffect,
  useId,
  useImperativeHandle,
  useMemo,
  useRef,
} from "react";

export type Option = {
  value: string;
  /** the first line, and the row's name. */
  label: string;
  /** a second line; it may wrap. */
  meta?: string;
  /** a neutral chip at the end of the first line. */
  badge?: string;
  /** what the 32px slot at the start holds: a logo, a flag, a coin. the slot
   *  is hidden from the reader; the app draws what goes in it. */
  mark: ReactNode;
  disabled?: boolean;
};

export type Group = {
  id: string;
  /** names the group for a reader. */
  heading: string;
  /** a group draws only when it has options or a message. */
  options?: Option[];
  /** a no-match or failed line in the group's place; it describes the group.
   *  mirror it into `status`: the component does not. */
  message?: string;
};

type Props = {
  /** names the input for a reader; never drawn. also the placeholder when
   *  none is given. */
  label: string;
  placeholder?: string;
  /** the text in the search box. */
  query: string;
  on_query: (query: string) => void;
  /** the groups that match `query`: nothing is filtered here. */
  groups: Group[];
  /** the picked option's value; null picks none. */
  value: string | null;
  /** called with the value of the row Enter or a click picked, the picked row
   *  again included; the host closes. */
  on_change: (value: string) => void;
  /** text for a visually hidden polite live region: "3 results". */
  status?: string;
  /** `popover` draws the floating fill, edge, shadow and corner; `none` no
   *  surface of its own, for a host that has one. @default "popover" */
  surface?: "popover" | "none";
  /** the input's id. */
  id?: string;
  /** the input: it takes focus on mount and keeps it. */
  ref?: Ref<HTMLInputElement>;
  /** appended last, on the root. */
  classes?: string;
};

const surface_class = {
  popover: "rounded-card border border-hairline bg-popover p-1 shadow-floating",
  none: "",
};

/** zag marks the rows with data-state="checked" (the picked one),
 *  data-highlighted and data-disabled. the meta line steps up to gray-12 on a
 *  highlighted or picked row: gray-11 on those tints is under the Lc a line of
 *  text needs. a disabled row's mark is a grayscale filter, never opacity. */
const option_class =
  "group selector-opt flex min-block-12 items-center-safe gap-3 rounded cursor-pointer data-disabled:pointer-events-none data-disabled:text-gray-11";
const meta_class =
  "block text-xs text-gray-11 group-data-highlighted:text-gray-12 group-data-[state=checked]:text-gray-12";

const group_options = (g: Group) => g.options ?? [];

/** a search box over a long, grouped list, on Ark UI's combobox, always open:
 *  the host owns opening and closing and passes the groups that match the
 *  query. arrow keys move the highlight past disabled rows, Home and End jump,
 *  Enter picks, Escape clears a typed query and, with none, bubbles for the
 *  host to close. focus stays in the input. */
export function Combobox({
  label,
  placeholder,
  query,
  on_query,
  groups,
  value,
  on_change,
  status,
  surface = "popover",
  id,
  ref,
  classes = "",
}: Props) {
  const uid = useId();
  const input_ref = useRef<HTMLInputElement>(null);
  useImperativeHandle(ref, () => input_ref.current as HTMLInputElement);
  const items = useMemo(() => groups.flatMap(group_options), [groups]);
  const collection = useMemo(
    () =>
      createListCollection({
        items,
        itemToValue: (o) => o.value,
        itemToString: (o) => o.label,
        isItemDisabled: (o) => !!o.disabled,
      }),
    [items]
  );
  const combo = useCombobox({
    ids: id ? { input: id } : undefined,
    collection,
    open: true,
    // the host closes; no outside-click or Escape layer of ours
    disableLayer: true,
    inputValue: query,
    onInputValueChange: (d) => {
      if (d.reason === "input-change") on_query(d.inputValue);
    },
    // the query is the host's: a pick never writes the row's label into it
    selectionBehavior: "preserve",
    // typing highlights the first row; an empty query starts on the picked one
    inputBehavior: "autohighlight",
    defaultHighlightedValue: value ?? undefined,
    value: value === null ? [] : [value],
    // onSelect, not onValueChange: Enter on the picked row picks it again
    onSelect: (d) => on_change(d.itemValue),
  });
  // the api is a new object each render: the effect below reads the latest
  // through a ref so it runs on its own deps only
  const combo_ref = useRef(combo);
  combo_ref.current = combo;
  const has_picked = value !== null && items.some((o) => o.value === value);
  // an empty query rests on the picked row: on mount that is the default
  // highlight, and after a typed query is cleared (Escape) it is set again.
  // clearing the query fires zag's autohighlight, which moves the highlight to
  // the first row in a microtask; setting it a frame later lets that land first
  const rested = useRef(true);
  useEffect(() => {
    if (query !== "") {
      rested.current = false;
      return;
    }
    if (rested.current || !has_picked) return;
    const frame = requestAnimationFrame(() => {
      rested.current = true;
      combo_ref.current.setHighlightValue(value as string);
    });
    return () => cancelAnimationFrame(frame);
  }, [query, value, has_picked]);
  useEffect(() => {
    input_ref.current?.focus();
  }, []);

  // Escape with a typed query clears it and nothing else sees the key: this
  // runs on window in the capture phase, ahead of a dialog's own document
  // listener (Ark's closes on any Escape not yet default-prevented), and
  // prevents the default, which a native <dialog> reads as "do not cancel".
  // with an empty query the key is left alone: the input's own handler below
  // skips Escape, so it is never default-prevented and the host's dialog or
  // handler closes.
  const query_ref = useRef(query);
  const on_query_ref = useRef(on_query);
  on_query_ref.current = on_query;
  query_ref.current = query;
  useEffect(() => {
    const clear = (e: KeyboardEvent) => {
      if (
        e.key !== "Escape" ||
        query_ref.current === "" ||
        document.activeElement !== input_ref.current
      )
        return;
      e.preventDefault();
      e.stopPropagation();
      on_query_ref.current("");
    };
    window.addEventListener("keydown", clear, { capture: true });
    return () =>
      window.removeEventListener("keydown", clear, { capture: true });
  }, []);
  const input_props = combo.getInputProps();

  return (
    <ArkCombobox.RootProvider
      value={combo}
      className={`${surface_class[surface]} ${classes}`}
    >
      <ArkCombobox.Label className="sr-only">{label}</ArkCombobox.Label>
      <ArkCombobox.Control className="flex min-block-(--field-size) items-center-safe gap-2 rounded border border-input bg-surface p-2.5 outline-2 outline-ring">
        <Search aria-hidden className="size-5 shrink-0 text-gray-11" />
        <input
          {...input_props}
          onKeyDown={(e) => {
            if (e.key !== "Escape") input_props.onKeyDown?.(e);
          }}
          ref={input_ref}
          placeholder={placeholder ?? label}
          className="min-inline-0 flex-1 bg-transparent text-base leading-5 font-normal text-gray-12 outline-none placeholder:text-gray-11"
        />
      </ArkCombobox.Control>
      <p role="status" aria-live="polite" className="sr-only">
        {status}
      </p>
      <ArkCombobox.Content className="mbs-1 max-block-[min(30rem,70vh)] overflow-y-auto overscroll-contain outline-none">
        {groups.map((g) => {
          const options = group_options(g);
          if (options.length === 0 && !g.message) return null;
          const message_id = `${uid}-${g.id}-message`;
          return (
            <ArkCombobox.ItemGroup
              key={g.id}
              id={g.id}
              aria-describedby={g.message ? message_id : undefined}
            >
              <ArkCombobox.ItemGroupLabel className="px-3 pt-2 pb-1 text-xs font-semibold text-gray-11">
                {g.heading}
              </ArkCombobox.ItemGroupLabel>
              {options.map((o) => (
                <ArkCombobox.Item
                  key={o.value}
                  item={o}
                  className={option_class}
                >
                  <span
                    aria-hidden="true"
                    className="grid size-8 shrink-0 place-items-center-safe group-data-disabled:grayscale"
                  >
                    {o.mark}
                  </span>
                  <span className="min-inline-0 flex-1">
                    <span className="flex items-start justify-between gap-2">
                      <ArkCombobox.ItemText className="text-sm font-semibold">
                        {o.label}
                      </ArkCombobox.ItemText>
                      {o.badge && (
                        <span className="inline-flex shrink-0 items-center-safe rounded-full bg-gray-3 px-2.5 py-0.5 text-xs font-semibold whitespace-nowrap text-gray-12 tabular-nums">
                          {o.badge}
                        </span>
                      )}
                    </span>
                    {o.meta && <span className={meta_class}>{o.meta}</span>}
                  </span>
                  <span aria-hidden="true" className="size-4 shrink-0">
                    {o.value === value && (
                      <Check className="size-4 text-gray-12" />
                    )}
                  </span>
                </ArkCombobox.Item>
              ))}
              {g.message && (
                <p
                  id={message_id}
                  className="px-3 pt-1 pb-3 text-sm text-gray-11"
                >
                  {g.message}
                </p>
              )}
            </ArkCombobox.ItemGroup>
          );
        })}
      </ArkCombobox.Content>
    </ArkCombobox.RootProvider>
  );
}
