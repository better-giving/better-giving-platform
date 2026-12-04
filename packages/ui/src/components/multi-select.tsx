import {
  Combobox as ArkCombobox,
  createListCollection,
  useCombobox,
} from "@ark-ui/react/combobox";
import { useFilter } from "@ark-ui/react/locale";
import { Portal } from "@ark-ui/react/portal";
import { Check, ChevronDown, X } from "lucide-react";
import {
  type KeyboardEvent,
  type PointerEvent,
  type ReactNode,
  type Ref,
  useCallback,
  useEffect,
  useId,
  useMemo,
  useRef,
  useState,
} from "react";
import { use_theme_host } from "../helpers/theme-host";
import { BareIconButton } from "./bare-icon-button";
import { Label } from "./form/label";
import { popup_anim } from "./popup";
import { Spinner } from "./spinner";
import { TextButton } from "./text-button";

/** options the caller already has in hand. */
export type StaticSource<T> = readonly T[];
/** options a caller-owned query is fetching: `loading` while there is no list
 *  yet, `error` the failed line ("We couldn't load organizations. Check your
 *  connection."). */
export type QuerySource<T> = {
  items: readonly T[];
  loading?: boolean;
  error?: string;
};

type Props<T> = {
  /** the picks, in the order they were made. */
  values: readonly T[];
  on_change: (values: T[]) => void;
  options: StaticSource<T> | QuerySource<T>;
  /** draws Reset at the end of the bar, off while the picks are the ones the
   *  field mounted with. */
  on_reset?: () => void;
  /** a stable id per option; default `String(v)`. */
  item_key?: (v: T) => string;
  /** what search matches, a tag's remove button names and a row reads;
   *  default `String(v)`. */
  item_text?: (v: T) => string;
  /** a row's second line ("$12,400 raised · ends Nov 30"). */
  item_meta?: (v: T) => string | undefined;
  /** a row's body and a tag's label in place of the text (a mark beside a
   *  name); a tag still names its remove button by `item_text`. */
  render?: (v: T) => ReactNode;
  label: string;
  /** help under the label; the input is described by it. */
  hint?: string;
  /** draws the label's star and says aria-required; never native required. */
  required?: boolean;
  /** the message under the control; the app writes it. */
  error?: string;
  disabled?: boolean;
  /** shown only while nothing is picked. */
  placeholder?: string;
  /** draws "Try again" beside a query source's failed line. */
  on_retry?: () => void;
  /** the Select all label: `shown` is the count of rows a typed query left,
   *  undefined with no query or no row left. @default "Select all" or "Select all N" */
  select_all_label?: (shown?: number) => string;
  /** what is being picked, for the loading and no-match lines: `one` in
   *  "No organization matches “zzq”.", `other` in "Loading organizations…".
   *  @default { one: "option", other: "options" } */
  noun?: { one: string; other: string };
  /** a hidden input per pick, each carrying its `item_key`; none while
   *  nothing is picked. */
  name?: string;
  /** appended last on each part. */
  classes?: {
    container?: string;
    control?: string;
    label?: string;
    options?: string;
    option?: string;
  };
  /** the search input: what an error summary's link or a form library's
   *  error focus lands on. */
  ref?: Ref<HTMLInputElement>;
};

/** full literal class strings, never composed: tailwind v4 is a jit over
 *  source text. the control is the field edge holding a scrolling body of
 *  tags and the input; hover, the ring, invalid and disabled are
 *  `.field-input-container`'s, keyed off the input inside. */
const control_class = "field-input-container relative";
/** the body scrolls past 12.5rem under the tabs' edge fade: the tokens'
 *  scroll-fade-x lengths, scaled by 0.4375 to 28px, on the block axis. the
 *  inline-end padding keeps tags clear of the chevron, which sits outside it.
 *  the scroll padding is the fade, so a tag scrolled to stops clear of it.
 *  its width is its container's, never its tags': a long name is cut at the
 *  control's width rather than widening the column the field sits in */
const body_class = [
  "flex flex-wrap items-center-safe gap-2 contain-inline-size min-block-10 max-block-50 overflow-y-auto overscroll-contain scroll-py-7 py-1 ps-2.5 pe-10.5 scrollbars pointer-coarse:scrollbar-none",
  "supports-[animation-timeline:scroll()]:[mask-image:linear-gradient(to_bottom,transparent,black_calc(var(--scroll-fade-start)*0.4375),black_calc(100%_-_var(--scroll-fade-end)*0.4375),transparent)]",
  "supports-[animation-timeline:scroll()]:animate-[scroll-fade-x_linear_both] supports-[animation-timeline:scroll()]:[animation-timeline:scroll(self_block)]",
  "forced-colors:[mask-image:none]!",
].join(" ");
const tag_class =
  "inline-flex min-inline-0 max-inline-full block-8 items-center-safe gap-1 rounded border border-hairline bg-gray-3 ps-2.5 pe-2 font-medium";
const input_class =
  "block block-8 min-inline-0 flex-[1_1_4.5rem] bg-transparent px-0 outline-none placeholder:text-gray-11 disabled:cursor-not-allowed";
/** pinned to the first row, not centred: the control grows with its tags */
const chevron_class =
  "absolute! inset-bs-2.5 inset-e-2.5 [&>svg]:transition-transform [&>svg]:duration-fast [&>svg]:ease-in-out aria-expanded:[&>svg]:rotate-180";
/** the floating fill, edge, corner and shadow of select's list, as a column:
 *  the bar and the status stay put while the rows scroll. never taller than
 *  the room below (or above) the control */
const popup_class = `${popup_anim} flex max-block-[min(20rem,var(--available-height))] flex-col overflow-clip rounded-card border border-hairline bg-popover text-gray-12 shadow-floating outline-none z-floating`;
const bar_class =
  "flex flex-none flex-wrap items-center-safe gap-x-4 gap-y-1 border-be border-hairline px-4 py-3";
const list_class =
  "flex min-block-0 flex-col gap-0.5 overflow-y-auto overscroll-contain p-1 outline-none scrollbars empty:hidden";
/** select's rows: zag marks them data-state="checked", data-highlighted and
 *  data-disabled. the meta line steps up to gray-12 on a highlighted or
 *  checked row, as select's does */
const option_class =
  "group selector-opt flex items-center-safe justify-between gap-3 rounded cursor-pointer data-disabled:pointer-events-none data-disabled:text-gray-11";
const meta_class =
  "block text-xs text-gray-11 group-data-highlighted:text-gray-12 group-data-[state=checked]:text-gray-12";
const status_class =
  "flex items-center-safe gap-3 px-4 py-3 text-sm text-gray-11";

/** scrolls `el` into view inside `body` alone, on the block axis, to the
 *  nearest edge less the body's scroll padding: scrollIntoView would also
 *  scroll the page and every scrolling ancestor. */
function show_in(body: HTMLElement, el: HTMLElement) {
  if (body.scrollHeight <= body.clientHeight) return;
  const b = body.getBoundingClientRect();
  const r = el.getBoundingClientRect();
  const pad = Number.parseFloat(getComputedStyle(body).scrollPaddingTop) || 0;
  const top = b.top + body.clientTop + pad;
  const bottom = b.top + body.clientTop + body.clientHeight - pad;
  if (r.top < top) body.scrollTop += r.top - top;
  else if (r.bottom > bottom) body.scrollTop += r.bottom - bottom;
}

const is_query = <T,>(o: Props<T>["options"]): o is QuerySource<T> =>
  !Array.isArray(o);

/** a multi-select on Ark UI's combobox: picks as removable tags in the field
 *  edge, a search input after them, and a popup of rows under a bar of Select
 *  all, Clear and Reset. arrow keys move the highlight, Home and End jump,
 *  Enter toggles, Backspace on an empty query removes the last tag; the popup
 *  stays open after a pick, and Escape or a press outside closes it. */
export function MultiSelect<T>({
  values,
  on_change,
  options,
  on_reset,
  item_key = String,
  item_text = String,
  item_meta,
  render,
  label,
  hint,
  required,
  error,
  disabled,
  placeholder,
  on_retry,
  select_all_label = (shown) =>
    shown === undefined ? "Select all" : `Select all ${shown}`,
  noun = { one: "option", other: "options" },
  name,
  classes = {},
  ref,
}: Props<T>) {
  const uid = useId();
  const hint_id = `${uid}hint`;
  const error_id = `${uid}error`;
  const items = is_query(options) ? options.items : options;
  const loading = is_query(options) && !!options.loading;
  const failed = is_query(options) ? options.error : undefined;
  const [query, set_query] = useState("");
  const [open, set_open] = useState(false);
  const theme = use_theme_host(open);
  const { contains } = useFilter({ sensitivity: "base" });
  const shown = useMemo(
    () => (query ? items.filter((o) => contains(item_text(o), query)) : items),
    [items, query, contains, item_text]
  );
  const collection = useMemo(
    () =>
      createListCollection({
        items: shown,
        itemToValue: item_key,
        itemToString: item_text,
      }),
    [shown, item_key, item_text]
  );
  const keys = values.map(item_key);
  const picked = new Set(keys);
  // picks resolve against the whole list and the picks themselves, never the
  // filtered rows: a pick made under a query keeps what the query hides
  const by_key = new Map([...items, ...values].map((v) => [item_key(v), v]));
  const [first_keys] = useState(() => [...keys].sort().join("\n"));
  const at_start = [...keys].sort().join("\n") === first_keys;

  const control_ref = useRef<HTMLDivElement>(null);
  const body_ref = useRef<HTMLDivElement>(null);
  const popup_ref = useRef<HTMLDivElement>(null);
  const input_ref = useRef<HTMLInputElement | null>(null);
  const set_input = useCallback(
    (el: HTMLInputElement | null) => {
      input_ref.current = el;
      if (typeof ref === "function") ref(el);
      else if (ref) ref.current = el;
    },
    [ref]
  );
  const root_ref = useCallback(
    (el: HTMLDivElement | null) => {
      theme.anchor.current = el;
    },
    [theme.anchor]
  );

  const combo = useCombobox({
    collection,
    multiple: true,
    disabled,
    invalid: !!error,
    value: keys,
    onValueChange: (d) =>
      on_change(
        d.value.map((k) => by_key.get(k)).filter((v): v is T => v !== undefined)
      ),
    inputValue: query,
    onInputValueChange: (d) => set_query(d.inputValue),
    openOnClick: true,
    onOpenChange: (d) => {
      // before zag focuses and places the popup, a frame from now
      if (d.open) theme.place();
      set_open(d.open);
    },
    // fixed: a theme scope or a dialog may clip with overflow
    positioning: { placement: "bottom", gutter: 8, strategy: "fixed" },
    // the tags, the chevron and the bar are this field's own: a press on one
    // leaves the popup open
    onInteractOutside: (e) => {
      const t = (e.detail as { target?: EventTarget }).target ?? e.target;
      if (
        t instanceof Node &&
        (control_ref.current?.contains(t) || popup_ref.current?.contains(t))
      )
        e.preventDefault();
    },
  });

  const show_input = () => {
    if (body_ref.current && input_ref.current)
      show_in(body_ref.current, input_ref.current);
  };
  // a polite line for a reader: the count after a pick, the rows a query
  // left, and the loading and failed lines. the last change wins, so the
  // count is set last
  const [status, set_status] = useState("");
  const loading_line = `Loading ${noun.other}…`;
  const no_match_line = `No ${noun.one} matches “${query}”.`;
  // the loading and failed lines are the popup's: said only while it is
  // open, never on page load to someone who hasn't reached the field
  useEffect(() => {
    if (!open) set_status((s) => (s === loading_line || s === failed ? "" : s));
    else if (loading) set_status(loading_line);
    else if (failed) set_status(failed);
  }, [open, loading, failed, loading_line]);
  useEffect(() => {
    if (!query) return;
    set_status(
      shown.length === 0
        ? no_match_line
        : `${shown.length} ${shown.length === 1 ? "result" : "results"}`
    );
  }, [query, shown.length, no_match_line]);
  // after a pick the newest tag and the input are what the reader looks for:
  // the body runs to its end; a removal keeps the place it was at. either
  // says the new count, after the query's line a pick also clears
  const count = values.length;
  const last_count = useRef(count);
  useEffect(() => {
    const before = last_count.current;
    last_count.current = count;
    if (count === before) return;
    set_status(`${count} selected`);
    const body = body_ref.current;
    if (count > before && body) body.scrollTop = body.scrollHeight;
  }, [count]);

  const remove = (v: T) => {
    const k = item_key(v);
    on_change(values.filter((x) => item_key(x) !== k));
    input_ref.current?.focus({ preventScroll: true });
    show_input();
  };
  const all_shown_picked = shown.every((o) => picked.has(item_key(o)));
  const select_all = () =>
    on_change([...values, ...shown.filter((o) => !picked.has(item_key(o)))]);

  const input_props = combo.getInputProps();
  const described =
    [hint ? hint_id : undefined, error ? error_id : undefined]
      .filter(Boolean)
      .join(" ") || undefined;
  const body_of = (v: T) =>
    render ? (
      render(v)
    ) : (
      <span className="min-inline-0">
        <ArkCombobox.ItemText className="block text-sm font-semibold">
          {item_text(v)}
        </ArkCombobox.ItemText>
        {item_meta?.(v) && <span className={meta_class}>{item_meta(v)}</span>}
      </span>
    );
  const status_line = loading
    ? loading_line
    : failed
      ? failed
      : shown.length > 0
        ? undefined
        : query
          ? no_match_line
          : `No ${noun.other} to choose from.`;

  return (
    <ArkCombobox.RootProvider
      ref={root_ref}
      value={combo}
      className={`min-inline-0 ${classes.container ?? ""}`}
    >
      <ArkCombobox.Label asChild>
        {/* zag's label props carry data-required only from native required,
            which stays off: stated here, the child's value wins the merge */}
        <Label
          required={required}
          data-required={required}
          className={`${hint ? "" : "mbe-1"} ${classes.label ?? ""}`}
        >
          {label}
        </Label>
      </ArkCombobox.Label>
      {hint ? (
        <p id={hint_id} className="text-gray-11 text-sm mbe-2 break-words">
          {hint}
        </p>
      ) : null}
      <ArkCombobox.Control
        ref={control_ref}
        className={`${control_class} ${classes.control ?? ""}`}
        onPointerDown={(e: PointerEvent) => {
          // a press on the edge's empty room is a press on the input
          if (
            disabled ||
            (e.target !== control_ref.current && e.target !== body_ref.current)
          )
            return;
          e.preventDefault();
          input_ref.current?.focus();
          combo.setOpen(true);
        }}
      >
        <div ref={body_ref} className={body_class}>
          {values.map((v) => (
            <span key={item_key(v)} className={tag_class}>
              <span className="min-inline-0 truncate">
                {render ? render(v) : item_text(v)}
              </span>
              <BareIconButton
                size="sm"
                tip={false}
                aria-label={`Remove ${item_text(v)}`}
                icon={<X aria-hidden="true" />}
                disabled={disabled}
                onFocus={(e) => {
                  if (body_ref.current)
                    show_in(body_ref.current, e.currentTarget);
                }}
                onClick={() => remove(v)}
              />
            </span>
          ))}
          <input
            {...input_props}
            ref={set_input}
            placeholder={values.length === 0 ? placeholder : undefined}
            aria-required={required || undefined}
            aria-describedby={described}
            onFocus={(e) => {
              input_props.onFocus?.(e);
              show_input();
            }}
            onChange={(e) => {
              input_props.onChange?.(e);
              show_input();
            }}
            onKeyDown={(e: KeyboardEvent<HTMLInputElement>) => {
              if (
                e.key === "Backspace" &&
                e.currentTarget.value === "" &&
                values.length > 0
              ) {
                e.preventDefault();
                on_change(values.slice(0, -1));
                return;
              }
              input_props.onKeyDown?.(e);
            }}
            className={input_class}
          />
        </div>
        <ArkCombobox.Trigger asChild>
          <BareIconButton
            tip={false}
            aria-label="Toggle suggestions"
            icon={<ChevronDown aria-hidden="true" />}
            classes={chevron_class}
          />
        </ArkCombobox.Trigger>
      </ArkCombobox.Control>
      {error ? (
        <p id={error_id} className="field-err mbs-1">
          {error}
        </p>
      ) : null}
      {name
        ? values.map((v) => (
            <input
              key={item_key(v)}
              type="hidden"
              name={name}
              value={item_key(v)}
              disabled={disabled}
            />
          ))
        : null}
      <p role="status" aria-live="polite" className="sr-only">
        {status}
      </p>
      <Portal container={theme.host}>
        <ArkCombobox.Positioner>
          {open ? (
            // the rows' listbox is zag's content; the bar and the status sit
            // around it, so they are not read as options. a press anywhere in
            // it keeps focus in the input, as zag's content does
            <div
              ref={popup_ref}
              data-state="open"
              className={`${popup_class} ${classes.options ?? ""}`}
              onPointerDown={(e) => {
                if (e.button === 0) e.preventDefault();
              }}
            >
              {loading || failed ? null : (
                <div className={bar_class}>
                  <TextButton
                    tone="primary"
                    size="sm"
                    aria-disabled={shown.length === 0 || all_shown_picked}
                    onClick={select_all}
                  >
                    {select_all_label(
                      query && shown.length > 0 ? shown.length : undefined
                    )}
                  </TextButton>
                  <TextButton
                    tone="primary"
                    size="sm"
                    aria-disabled={values.length === 0}
                    onClick={() => on_change([])}
                  >
                    Clear
                  </TextButton>
                  {on_reset ? (
                    <TextButton
                      tone="primary"
                      size="sm"
                      aria-disabled={at_start}
                      onClick={on_reset}
                      classes="ms-auto"
                    >
                      Reset
                    </TextButton>
                  ) : null}
                </div>
              )}
              <ArkCombobox.Content className={list_class}>
                {loading || failed
                  ? null
                  : shown.map((v) => (
                      <ArkCombobox.Item
                        key={item_key(v)}
                        item={v}
                        className={`${option_class} ${classes.option ?? ""}`}
                      >
                        {body_of(v)}
                        <ArkCombobox.ItemIndicator>
                          <Check aria-hidden className="icon-md text-gray-12" />
                        </ArkCombobox.ItemIndicator>
                      </ArkCombobox.Item>
                    ))}
              </ArkCombobox.Content>
              {status_line ? (
                <div className={status_class}>
                  {loading ? <Spinner /> : null}
                  <span className="min-inline-0 flex-1">{status_line}</span>
                  {failed && on_retry ? (
                    <TextButton tone="primary" size="sm" onClick={on_retry}>
                      Try again
                    </TextButton>
                  ) : null}
                </div>
              ) : null}
            </div>
          ) : null}
        </ArkCombobox.Positioner>
      </Portal>
    </ArkCombobox.RootProvider>
  );
}
